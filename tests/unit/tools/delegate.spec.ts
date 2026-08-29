import { describe, expect, it, vi } from 'vitest'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { BrowserTaskInput } from '../../../src/browser-worker/state-store.js'
import { createDelegateTool, type BrowserTaskRunner } from '../../../src/tools/delegate.js'

const completed = {
  status: 'completed',
  executionStatus: 'completed',
  deliveryStatus: 'not-requested',
  summary: 'Browser goal completed.',
  needsUserDecision: false,
  sideEffects: 'none',
  retryable: false,
} as const

function runContext(): ToolRunContext {
  return { signal: new AbortController().signal } as ToolRunContext
}

describe('browser_delegate_task', () => {
  it('forwards a bounded goal with and without optional routing fields', async () => {
    const inputs: BrowserTaskInput[] = []
    const tool = createDelegateTool({
      async run(input) { inputs.push(input); return completed },
    })
    await expect(tool.execute({ goal: 'Inspect', constraints: [] }, runContext()))
      .resolves.toEqual(completed)
    await expect(tool.execute({
      goal: 'Open the report', constraints: ['Do not submit'], tabId: 7, sessionId: 'bridge-1',
    }, runContext())).resolves.toEqual(completed)
    expect(inputs).toEqual([
      { goal: 'Inspect', constraints: [], deliverables: [] },
      {
        goal: 'Open the report',
        constraints: ['Do not submit'],
        deliverables: [],
        tabId: 7,
        sessionId: 'bridge-1',
      },
    ])
    expect(tool.output.render({}, completed)).toEqual([{
      type: 'text', text: JSON.stringify(completed),
    }])
  })

  it.each([
    [{ goal: '   ' }, 'goal'],
    [{ goal: 'x'.repeat(2001) }, 'goal'],
    [{ goal: 'ok', constraints: Array.from({ length: 17 }, () => 'x') }, 'constraints'],
    [{ goal: 'ok', constraints: [''] }, 'constraints'],
    [{ goal: 'ok', constraints: ['x'.repeat(501)] }, 'constraints'],
    [{ goal: 'ok', tabId: Number.MAX_SAFE_INTEGER + 1 }, 'tabId'],
    [{ goal: 'ok', tabId: 0 }, 'tabId'],
    [{ goal: 'ok', sessionId: '' }, 'sessionId'],
    [{ goal: 'ok', sessionId: 'x'.repeat(201) }, 'sessionId'],
    [{ goal: 'password=plain-text' }, 'plaintext credentials'],
    [{ goal: 'ok', constraints: ['令牌：plain-text'] }, 'plaintext credentials'],
  ] as const)('rejects semantically invalid input %#', async (args, message) => {
    const tool = createDelegateTool({ run: vi.fn() } as unknown as BrowserTaskRunner)
    await expect(tool.execute(args, runContext())).rejects.toThrow(message)
  })

  it('normalizes typed artifact delivery defaults before dispatch', async () => {
    const inputs: BrowserTaskInput[] = []
    const tool = createDelegateTool({
      async run(input) { inputs.push(input); return completed },
    })
    await tool.execute({
      goal: 'Capture evidence',
      deliverables: [{
        purpose: ' proof ',
        kind: 'screenshot',
        destination: { scope: 'session-cwd', relativePath: 'reports/proof.png' },
      }, {
        purpose: 'body',
        kind: 'network-body',
        destination: { scope: 'session-cwd' },
        collision: 'rename',
        required: false,
      }],
    }, runContext())
    expect(inputs[0]?.deliverables).toEqual([
      {
        purpose: 'proof',
        kind: 'screenshot',
        destination: { scope: 'session-cwd', relativePath: 'reports/proof.png' },
        collision: 'error',
        required: true,
      },
      {
        purpose: 'body',
        kind: 'network-body',
        destination: { scope: 'session-cwd' },
        collision: 'rename',
        required: false,
      },
    ])
  })

  it.each([
    [{
      goal: 'ok',
      deliverables: Array.from({ length: 9 }, (_, index) => ({
        purpose: `p${index}`,
        kind: 'screenshot',
        destination: { scope: 'session-cwd' },
      })),
    }, 'at most 8'],
    [{
      goal: 'ok',
      deliverables: [{
        purpose: ' ',
        kind: 'screenshot',
        destination: { scope: 'session-cwd' },
      }],
    }, 'purpose'],
    [{
      goal: 'ok',
      deliverables: [{
        purpose: 'x'.repeat(121),
        kind: 'screenshot',
        destination: { scope: 'session-cwd' },
      }],
    }, 'purpose'],
    [{
      goal: 'ok',
      deliverables: ['a', 'a'].map(purpose => ({
        purpose,
        kind: 'screenshot',
        destination: { scope: 'session-cwd' },
      })),
    }, 'unique'],
    [{
      goal: 'ok',
      deliverables: [{
        purpose: 'proof',
        kind: 'screenshot',
        destination: { scope: 'session-cwd', relativePath: '../escape.png' },
      }],
    }, 'destination'],
  ] as const)('rejects unsafe deliverable input %#', async (args, message) => {
    const tool = createDelegateTool({ run: vi.fn() } as unknown as BrowserTaskRunner)
    await expect(tool.execute(args, runContext())).rejects.toThrow(message)
  })
})
