import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { Session, SessionId } from '@deepseek-ai/dsh-session'
import type { SubagentResult, SubagentRun, SubagentStartRequest } from '@deepseek-ai/dsh-subagent'
import type { ToolExecution, ToolExecutionResult, ToolRunContext } from '@deepseek-ai/dsh-tools'
import { BrowserWorkerManager } from '../../../src/browser-worker/manager.js'
import { BrowserTaskStateStore, type BrowserTaskId } from '../../../src/browser-worker/state-store.js'
import type { ResolvedConfig } from '../../../src/config/schema.js'
import { ArtifactStore } from '../../../src/services/artifact-store.js'
import { LocatorStore } from '../../../src/services/locator-store.js'
import { BROWSER_WORKER_TEST_CONFIG } from '../../helpers/browser-worker-config.js'

const completed = {
  status: 'completed', summary: 'The browser task completed.', needsUserDecision: false,
} as const
const completedDelegate = {
  ...completed,
  executionStatus: 'completed',
  deliveryStatus: 'not-requested',
  sideEffects: 'possible',
  retryable: false,
} as const

const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map(path => rm(path, { recursive: true, force: true })))
})

function parent(id: string, depth = 0, cwd?: string): Agent {
  const sessionId = SessionId(id)
  return {
    id: sessionId,
    options: depth === 0 ? {} : { subagentDepth: depth },
    session: Session.create(sessionId, undefined, {
      version: 0,
      id: sessionId,
      createdAt: Date.now(),
      isSeeded: false,
      ...(cwd === undefined ? {} : { cwd }),
    }),
  } as unknown as Agent
}

function execution(agent?: Agent): ToolRunContext {
  return {
    signal: new AbortController().signal,
    ...(agent === undefined ? {} : { agent }),
  } as ToolRunContext
}

function toolExecution(agent: Agent, name: string, args: Record<string, unknown>): ToolExecution {
  return { agent, name, arguments: args } as unknown as ToolExecution
}

function toolResult(value: unknown): ToolExecutionResult {
  return { isError: false, value, content: [] } as unknown as ToolExecutionResult
}

function toolFailure(code: string): ToolExecutionResult {
  return {
    isError: true,
    error: { message: 'failed', info: { name: 'BridgeError', code } },
    content: [],
  }
}

function outcome(overrides: Partial<SubagentResult> = {}): SubagentResult {
  return { output: [], stopReason: 'completed', structured: completed, ...overrides }
}

function runHandle(options: { result?: SubagentResult; localAgent?: Agent } = {}): {
  run: SubagentRun
  dispose: ReturnType<typeof vi.fn>
} {
  const dispose = vi.fn(async () => undefined)
  return {
    run: {
      id: SessionId('browser-worker-test-run'),
      localAgent: options.localAgent ?? parent('local-worker', 1),
      result: Promise.resolve(options.result ?? outcome()),
      dispose,
    },
    dispose,
  }
}

function managerFixture(
  start: (provider: string, request: SubagentStartRequest) => Promise<SubagentRun>,
  overrides: Partial<ResolvedConfig> = {},
  artifacts?: ArtifactStore,
  locators = new LocatorStore(),
): { manager: BrowserWorkerManager; states: BrowserTaskStateStore } {
  const states = new BrowserTaskStateStore(8)
  const ctx = { subagents: { start } } as unknown as Context
  const config = { ...BROWSER_WORKER_TEST_CONFIG, ...overrides } as unknown as ResolvedConfig
  return { manager: new BrowserWorkerManager(ctx, config, states, artifacts, locators), states }
}

describe('BrowserWorkerManager lifecycle and failure mapping', () => {
  it('uses an explicit Worker model route and disposes a successful local run', async () => {
    const handle = runHandle()
    const start = vi.fn(async (_provider: string, _request: SubagentStartRequest) => handle.run)
    const { manager } = managerFixture(start, {
      browserWorkerLlmProvider: 'deepseek', browserWorkerModel: 'deepseek-v4-flash',
    })
    await expect(manager.run({ goal: 'Inspect', constraints: [] }, execution(parent('top-parent'))))
      .resolves.toEqual(completedDelegate)
    const request = start.mock.calls[0]?.[1]
    expect(request?.agentOptions).toMatchObject({
      provider: 'deepseek', model: 'deepseek-v4-flash', maxTokens: 4096,
    })
    expect(request?.maxDepth).toBe(1)
    expect(handle.dispose).toHaveBeenCalledOnce()
  })

  it('rejects agentless, delegated, and post-disposal starts', async () => {
    const { manager } = managerFixture(() => Promise.resolve(runHandle().run))
    const input = { goal: 'Inspect', constraints: [] }
    await expect(manager.run(input, execution())).rejects.toThrow('top-level')
    await expect(manager.run(input, execution(parent('delegated-parent', 1))))
      .rejects.toThrow('top-level')
    await manager.dispose()
    await manager.dispose()
    await expect(manager.run(input, execution(parent('closed-parent'))))
      .rejects.toThrow('shutting down')
  })

  it('requires a published local Agent and still disposes the bad run', async () => {
    const handle = runHandle()
    const remoteRun = { ...handle.run, localAgent: undefined }
    const { manager } = managerFixture(() => Promise.resolve(remoteRun))
    await expect(manager.run(
      { goal: 'Inspect', constraints: [] }, execution(parent('missing-local-parent')),
    )).resolves.toMatchObject({
      status: 'failed',
      summary: expect.stringContaining('local in-process Agent'),
    })
    expect(handle.dispose).toHaveBeenCalledOnce()
  })

  it('maps an unstructured stop to a bounded parent-facing failure', async () => {
    const handle = runHandle({ result: { output: [], stopReason: 'error' } })
    const { manager } = managerFixture(() => Promise.resolve(handle.run))
    await expect(manager.run(
      { goal: 'Inspect', constraints: [] }, execution(parent('invalid-result-parent')),
    )).resolves.toMatchObject({
      status: 'failed',
      summary: expect.stringContaining('without a valid structured result (error)'),
    })
    expect(handle.dispose).toHaveBeenCalledOnce()
  })

  it('preserves non-timeout runtime failures for the initiating Agent', async () => {
    const failure = new Error('provider unavailable')
    const { manager } = managerFixture(() => Promise.reject(failure))
    await expect(manager.run(
      { goal: 'Inspect', constraints: [] },
      execution(parent('provider-failure-parent')),
    )).rejects.toBe(failure)
  })

  it('propagates caller cancellation without recording another circuit failure', async () => {
    const controller = new AbortController()
    const dispose = vi.fn(async () => undefined)
    const start = vi.fn(async (_provider: string, request: SubagentStartRequest) => ({
      id: SessionId('cancelled-run'),
      localAgent: parent('cancelled-worker', 1),
      result: new Promise<SubagentResult>((_resolve, reject) => {
        request.signal.addEventListener('abort', () => reject(request.signal.reason), { once: true })
      }),
      dispose,
    }))
    const { manager } = managerFixture(start)
    const reason = new Error('caller cancelled')
    const running = manager.run(
      { goal: 'Inspect', constraints: [] },
      { ...execution(parent('cancelled-parent')), signal: controller.signal },
    )
    await vi.waitFor(() => expect(start).toHaveBeenCalledOnce())
    controller.abort(reason)
    await expect(running).rejects.toBe(reason)
    expect(dispose).toHaveBeenCalledOnce()
  })

  it('opens one parent-turn circuit after cumulative unsuccessful fresh Workers', async () => {
    const structured = [{
      status: 'blocked',
      summary: 'The first targeted interaction was blocked.',
      needsUserDecision: false,
      sideEffects: 'none',
    }, {
      status: 'completed',
      summary: 'A diagnostic inspection completed.',
      needsUserDecision: false,
      sideEffects: 'none',
    }, {
      status: 'failed',
      summary: 'The narrowed recovery failed.',
      needsUserDecision: false,
      sideEffects: 'possible',
    }] as const
    let index = 0
    const start = vi.fn(async () => runHandle({
      result: outcome({ structured: structured[index++] }),
    }).run)
    const { manager } = managerFixture(start)
    const agent = parent('aggregate-circuit-parent')
    await expect(manager.run({ goal: 'Attempt one', constraints: [] }, execution(agent)))
      .resolves.toMatchObject({ status: 'blocked', retryable: true })
    await expect(manager.run({ goal: 'Inspect', constraints: [] }, execution(agent)))
      .resolves.toMatchObject({ status: 'completed', retryable: false })
    await expect(manager.run({ goal: 'Attempt two', constraints: [] }, execution(agent)))
      .resolves.toMatchObject({
        status: 'failed',
        retryable: false,
        blockerCode: 'PARENT_BROWSER_CIRCUIT_OPEN',
        summary: expect.stringContaining('circuit is now open'),
      })
    await expect(manager.run({
      goal: 'Attempt three',
      constraints: [],
      deliverables: [{
        purpose: 'proof',
        kind: 'screenshot',
        destination: { scope: 'session-cwd' },
        collision: 'error',
        required: true,
      }],
    }, execution(agent))).resolves.toMatchObject({
      status: 'blocked',
      executionStatus: 'blocked',
      deliveryStatus: 'failed',
      retryable: false,
      blockerCode: 'PARENT_BROWSER_CIRCUIT_OPEN',
      summary: expect.stringContaining('unsuccessful browser delegations'),
      deliveries: [{ errorCode: 'PARENT_BROWSER_CIRCUIT_OPEN' }],
      sideEffects: 'none',
    })
    expect(start).toHaveBeenCalledTimes(3)
  })

  it('caps successful micro-delegation chains without starting another Worker', async () => {
    const start = vi.fn(async () => runHandle().run)
    const { manager } = managerFixture(start, { browserParentMaxDelegationsPerTurn: 2 })
    const agent = parent('delegation-cap-parent')
    await manager.run({ goal: 'Inspect one', constraints: [] }, execution(agent))
    await manager.run({ goal: 'Inspect two', constraints: [] }, execution(agent))
    await expect(manager.run({ goal: 'Inspect three', constraints: [] }, execution(agent)))
      .resolves.toMatchObject({
        status: 'blocked',
        retryable: false,
        summary: expect.stringContaining('limit of 2 browser delegations'),
      })
    expect(start).toHaveBeenCalledTimes(2)
  })

  it('fails deterministically when the configured rollover budget is exhausted', async () => {
    const handle = runHandle({ result: { output: [], stopReason: 'error' } })
    let states: BrowserTaskStateStore
    const fixture = managerFixture(async (_provider, request) => {
      const taskId = request.agentOptions?.browserWorkerTaskId as BrowserTaskId
      states.markRollover(
        { options: { browserWorkerTaskId: taskId } } as unknown as Agent,
        'hard-token-limit',
        9000,
      )
      return handle.run
    }, { browserWorkerMaxRollovers: 0 })
    states = fixture.states
    await expect(fixture.manager.run(
      { goal: 'Inspect', constraints: [] }, execution(parent('rollover-exhausted-parent')),
    )).resolves.toMatchObject({
      status: 'failed',
      summary: expect.stringContaining('exhausted 0 rollovers at 9000 tokens'),
    })
    expect(handle.dispose).toHaveBeenCalledOnce()
  })

  it.each([
    ['invalid-tool', 'failed'],
    ['repeated-failure', 'blocked'],
    ['no-progress', 'blocked'],
    ['max-tool-calls', 'failed'],
    ['max-steps', 'failed'],
    ['timeout', 'failed'],
  ] as const)('maps the %s guard to a bounded structured %s result', async (reason, status) => {
    const handle = runHandle({ result: { output: [], stopReason: 'error' } })
    let states: BrowserTaskStateStore
    const fixture = managerFixture(async (_provider, request) => {
      const taskId = request.agentOptions?.browserWorkerTaskId as BrowserTaskId
      const worker = { options: { browserWorkerTaskId: taskId } } as unknown as Agent
      const limits = {
        maxSteps: 100,
        maxToolCalls: 100,
        maxNoProgressActions: 100,
        maxRepeatedFailures: 100,
        timeoutMs: 100_000,
      }
      let now: number | undefined
      if (reason === 'invalid-tool') {
        states.recordToolResult(
          toolExecution(worker, 'bash', { command: 'ignored' }),
          toolFailure('UNKNOWN_TOOL'),
        )
      } else if (reason === 'repeated-failure') {
        states.recordToolResult(
          toolExecution(worker, 'browser_page_click', { tabId: 7, ref: 'opaque' }),
          toolFailure('STALE_REF'),
        )
        limits.maxRepeatedFailures = 1
      } else if (reason === 'no-progress') {
        states.recordToolResult(toolExecution(worker, 'browser_status', {}), toolResult({}))
        limits.maxNoProgressActions = 1
      } else if (reason === 'max-tool-calls') {
        states.recordToolResult(
          toolExecution(worker, 'browser_tabs_navigate', {
            tabId: 7, url: 'https://example.test/done',
          }),
          toolResult({ tabId: 7, url: 'https://example.test/done', title: 'Done' }),
        )
        limits.maxToolCalls = 1
      } else if (reason === 'max-steps') {
        states.recordStep(worker)
        states.recordStep(worker)
        limits.maxSteps = 1
      } else {
        now = Number.MAX_SAFE_INTEGER
      }
      expect(states.enforceLimits(worker, limits, now)).toMatchObject({ reason })
      return handle.run
    })
    states = fixture.states
    const result = await fixture.manager.run(
      { goal: 'Inspect', constraints: [] },
      execution(parent(`guard-${reason}-parent`)),
    )
    expect(result).toMatchObject({ status, needsUserDecision: false })
    expect(result.summary).toContain('stopped deterministically')
    if (reason === 'max-tool-calls') {
      expect(result.currentUrl).toBe('https://example.test/done')
    }
    expect(handle.dispose).toHaveBeenCalledOnce()
  })

  it('returns a structured failure when the wall-clock timeout aborts a generation', async () => {
    const dispose = vi.fn(async () => undefined)
    const { manager } = managerFixture(async (_provider, request) => ({
      id: SessionId('wall-clock-timeout-run'),
      localAgent: parent('wall-clock-timeout-worker', 1),
      result: new Promise<SubagentResult>((_resolve, reject) => {
        request.signal.addEventListener('abort', () => reject(request.signal.reason), { once: true })
      }),
      dispose,
    }), { browserWorkerTaskTimeoutMs: 10 })

    await expect(manager.run(
      {
        goal: 'Inspect',
        constraints: [],
        deliverables: [{
          purpose: 'proof',
          kind: 'screenshot',
          destination: { scope: 'session-cwd' },
          collision: 'error',
          required: true,
        }],
      },
      execution(parent('wall-clock-timeout-parent')),
    )).resolves.toMatchObject({
      status: 'failed',
      summary: expect.stringContaining('10 ms task timeout'),
      needsUserDecision: false,
      deliveries: [{ errorCode: 'DELIVERY_UNAVAILABLE' }],
    })
    await expect(manager.run(
      { goal: 'Inspect', constraints: [] },
      execution(parent('wall-clock-timeout-without-delivery-parent')),
    )).resolves.toMatchObject({
      status: 'failed',
      deliveryStatus: 'not-requested',
    })
    expect(dispose).toHaveBeenCalledTimes(2)
  })

  it('verifies and delivers a Worker artifact through the trusted parent cwd boundary', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'dsh-manager-delivery-'))
    roots.push(cwd)
    const artifacts = new ArtifactStore(join(cwd, '.artifacts'), {
      maxBytes: 4096,
      ttlMs: 60_000,
      networkBodyPreviewChars: 16,
    })
    const start = vi.fn(async (_provider: string, request: SubagentStartRequest) => {
      const owner = request.agentOptions?.browserWorkerTaskId as BrowserTaskId
      const saved = await artifacts.saveScreenshot({
        dataUrl: 'data:image/png;base64,AQIDBA==',
        format: 'png',
      }, owner) as { artifact: { id: string } }
      return runHandle({
        result: outcome({
          structured: {
            ...completed,
            artifacts: [{ artifactId: saved.artifact.id, purpose: 'proof' }],
            sideEffects: 'confirmed',
          },
        }),
      }).run
    })
    const { manager } = managerFixture(start, {}, artifacts)
    const result = await manager.run({
      goal: 'Capture proof',
      constraints: [],
      deliverables: [{
        purpose: 'proof',
        kind: 'screenshot',
        destination: { scope: 'session-cwd', relativePath: 'proof.png' },
        collision: 'error',
        required: true,
      }],
    }, execution(parent('delivery-parent', 0, cwd)))
    expect(result).toMatchObject({
      status: 'completed',
      executionStatus: 'completed',
      deliveryStatus: 'completed',
      deliveries: [{ status: 'delivered', relativePath: 'proof.png' }],
      artifacts: [{ purpose: 'proof', kind: 'screenshot' }],
    })
    await expect(readFile(join(cwd, 'proof.png')))
      .resolves.toEqual(Buffer.from([1, 2, 3, 4]))
    const artifactId = result.artifacts?.[0]?.id
    expect(artifactId).toBeDefined()
    expect(await artifacts.resolveGranted(artifactId ?? '', 'delivery-parent')).toBeDefined()
    expect(start).toHaveBeenCalledOnce()
  })

  it('resolves only extension-verified Worker-owned locator claims for the parent', async () => {
    const locators = new LocatorStore()
    let capturedId = ''
    let taskOwner = '' as BrowserTaskId
    const start = vi.fn(async (_provider: string, request: SubagentStartRequest) => {
      taskOwner = request.agentOptions?.browserWorkerTaskId as BrowserTaskId
      const candidate = {
        type: 'css', value: 'a[data-testid="daily-checkin"]', matchCount: 1,
        verified: true, stability: 'high', strategy: 'test-attribute',
      }
      const captured = locators.capture({
        frame: {
          frameId: 0, parentFrameId: -1, url: 'https://example.test/',
          origin: 'https://example.test', isMainFrame: true,
        },
        scope: 'document', recommended: candidate, candidates: [candidate], limitations: [],
      }, taskOwner) as { locator: { id: string } }
      capturedId = captured.locator.id
      return runHandle({
        result: outcome({
          structured: {
            ...completed,
            locatorClaims: [
              { locatorId: capturedId, purpose: 'daily check-in link' },
              { locatorId: '77b35f6e-5e62-4a96-8e11-d067477838d3', purpose: 'fabricated' },
            ],
            sideEffects: 'none',
          },
        }),
      }).run
    })
    const { manager } = managerFixture(start, {}, undefined, locators)
    const result = await manager.run(
      { goal: 'Capture a reusable locator', constraints: [] },
      execution(parent('locator-parent')),
    )
    expect(result).toMatchObject({
      status: 'completed',
      locators: [{
        id: capturedId,
        purpose: 'daily check-in link',
        recommended: { value: 'a[data-testid="daily-checkin"]', verified: true },
      }],
    })
    expect(JSON.stringify(result)).not.toContain('fabricated')
    expect(locators.resolveOwnedClaims(taskOwner, [{
      locatorId: capturedId, purpose: 'daily check-in link',
    }])).toEqual([])
  })

  it('returns partial after required delivery failure without replaying browser execution', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'dsh-manager-partial-'))
    roots.push(cwd)
    const artifacts = new ArtifactStore(join(cwd, '.artifacts'), {
      maxBytes: 4096,
      ttlMs: 60_000,
      networkBodyPreviewChars: 16,
    })
    const start = vi.fn(async () => runHandle({
      result: outcome({ structured: { ...completed, sideEffects: 'confirmed' } }),
    }).run)
    const { manager } = managerFixture(start, {}, artifacts)
    const result = await manager.run({
      goal: 'Capture proof',
      constraints: [],
      deliverables: [{
        purpose: 'proof',
        kind: 'screenshot',
        destination: { scope: 'session-cwd', relativePath: 'proof.png' },
        collision: 'error',
        required: true,
      }],
    }, execution(parent('partial-parent', 0, cwd)))
    expect(result).toMatchObject({
      status: 'partial',
      executionStatus: 'completed',
      deliveryStatus: 'failed',
      sideEffects: 'confirmed',
      deliveries: [{ status: 'failed', errorCode: 'ARTIFACT_NOT_FOUND' }],
    })
    expect(result.summary).toContain('Browser execution finished')
    expect(start).toHaveBeenCalledOnce()
  })

  it('does not fail browser execution for an optional unavailable delivery', async () => {
    const start = vi.fn(async () => runHandle().run)
    const { manager } = managerFixture(start)
    const result = await manager.run({
      goal: 'Inspect',
      constraints: [],
      deliverables: [{
        purpose: 'optional-proof',
        kind: 'screenshot',
        destination: { scope: 'session-cwd' },
        collision: 'error',
        required: false,
      }],
    }, execution(parent('optional-delivery-parent')))
    expect(result).toMatchObject({
      status: 'completed',
      executionStatus: 'completed',
      deliveryStatus: 'failed',
      deliveries: [{ errorCode: 'DELIVERY_UNAVAILABLE', required: false }],
    })
    expect(start).toHaveBeenCalledOnce()
  })

  it('maps a structurally invalid Worker outcome to a safe failure result', async () => {
    const start = vi.fn(async () => runHandle({
      result: outcome({ structured: { ...completed, extra: 'unsafe' } }),
    }).run)
    const { manager } = managerFixture(start)
    await expect(manager.run(
      { goal: 'Inspect', constraints: [] },
      execution(parent('invalid-structured-parent')),
    )).resolves.toMatchObject({
      status: 'failed',
      executionStatus: 'failed',
      summary: 'Browser Worker returned an invalid structured outcome.',
    })
  })

  it('preserves a bounded question and unmet requirements in the parent result', async () => {
    const start = vi.fn(async () => runHandle({
      result: outcome({
        structured: {
          status: 'needs_user_input',
          summary: 'A choice is required.',
          needsUserDecision: true,
          question: 'Which account should be used?',
          unmetRequirements: ['The selection has not been made.'],
          sideEffects: 'none',
        },
      }),
    }).run)
    const { manager } = managerFixture(start)
    const agent = parent('question-parent')
    await expect(manager.run(
      { goal: 'Choose an account', constraints: [] },
      execution(agent),
    )).resolves.toMatchObject({
      status: 'needs_user_input',
      question: 'Which account should be used?',
      unmetRequirements: ['The selection has not been made.'],
      retryable: false,
      blockerCode: 'BROWSER_USER_INPUT_REQUIRED',
    })
    await expect(manager.run(
      { goal: 'Choose again', constraints: [] }, execution(agent),
    )).resolves.toMatchObject({
      status: 'blocked',
      summary: expect.stringContaining('requested user input'),
      blockerCode: 'PARENT_BROWSER_CIRCUIT_OPEN',
    })
    expect(start).toHaveBeenCalledOnce()
  })
})
