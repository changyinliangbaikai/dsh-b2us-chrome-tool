import type { JsonValue } from '../domain/json.js'
import type { BrowserAction } from '../protocol/actions.js'
import type { PublicSession } from './session-registry.js'

export interface BridgeStatus {
  state: 'disabled' | 'starting' | 'listening' | 'stopped' | 'failed'
  address: string
  pendingRequests: number
  sessions: PublicSession[]
  error?: string
}

export interface CallOptions {
  sessionId?: string
  timeoutMs?: number
  signal?: AbortSignal
}

/** Replaceable transport boundary; the first implementation is loopback WebSocket. */
export interface BrowserTransport {
  start(): Promise<void>
  stop(): Promise<void>
  status(): BridgeStatus
  call(
    action: BrowserAction,
    payload: { [key: string]: JsonValue },
    options?: CallOptions,
  ): Promise<JsonValue>
}
