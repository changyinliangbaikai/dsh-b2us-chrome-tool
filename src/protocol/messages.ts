import { ProtocolError } from '../domain/errors.js'
import { isJsonValue, isRecord, type JsonValue } from '../domain/json.js'
import { isBrowserAction, type BrowserAction } from './actions.js'
import { isHandshakeNonce, isHandshakeProof } from './auth.js'

export const PROTOCOL_VERSION = 2

export interface ClientDescriptor {
  extensionId: string
  extensionVersion: string
  userAgent: string
  capabilities: string[]
}

export interface HelloMessage {
  kind: 'hello'
  protocolVersion: number
  clientNonce: string
  client: ClientDescriptor
}

export interface ChallengeMessage {
  kind: 'challenge'
  protocolVersion: number
  clientNonce: string
  serverNonce: string
  proof: string
}

export interface AuthenticateMessage {
  kind: 'authenticate'
  clientNonce: string
  proof: string
}

export interface ReadyMessage {
  kind: 'ready'
  protocolVersion: number
  sessionId: string
  heartbeatMs: number
}

export interface CommandMessage {
  kind: 'command'
  requestId: string
  action: BrowserAction
  payload: { [key: string]: JsonValue }
}

export interface CancelMessage {
  kind: 'cancel'
  requestId: string
}

export interface SuccessfulResultMessage {
  kind: 'result'
  requestId: string
  ok: true
  result?: JsonValue
}

export interface FailedResultMessage {
  kind: 'result'
  requestId: string
  ok: false
  error: {
    code: string
    message: string
    details?: JsonValue
  }
}

export type ResultMessage = SuccessfulResultMessage | FailedResultMessage

export interface HeartbeatMessage {
  kind: 'ping' | 'pong'
  timestamp: number
}

export type ServerMessage = ChallengeMessage | ReadyMessage | CommandMessage | CancelMessage | HeartbeatMessage
export type ClientMessage = HelloMessage | AuthenticateMessage | ResultMessage | HeartbeatMessage

export function parseClientMessage(data: string): ClientMessage {
  let value: unknown
  try {
    value = JSON.parse(data)
  } catch (error) {
    throw new ProtocolError('Message is not valid JSON.', error)
  }

  if (!isRecord(value) || typeof value.kind !== 'string') {
    throw new ProtocolError('Message must be an object with a kind.')
  }

  if (value.kind === 'hello') return parseHello(value)
  if (value.kind === 'authenticate') return parseAuthenticate(value)
  if (value.kind === 'result') return parseResult(value)
  if (value.kind === 'ping' || value.kind === 'pong') {
    if (typeof value.timestamp !== 'number') {
      throw new ProtocolError('Heartbeat timestamp must be a number.')
    }
    return { kind: value.kind, timestamp: value.timestamp }
  }
  throw new ProtocolError(`Unsupported client message kind: ${value.kind}`)
}

export function encodeServerMessage(message: ServerMessage): string {
  return JSON.stringify(message)
}

function parseHello(value: Record<string, unknown>): HelloMessage {
  if (
    value.protocolVersion !== PROTOCOL_VERSION
    || !isHandshakeNonce(value.clientNonce)
    || !isRecord(value.client)
  ) {
    throw new ProtocolError('Invalid hello message.')
  }

  const client = value.client
  if (
    typeof client.extensionId !== 'string'
    || typeof client.extensionVersion !== 'string'
    || typeof client.userAgent !== 'string'
    || !Array.isArray(client.capabilities)
    || !client.capabilities.every(item => typeof item === 'string')
  ) {
    throw new ProtocolError('Invalid client descriptor.')
  }

  return {
    kind: 'hello',
    protocolVersion: value.protocolVersion,
    clientNonce: value.clientNonce,
    client: {
      extensionId: client.extensionId,
      extensionVersion: client.extensionVersion,
      userAgent: client.userAgent,
      capabilities: client.capabilities,
    },
  }
}

function parseAuthenticate(value: Record<string, unknown>): AuthenticateMessage {
  if (!isHandshakeNonce(value.clientNonce) || !isHandshakeProof(value.proof)) {
    throw new ProtocolError('Invalid authenticate message.')
  }
  return {
    kind: 'authenticate',
    clientNonce: value.clientNonce,
    proof: value.proof,
  }
}

function parseResult(value: Record<string, unknown>): ResultMessage {
  if (typeof value.requestId !== 'string' || typeof value.ok !== 'boolean') {
    throw new ProtocolError('Invalid result envelope.')
  }

  if (value.ok) {
    if (value.result !== undefined && !isJsonValue(value.result)) {
      throw new ProtocolError('Result is not lossless JSON.')
    }
    return {
      kind: 'result',
      requestId: value.requestId,
      ok: true,
      ...(value.result === undefined ? {} : { result: value.result }),
    }
  }

  if (!isRecord(value.error)) throw new ProtocolError('Missing result error.')
  const code = value.error.code
  const message = value.error.message
  const details = value.error.details
  if (typeof code !== 'string' || typeof message !== 'string') {
    throw new ProtocolError('Invalid result error.')
  }
  if (details !== undefined && !isJsonValue(details)) {
    throw new ProtocolError('Error details are not lossless JSON.')
  }
  return {
    kind: 'result',
    requestId: value.requestId,
    ok: false,
    error: { code, message, ...(details === undefined ? {} : { details }) },
  }
}

export function isCommandMessage(value: unknown): value is CommandMessage {
  return isRecord(value)
    && value.kind === 'command'
    && typeof value.requestId === 'string'
    && isBrowserAction(value.action)
    && isRecord(value.payload)
    && isJsonValue(value.payload)
}
