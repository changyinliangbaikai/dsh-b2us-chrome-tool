import { randomBytes } from 'node:crypto'
import { BridgeError, ProtocolError } from '../domain/errors.js'
import { handshakeTranscript } from '../protocol/auth.js'
import {
  PROTOCOL_VERSION,
  type AuthenticateMessage,
  type ChallengeMessage,
  type HelloMessage,
} from '../protocol/messages.js'
import { hmacProof, proofsEqual } from './websocket-utils.js'

export interface PendingHandshake {
  hello: HelloMessage
  serverNonce: string
}

export function beginHandshake(
  originExtensionId: string,
  hello: HelloMessage,
  token: string,
): { pending: PendingHandshake; challenge: ChallengeMessage } {
  if (hello.client.extensionId !== originExtensionId) {
    throw new ProtocolError('Extension ID mismatch.')
  }
  const serverNonce = randomBytes(32).toString('hex')
  const transcript = handshakeTranscript(
    'server',
    PROTOCOL_VERSION,
    originExtensionId,
    hello.clientNonce,
    serverNonce,
  )
  return {
    pending: { hello, serverNonce },
    challenge: {
      kind: 'challenge',
      protocolVersion: PROTOCOL_VERSION,
      clientNonce: hello.clientNonce,
      serverNonce,
      proof: hmacProof(token, transcript),
    },
  }
}

export function verifyClientProof(
  pending: PendingHandshake,
  authenticate: AuthenticateMessage,
  token: string,
): void {
  if (authenticate.clientNonce !== pending.hello.clientNonce) {
    throw new ProtocolError('Handshake nonce mismatch.')
  }
  const transcript = handshakeTranscript(
    'client',
    PROTOCOL_VERSION,
    pending.hello.client.extensionId,
    pending.hello.clientNonce,
    pending.serverNonce,
  )
  if (!proofsEqual(authenticate.proof, hmacProof(token, transcript))) {
    throw new BridgeError('Authentication failed.', 'AUTH_FAILED')
  }
}
