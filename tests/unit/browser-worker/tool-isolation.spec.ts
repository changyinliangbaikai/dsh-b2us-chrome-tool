import { describe, expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { Session, SessionId } from '@deepseek-ai/dsh-session'
import { registerBrowserToolIsolation } from '../../../src/browser-worker/tool-isolation.js'
import { LOW_LEVEL_BROWSER_TOOL_NAMES } from '../../../src/browser-worker/tool-catalog.js'

describe('Browser Worker isolation registration', () => {
  it('immediately restricts Agents that already exist and releases the restriction on cleanup', () => {
    const release = vi.fn()
    const restrict = vi.fn(() => release)
    const agent = {
      options: {},
      session: Session.create(SessionId('preexisting-parent')),
      ctx: { tools: { restrict } },
    } as unknown as Agent
    let cleanup: (() => void) | undefined
    const ctx = {
      agents: { list: () => [agent] },
      on: vi.fn(() => () => undefined),
      tools: { guard: vi.fn() },
      effect(factory: () => () => void) { cleanup = factory() },
    } as unknown as Context
    registerBrowserToolIsolation(ctx)
    expect(restrict).toHaveBeenCalledWith({ deny: LOW_LEVEL_BROWSER_TOOL_NAMES })
    cleanup?.()
    expect(release).toHaveBeenCalledOnce()
  })
})
