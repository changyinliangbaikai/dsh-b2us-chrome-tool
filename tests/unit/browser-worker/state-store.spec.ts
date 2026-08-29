import { describe, expect, it } from 'vitest'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ToolExecution, ToolExecutionResult } from '@deepseek-ai/dsh-tools'
import {
  failureAction,
  failureCode,
  failureSignature,
} from '../../../src/browser-worker/action-ledger.js'
import {
  BrowserTaskStateStore,
  browserWorkerTaskIdOf,
  type BrowserTaskLimits,
} from '../../../src/browser-worker/state-store.js'

function execution(agent: Agent, name: string, args: Record<string, unknown>): ToolExecution {
  return { agent, name, arguments: args } as unknown as ToolExecution
}

function result(value: unknown, isError = false): ToolExecutionResult {
  return { value, isError, content: [] } as unknown as ToolExecutionResult
}

function failure(code = 'STALE_REF'): ToolExecutionResult {
  return {
    isError: true,
    error: { message: 'safe failure', info: { name: 'BridgeError', code } },
    content: [],
  }
}

const generousLimits: BrowserTaskLimits = {
  maxSteps: 100,
  maxToolCalls: 100,
  maxNoProgressActions: 100,
  maxRepeatedFailures: 100,
  timeoutMs: 100_000,
}

describe('deterministic BrowserTaskState', () => {
  it('keeps only safe page metadata and a bounded action ledger', () => {
    const store = new BrowserTaskStateStore(2)
    const taskId = store.create({
      goal: 'Submit the form',
      constraints: ['Do not purchase'],
      deliverables: [{
        purpose: 'proof',
        kind: 'screenshot',
        destination: { scope: 'session-cwd', relativePath: 'private/path.png' },
        collision: 'error',
        required: true,
      }],
      tabId: 7,
      sessionId: 'bridge-1',
    })
    const agent = { options: { browserWorkerTaskId: taskId } } as unknown as Agent
    store.beginGeneration(taskId)
    store.recordToolResult(execution(agent, 'browser_page_observe', { tabId: 7 }), result({
      tabId: 7,
      url: 'https://example.test/form',
      title: 'Form',
      text: 'SECRET PAGE SOURCE',
      elements: [{ ref: 'opaque-ref', name: 'Submit' }],
    }))
    store.recordToolResult(execution(agent, 'browser_page_type', {
      tabId: 7, ref: 'opaque-ref', text: 'private input',
    }), result({ typed: true }))
    store.recordToolResult(execution(agent, 'browser_page_click', {
      tabId: 7, ref: 'opaque-ref',
    }), result({ clicked: true }))

    const checkpoint = store.checkpoint(taskId)
    const serialized = JSON.stringify(checkpoint)
    expect(checkpoint).toMatchObject({
      goal: 'Submit the form',
      generation: 1,
      deliverables: [{ purpose: 'proof', kind: 'screenshot', required: true }],
      currentPage: { tabId: 7, url: 'https://example.test/form', title: 'Form' },
    })
    expect(checkpoint.recentActions).toHaveLength(2)
    expect(serialized).toContain('13 characters')
    expect(serialized).not.toContain('private input')
    expect(serialized).not.toContain('SECRET PAGE SOURCE')
    expect(serialized).not.toContain('opaque-ref')
    expect(serialized).not.toContain('private/path.png')
  })

  it('tracks rollover reason per generation and ignores unrelated agents', () => {
    const store = new BrowserTaskStateStore(4)
    const taskId = store.create({ goal: 'Inspect', constraints: [] })
    const worker = { options: { browserWorkerTaskId: taskId } } as unknown as Agent
    const ordinary = { options: {} } as Agent
    expect(browserWorkerTaskIdOf(ordinary)).toBeUndefined()
    expect(store.markRollover(ordinary, 'soft-token-limit', 96_001)).toBe(false)
    expect(store.recordToolResult(execution(ordinary, 'browser_tabs_list', {}), result({})))
      .toBe(false)
    expect(store.beginGeneration(taskId)).toBe(1)
    store.markRollover(worker, 'soft-token-limit', 96_001)
    expect(store.rollover(taskId)).toEqual({ reason: 'soft-token-limit', measuredTokens: 96_001 })
    expect(store.beginGeneration(taskId)).toBe(2)
    expect(store.rollover(taskId)).toBeUndefined()
    store.remove(taskId)
    expect(() => store.checkpoint(taskId)).toThrow('Unknown Browser Worker task')
  })

  it('records failures without copying error content', () => {
    const store = new BrowserTaskStateStore(4)
    const taskId = store.create({ goal: 'Inspect', constraints: [] })
    const worker = { options: { browserWorkerTaskId: taskId } } as unknown as Agent
    store.beginGeneration(taskId)
    store.recordToolResult(
      execution(worker, 'browser_page_extract', { tabId: 1 }),
      {
        isError: true,
        error: { message: 'SECRET FAILURE BODY' },
        content: [],
      },
    )
    expect(JSON.stringify(store.checkpoint(taskId))).toContain('failed')
    expect(JSON.stringify(store.checkpoint(taskId))).not.toContain('SECRET FAILURE BODY')
  })

  it('normalizes absent, empty, long, and non-error failure codes', () => {
    expect(failureAction('browser_status', undefined, 0)).toBe('Browser action failed.')
    expect(failureCode(result({ ok: true }))).toBe('UNCLASSIFIED')
    expect(failureCode({
      isError: true, error: { message: 'missing info' }, content: [],
    })).toBe('UNCLASSIFIED')
    expect(failureCode({
      isError: true,
      error: { message: 'empty', info: { name: 'BridgeError', code: '' } },
      content: [],
    })).toBe('UNCLASSIFIED')
    expect(failureCode(failure(`BAD CODE!${'X'.repeat(100)}`)))
      .toBe(`BAD_CODE_${'X'.repeat(71)}`)
    expect(failureSignature({
      name: 'browser_status', arguments: null,
    } as unknown as ToolExecution, 'FAILED')).toMatch(/^browser_status\|FAILED\|/)
  })

  it('derives URL-only metadata and content-free fallback action labels', () => {
    const store = new BrowserTaskStateStore(8)
    const taskId = store.create({ goal: 'Navigate', constraints: [] })
    const worker = { options: { browserWorkerTaskId: taskId } } as unknown as Agent
    store.beginGeneration(taskId)
    store.recordToolResult(
      execution(worker, 'browser_tabs_navigate', { url: 'https://example.test/fallback' }),
      result({}),
    )
    store.recordToolResult(execution(worker, 'browser_page_type', {}), result({ typed: true }))
    store.recordToolResult(
      execution(worker, 'structured_output', {}),
      result({ body: 'SECRET WORKER ERROR' }, true),
    )
    const checkpoint = store.checkpoint(taskId)
    expect(checkpoint.currentPage).toEqual({ url: 'https://example.test/fallback' })
    expect(checkpoint.recentActions).toContain('Typed 0 characters into a field.')
    expect(checkpoint.recentActions).toContain('Worker action failed (UNCLASSIFIED; repeated 1x).')
    expect(JSON.stringify(checkpoint)).not.toContain('SECRET WORKER ERROR')
  })

  it('classifies the same routable failure across recovery observations and stops at the limit', () => {
    const store = new BrowserTaskStateStore(16)
    const taskId = store.create({ goal: 'Click check-in', constraints: [], tabId: 7 })
    const worker = { options: { browserWorkerTaskId: taskId } } as unknown as Agent
    store.beginGeneration(taskId)
    for (let attempt = 0; attempt < 3; attempt += 1) {
      store.recordToolResult(
        execution(worker, 'browser_page_find', { tabId: 7, query: '每日签到' }),
        result({ tabId: 7 }),
      )
      store.recordToolResult(
        execution(worker, 'browser_page_click', { tabId: 7, ref: `fresh-${attempt}` }),
        failure(),
      )
    }

    expect(store.checkpoint(taskId).budget).toEqual({
      steps: 0,
      toolCalls: 6,
      noProgressActions: 6,
      repeatedFailures: 3,
      lastErrorCode: 'STALE_REF',
    })
    expect(store.stop(taskId)).toBeUndefined()
    const stop = store.enforceLimits(worker, { ...generousLimits, maxRepeatedFailures: 3 })
    expect(stop).toMatchObject({
      reason: 'repeated-failure', repeatedFailures: 3, errorCode: 'STALE_REF',
    })
    expect(store.enforceLimits(worker, generousLimits)).toEqual(stop)
    const serialized = JSON.stringify(store.checkpoint(taskId))
    expect(serialized).toContain('STALE_REF')
    expect(serialized).not.toContain('fresh-')
    expect(serialized).not.toContain('每日签到')
  })

  it('resets failure and no-progress counters only after meaningful progress', () => {
    const store = new BrowserTaskStateStore(8)
    const taskId = store.create({ goal: 'Click', constraints: [] })
    const worker = { options: { browserWorkerTaskId: taskId } } as unknown as Agent
    store.recordToolResult(
      execution(worker, 'browser_page_click', {
        tabId: 1,
        ref: 'secret-ref',
        nested: { enabled: true, values: [null, 3, 'target'] },
        omitted: undefined,
      }),
      failure('BAD CODE!'),
    )
    store.recordToolResult(
      execution(worker, 'browser_page_click_named', { tabId: 1, name: 'Submit' }),
      result({ clicked: true }),
    )
    expect(store.checkpoint(taskId).budget).toEqual({
      steps: 0, toolCalls: 2, noProgressActions: 0, repeatedFailures: 0,
    })
    expect(store.checkpoint(taskId).recentActions).toContain(
      'Found and clicked one exactly named page element.',
    )
  })

  it('enforces step, call, no-progress, and elapsed-time budgets independently', () => {
    const maxSteps = new BrowserTaskStateStore(4)
    const stepsId = maxSteps.create({ goal: 'Steps', constraints: [] })
    const stepsAgent = { options: { browserWorkerTaskId: stepsId } } as unknown as Agent
    expect(maxSteps.recordStep({ options: {} } as Agent)).toBe(false)
    maxSteps.recordStep(stepsAgent)
    maxSteps.recordStep(stepsAgent)
    maxSteps.recordStep(stepsAgent)
    expect(maxSteps.enforceLimits(stepsAgent, { ...generousLimits, maxSteps: 2 })?.reason)
      .toBe('max-steps')

    const maxCalls = new BrowserTaskStateStore(4)
    const callsId = maxCalls.create({ goal: 'Calls', constraints: [] })
    const callsAgent = { options: { browserWorkerTaskId: callsId } } as unknown as Agent
    maxCalls.recordToolResult(
      execution(callsAgent, 'browser_page_scroll', { tabId: 1, deltaY: 1 }),
      result({ scrolled: true }),
    )
    expect(maxCalls.enforceLimits(callsAgent, { ...generousLimits, maxToolCalls: 1 })?.reason)
      .toBe('max-tool-calls')

    const noProgress = new BrowserTaskStateStore(4)
    const progressId = noProgress.create({ goal: 'Observe', constraints: [] })
    const progressAgent = { options: { browserWorkerTaskId: progressId } } as unknown as Agent
    noProgress.recordToolResult(execution(progressAgent, 'browser_status', {}), result({}))
    noProgress.recordToolResult(execution(progressAgent, 'browser_tabs_list', {}), result({}))
    expect(noProgress.enforceLimits(
      progressAgent,
      { ...generousLimits, maxNoProgressActions: 2 },
    )?.reason).toBe('no-progress')

    const timed = new BrowserTaskStateStore(4)
    const timedId = timed.create({ goal: 'Timeout', constraints: [] })
    const timedAgent = { options: { browserWorkerTaskId: timedId } } as unknown as Agent
    expect(timed.enforceLimits(timedAgent, generousLimits)).toBeUndefined()
    expect(timed.enforceLimits(timedAgent, generousLimits, Number.MAX_SAFE_INTEGER)?.reason)
      .toBe('timeout')
    expect(timed.enforceLimits({ options: {} } as Agent, generousLimits)).toBeUndefined()
  })

  it('stops immediately after an unavailable Worker tool call and counts it', () => {
    const store = new BrowserTaskStateStore(4)
    const taskId = store.create({ goal: 'Inspect', constraints: [] })
    const worker = { options: { browserWorkerTaskId: taskId } } as unknown as Agent
    store.recordToolResult(execution(worker, 'bash', { command: 'ignored' }), result({}, true))
    expect(store.checkpoint(taskId).budget).toMatchObject({
      toolCalls: 1,
      noProgressActions: 1,
      lastErrorCode: 'INVALID_WORKER_TOOL',
    })
    expect(store.enforceLimits(worker, generousLimits)).toMatchObject({
      reason: 'invalid-tool',
      errorCode: 'INVALID_WORKER_TOOL',
    })
  })

  it('counts only the first screenshot at one stable progress revision', () => {
    const store = new BrowserTaskStateStore(8)
    const taskId = store.create({ goal: 'Capture', constraints: [], tabId: 7 })
    const worker = { options: { browserWorkerTaskId: taskId } } as unknown as Agent
    const capture = () => store.recordToolResult(
      execution(worker, 'browser_page_screenshot', { tabId: 7 }),
      result({ artifact: { id: 'opaque' } }),
    )
    capture()
    expect(store.checkpoint(taskId).budget.noProgressActions).toBe(0)
    capture()
    expect(store.checkpoint(taskId).budget.noProgressActions).toBe(1)
    store.recordToolResult(
      execution(worker, 'browser_page_click', { tabId: 7, ref: 'opaque' }),
      result({ clicked: true }),
    )
    capture()
    expect(store.checkpoint(taskId).budget.noProgressActions).toBe(0)
    capture()
    expect(store.checkpoint(taskId).budget.noProgressActions).toBe(1)

    const unknownTab = new BrowserTaskStateStore(2)
    const unknownId = unknownTab.create({ goal: 'Capture', constraints: [] })
    const unknownAgent = {
      options: { browserWorkerTaskId: unknownId },
    } as unknown as Agent
    unknownTab.recordToolResult(
      execution(unknownAgent, 'browser_page_screenshot', {}),
      result({ artifact: { id: 'opaque' } }),
    )
    expect(unknownTab.checkpoint(unknownId).budget.noProgressActions).toBe(0)
  })
})
