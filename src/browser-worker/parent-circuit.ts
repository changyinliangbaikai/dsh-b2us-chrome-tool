import type { Agent } from '@deepseek-ai/dsh-agent'
import type { BrowserDelegateStatus } from './output.js'

export type ParentBrowserCircuitOpenReason =
  | 'max-delegations'
  | 'max-unsuccessful'
  | 'needs-user-input'

export interface ParentBrowserCircuitSnapshot {
  turn: number
  delegations: number
  unsuccessfulDelegations: number
  maxDelegations: number
  maxUnsuccessfulDelegations: number
  openReason: ParentBrowserCircuitOpenReason
}

interface ParentBrowserCircuitState {
  turn: number
  delegations: number
  unsuccessfulDelegations: number
  openReason?: ParentBrowserCircuitOpenReason
}

export interface ParentBrowserCircuitAdmission {
  readonly state: ParentBrowserCircuitState
  settled: boolean
}

export type ParentBrowserCircuitDecision =
  | { allowed: true; admission: ParentBrowserCircuitAdmission }
  | { allowed: false; snapshot: ParentBrowserCircuitSnapshot }

/**
 * Aggregates Browser Worker outcomes across one top-level Agent turn.
 * A later user turn replaces the state, so the browser-only circuit cannot
 * permanently lock a long-lived parent Session.
 */
export class ParentBrowserCircuitBreaker {
  readonly #states = new Map<string, ParentBrowserCircuitState>()

  constructor(
    private readonly maxDelegations: number,
    private readonly maxUnsuccessfulDelegations: number,
  ) {}

  admit(parent: Agent): ParentBrowserCircuitDecision {
    const state = this.#stateFor(parent)
    if (state.openReason !== undefined) {
      return { allowed: false, snapshot: this.#snapshot(state) }
    }
    if (state.delegations >= this.maxDelegations) {
      state.openReason = 'max-delegations'
      return { allowed: false, snapshot: this.#snapshot(state) }
    }
    state.delegations += 1
    return { allowed: true, admission: { state, settled: false } }
  }

  settle(
    admission: ParentBrowserCircuitAdmission,
    status: BrowserDelegateStatus,
  ): ParentBrowserCircuitSnapshot | undefined {
    if (admission.settled) {
      throw new Error('Parent browser circuit admission was already settled.')
    }
    admission.settled = true
    const state = admission.state
    if (status === 'needs_user_input') {
      state.openReason = 'needs-user-input'
    } else if (status === 'blocked' || status === 'failed') {
      state.unsuccessfulDelegations += 1
      if (state.unsuccessfulDelegations >= this.maxUnsuccessfulDelegations) {
        state.openReason = 'max-unsuccessful'
      }
    }
    return state.openReason === undefined ? undefined : this.#snapshot(state)
  }

  clear(): void {
    this.#states.clear()
  }

  #stateFor(parent: Agent): ParentBrowserCircuitState {
    const turn = currentParentTurn(parent)
    const existing = this.#states.get(parent.id)
    if (existing !== undefined && existing.turn === turn) return existing
    const state: ParentBrowserCircuitState = {
      turn,
      delegations: 0,
      unsuccessfulDelegations: 0,
    }
    this.#states.set(parent.id, state)
    return state
  }

  #snapshot(state: ParentBrowserCircuitState): ParentBrowserCircuitSnapshot {
    return {
      turn: state.turn,
      delegations: state.delegations,
      unsuccessfulDelegations: state.unsuccessfulDelegations,
      maxDelegations: this.maxDelegations,
      maxUnsuccessfulDelegations: this.maxUnsuccessfulDelegations,
      openReason: state.openReason as ParentBrowserCircuitOpenReason,
    }
  }
}

function currentParentTurn(parent: Agent): number {
  const latest = parent.session.snapshotEvents().findLast(event => event.type === 'turn/start')
  return latest?.data.turn ?? 0
}
