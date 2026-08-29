export type HandshakeRole = 'server' | 'client'

const NONCE_PATTERN = /^[a-f0-9]{64}$/
const PROOF_PATTERN = /^[a-f0-9]{64}$/

/** Stable transcript shared by Node and the extension Web Crypto implementation. */
export function handshakeTranscript(
  role: HandshakeRole,
  protocolVersion: number,
  extensionId: string,
  clientNonce: string,
  serverNonce: string,
): string {
  return [
    'dsh-auto-chrome-tool',
    String(protocolVersion),
    role,
    extensionId,
    clientNonce,
    serverNonce,
  ].join('\n')
}

export function isHandshakeNonce(value: unknown): value is string {
  return typeof value === 'string' && NONCE_PATTERN.test(value)
}

export function isHandshakeProof(value: unknown): value is string {
  return typeof value === 'string' && PROOF_PATTERN.test(value)
}
