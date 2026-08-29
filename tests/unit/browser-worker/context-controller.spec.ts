import { describe, expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent, PreStepDecision } from '@deepseek-ai/dsh-agent'
import { Session, SessionId } from '@deepseek-ai/dsh-session'
import type { ResolvedConfig } from '../../../src/config/schema.js'
import { registerBrowserWorkerContext } from '../../../src/browser-worker/context-controller.js'
import { BrowserTaskStateStore } from '../../../src/browser-worker/state-store.js'
import { BROWSER_WORKER_TEST_CONFIG } from '../../helpers/browser-worker-config.js'

type PreStepHandler = (
  event: { agent: Agent; turn: number; step: number },
  next: () => Promise<PreStepDecision>,
) => Promise<PreStepDecision>

describe('Browser Worker context pressure control', () => {
  it('passes ordinary and under-limit steps but rolls over at the independent soft limit', async () => {
    let tokens = 0
    let preStep: PreStepHandler | undefined
    const ctx = {
      on(name: string, handler: unknown) {
        if (name === 'agent/pre-step') preStep = handler as PreStepHandler
        return () => undefined
      },
      tokenMeter: { measure: () => ({ totalTokens: tokens }) },
    } as unknown as Context
    const states = new BrowserTaskStateStore(4)
    const config = {
      ...BROWSER_WORKER_TEST_CONFIG,
      browserWorkerSoftTokenLimit: 4096,
      browserWorkerHardTokenLimit: 8192,
    } as unknown as ResolvedConfig
    registerBrowserWorkerContext(ctx, states, config)
    if (preStep === undefined) throw new Error('pre-step listener was not registered')
    const next = vi.fn(async (): Promise<PreStepDecision> => ({ kind: 'enter', messages: [] }))
    const ordinary = {
      options: {}, session: Session.create(SessionId('ordinary-context-agent')),
    } as unknown as Agent
    await expect(preStep({ agent: ordinary, turn: 1, step: 1 }, next))
      .resolves.toEqual({ kind: 'enter', messages: [] })
    const taskId = states.create({ goal: 'Inspect', constraints: [] })
    const worker = {
      options: { browserWorkerTaskId: taskId },
      session: Session.create(SessionId('soft-pressure-worker')),
    } as unknown as Agent
    tokens = 4095
    await expect(preStep({ agent: worker, turn: 1, step: 1 }, next))
      .resolves.toEqual({ kind: 'enter', messages: [] })
    tokens = 4096
    await expect(preStep({ agent: worker, turn: 1, step: 2 }, next))
      .resolves.toEqual({ kind: 'reject' })
    expect(states.rollover(taskId)).toEqual({
      reason: 'soft-token-limit', measuredTokens: 4096,
    })
    expect(next).toHaveBeenCalledTimes(2)
  })

  it('rejects a Worker before another model call when its deterministic step budget is exhausted', async () => {
    let preStep: PreStepHandler | undefined
    const ctx = {
      on(name: string, handler: unknown) {
        if (name === 'agent/pre-step') preStep = handler as PreStepHandler
        return () => undefined
      },
      tokenMeter: { measure: () => ({ totalTokens: 0 }) },
    } as unknown as Context
    const states = new BrowserTaskStateStore(4)
    const config = {
      ...BROWSER_WORKER_TEST_CONFIG,
      browserWorkerMaxSteps: 4,
    } as unknown as ResolvedConfig
    registerBrowserWorkerContext(ctx, states, config)
    if (preStep === undefined) throw new Error('pre-step listener was not registered')
    const taskId = states.create({ goal: 'Inspect', constraints: [] })
    const worker = {
      options: { browserWorkerTaskId: taskId },
      session: Session.create(SessionId('step-budget-worker')),
    } as unknown as Agent
    const next = vi.fn(async (): Promise<PreStepDecision> => ({ kind: 'enter', messages: [] }))

    for (let step = 1; step <= 4; step += 1) {
      await expect(preStep({ agent: worker, turn: 1, step }, next))
        .resolves.toEqual({ kind: 'enter', messages: [] })
    }
    await expect(preStep({ agent: worker, turn: 1, step: 5 }, next))
      .resolves.toEqual({ kind: 'reject' })
    expect(states.stop(taskId)).toMatchObject({ reason: 'max-steps', steps: 5 })
    expect(next).toHaveBeenCalledTimes(4)
  })
})
