import { handshakeTranscript, type HandshakeRole } from '../../protocol/auth.js'
import { PROTOCOL_VERSION } from '../../protocol/messages.js'

export function randomHandshakeNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  return [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('')
}

export async function handshakeProof(
  token: string,
  role: HandshakeRole,
  extensionId: string,
  clientNonce: string,
  serverNonce: string,
): Promise<string> {
  const encoder = new TextEncoder()
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(token),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const transcript = handshakeTranscript(
    role,
    PROTOCOL_VERSION,
    extensionId,
    clientNonce,
    serverNonce,
  )
  const signature = new Uint8Array(
    await crypto.subtle.sign('HMAC', key, encoder.encode(transcript)),
  )
  return [...signature].map(byte => byte.toString(16).padStart(2, '0')).join('')
}

export function handshakeProofsEqual(actual: string, expected: string): boolean {
  if (actual.length !== expected.length) return false
  let difference = 0
  for (let index = 0; index < actual.length; index += 1) {
    difference |= actual.charCodeAt(index) ^ expected.charCodeAt(index)
  }
  return difference === 0
}
