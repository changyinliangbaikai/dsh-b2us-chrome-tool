import { describe, expect, it } from 'vitest'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { Session, SessionId } from '@deepseek-ai/dsh-session'
import { ParentBrowserCircuitBreaker } from '../../../src/browser-worker/parent-circuit.js'

function parent(id: string, turn?: number): Agent {
  const sessionId = SessionId(id)
  const session = Session.create(sessionId, undefined, {
    version: 0,
    id: sessionId,
    createdAt: Date.now(),
    isSeeded: false,
  })
  if (turn !== undefined) session.append('turn/start', { turn })
  return { id: sessionId, options: {}, session } as unknown as Agent
}

function admit(breaker: ParentBrowserCircuitBreaker, agent: Agent) {
  const decision = breaker.admit(agent)
  if (!decision.allowed) throw new Error('Expected the browser delegation to be admitted.')
  return decision.admission
}

describe('parent Session browser circuit', () => {
  it('enforces the aggregate delegation limit without treating successful outcomes as failures', () => {
    const breaker = new ParentBrowserCircuitBreaker(2, 2)
    const agent = parent('delegation-limit-parent')
    expect(breaker.settle(admit(breaker, agent), 'completed')).toBeUndefined()
    expect(breaker.settle(admit(breaker, agent), 'partial')).toBeUndefined()

    expect(breaker.admit(agent)).toEqual({
      allowed: false,
      snapshot: {
        turn: 0,
        delegations: 2,
        unsuccessfulDelegations: 0,
        maxDelegations: 2,
        maxUnsuccessfulDelegations: 2,
        openReason: 'max-delegations',
      },
    })
  })

  it('opens after cumulative blocked and failed outcomes even when success occurs between them', () => {
    const breaker = new ParentBrowserCircuitBreaker(8, 2)
    const agent = parent('unsuccessful-parent', 1)
    expect(breaker.settle(admit(breaker, agent), 'blocked')).toBeUndefined()
    expect(breaker.settle(admit(breaker, agent), 'completed')).toBeUndefined()
    expect(breaker.settle(admit(breaker, agent), 'failed')).toMatchObject({
      turn: 1,
      delegations: 3,
      unsuccessfulDelegations: 2,
      openReason: 'max-unsuccessful',
    })
    expect(breaker.admit(agent)).toMatchObject({
      allowed: false,
      snapshot: { openReason: 'max-unsuccessful' },
    })
  })

  it('opens immediately when the Worker needs user input and rejects double settlement', () => {
    const breaker = new ParentBrowserCircuitBreaker(8, 2)
    const agent = parent('user-input-parent', 1)
    const admission = admit(breaker, agent)
    expect(breaker.settle(admission, 'needs_user_input')).toMatchObject({
      openReason: 'needs-user-input',
      unsuccessfulDelegations: 0,
    })
    expect(() => breaker.settle(admission, 'completed')).toThrow('already settled')
  })

  it('isolates parent Sessions, resets on a later turn, and clears lifecycle state', () => {
    const breaker = new ParentBrowserCircuitBreaker(1, 2)
    const first = parent('first-parent', 1)
    const second = parent('second-parent', 1)
    expect(breaker.settle(admit(breaker, first), 'completed')).toBeUndefined()
    expect(breaker.admit(first)).toMatchObject({ allowed: false })
    expect(breaker.settle(admit(breaker, second), 'completed')).toBeUndefined()

    first.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    first.session.append('turn/start', { turn: 2 })
    expect(breaker.settle(admit(breaker, first), 'completed')).toBeUndefined()
    breaker.clear()
    expect(breaker.admit(first)).toMatchObject({ allowed: true })
  })
})
