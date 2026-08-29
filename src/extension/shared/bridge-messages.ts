import { isHandshakeNonce, isHandshakeProof } from '../../protocol/auth.js'
import type { JsonValue } from '../../domain/json.js'
import {
  PROTOCOL_VERSION,
  type CancelMessage,
  type ChallengeMessage,
  type ReadyMessage,
  type ResultMessage,
} from '../../protocol/messages.js'

export function isChallengeMessage(value: unknown): value is ChallengeMessage {
  if (!isRecord(value)) return false
  return value.kind === 'challenge'
    && value.protocolVersion === PROTOCOL_VERSION
    && isHandshakeNonce(value.clientNonce)
    && isHandshakeNonce(value.serverNonce)
    && isHandshakeProof(value.proof)
}

export function isReadyMessage(value: unknown): value is ReadyMessage {
  if (!isRecord(value)) return false
  return value.kind === 'ready'
    && value.protocolVersion === PROTOCOL_VERSION
    && typeof value.sessionId === 'string'
    && typeof value.heartbeatMs === 'number'
}

export function isHeartbeat(value: unknown): value is { kind: 'ping' | 'pong'; timestamp: number } {
  return isRecord(value)
    && (value.kind === 'ping' || value.kind === 'pong')
    && typeof value.timestamp === 'number'
}

export function isCancelMessage(value: unknown): value is CancelMessage {
  return isRecord(value) && value.kind === 'cancel' && typeof value.requestId === 'string'
}

export function createResultMessage(
  requestId: string,
  ok: boolean,
  result?: JsonValue,
  error?: { code: string; message: string; details?: JsonValue },
): ResultMessage {
  return ok
    ? { kind: 'result', requestId, ok: true, ...(result === undefined ? {} : { result }) }
    : {
        kind: 'result',
        requestId,
        ok: false,
        error: error ?? { code: 'INTERNAL_ERROR', message: 'Unknown command error.' },
      }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
