import { createHmac } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { handshakeTranscript, isHandshakeNonce } from '../../../src/protocol/auth.js'
import { PROTOCOL_VERSION } from '../../../src/protocol/messages.js'
import {
  handshakeProof,
  handshakeProofsEqual,
  randomHandshakeNonce,
} from '../../../src/extension/shared/handshake.js'

const token = '0123456789abcdef0123456789abcdef'
const extensionId = 'abcdefghijklmnopabcdefghijklmnop'
const clientNonce = '11'.repeat(32)
const serverNonce = '22'.repeat(32)

describe('mutual HMAC handshake', () => {
  it('produces identical Web Crypto and Node proofs for the canonical transcript', async () => {
    const transcript = handshakeTranscript(
      'server',
      PROTOCOL_VERSION,
      extensionId,
      clientNonce,
      serverNonce,
    )
    const nodeProof = createHmac('sha256', token).update(transcript, 'utf8').digest('hex')
    await expect(handshakeProof(
      token,
      'server',
      extensionId,
      clientNonce,
      serverNonce,
    )).resolves.toBe(nodeProof)
  })

  it('uses 256-bit nonces and rejects altered proofs', async () => {
    const nonce = randomHandshakeNonce()
    expect(isHandshakeNonce(nonce)).toBe(true)
    const proof = await handshakeProof(token, 'client', extensionId, nonce, serverNonce)
    expect(handshakeProofsEqual(proof, proof)).toBe(true)
    const replacement = proof.endsWith('0') ? '1' : '0'
    expect(handshakeProofsEqual(proof, `${proof.slice(0, -1)}${replacement}`)).toBe(false)
  })
})
