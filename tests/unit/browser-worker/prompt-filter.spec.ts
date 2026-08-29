import { describe, expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { PromptAssembly, PromptSection } from '@deepseek-ai/dsh-system-prompt'
import {
  registerBrowserDelegationGuidance,
  registerBrowserWorkerPromptFilter,
} from '../../../src/browser-worker/prompt-filter.js'

function assembly(): PromptAssembly {
  return {
    sections: [
      { name: 'identity', text: 'identity' },
      { name: 'tool:bash', text: 'Use bash.' },
      { name: 'tool:browser_status', text: 'Use browser status.' },
      { name: 'tool:structured_output', text: 'Use structured output.' },
    ],
    contexts: [],
    tools: [
      { name: 'browser_status', description: 'status', parameters: {} },
      { name: 'structured_output', description: 'finish', parameters: {} },
    ],
    variables: {},
  }
}

describe('Browser Worker prompt consistency', () => {
  it('removes inherited guidance for tools absent from the Worker schema only', async () => {
    let listener: ((...args: never[]) => unknown) | undefined
    const ctx = {
      on: vi.fn((_name, value) => { listener = value }),
    } as unknown as Context
    registerBrowserWorkerPromptFilter(ctx)
    const filter = listener as unknown as (
      initial: PromptAssembly,
      context: { agent?: Agent },
      next: () => Promise<PromptAssembly>,
    ) => Promise<PromptAssembly>
    const value = assembly()
    const worker = {
      options: { browserWorkerTaskId: 'browser-task:test' },
    } as unknown as Agent
    const filtered = await filter(value, { agent: worker }, async () => value)
    expect(filtered.sections.map(section => section.name)).toEqual([
      'identity',
      'tool:browser_status',
      'tool:structured_output',
    ])
    const ordinary = await filter(value, { agent: { options: {} } as Agent }, async () => value)
    expect(ordinary).toBe(value)
  })

  it('registers parent-only guidance for artifacts, partial results, and credentials', () => {
    let section: PromptSection | undefined
    const promptCtx = {
      systemPrompt: {
        section(value: PromptSection) {
          section = value
          return () => undefined
        },
      },
      effect(execute: () => unknown) { return execute() },
    }
    const ctx = {
      inject: vi.fn((_services, callback) => callback(promptCtx)),
    } as unknown as Context
    registerBrowserDelegationGuidance(ctx)
    expect(section?.name).toBe('dsh-auto-chrome:delegation-safety')
    if (typeof section?.text !== 'function') throw new Error('Expected dynamic guidance.')
    const parentText = section.text({ agent: { options: {} } as Agent })
    expect(parentText).toContain('typed deliverable')
    expect(parentText).toContain('status=partial')
    expect(parentText).toContain('plaintext passwords')
    expect(parentText).toContain('temporary servers')
    expect(parentText).toContain('retryable=false')
    expect(parentText).toContain('PARENT_BROWSER_CIRCUIT_OPEN')
    expect(section.text({
      agent: { options: { browserWorkerTaskId: 'browser-task:test' } } as unknown as Agent,
    })).toBe('')
  })
})
