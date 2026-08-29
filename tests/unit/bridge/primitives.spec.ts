import { describe, expect, it } from 'vitest'
import type WebSocket from 'ws'
import { beginHandshake, verifyClientProof } from '../../../src/bridge/server-handshake.js'
import { SessionRegistry, type ExtensionSession } from '../../../src/bridge/session-registry.js'
import {
  hmacProof,
  parseExtensionOrigin,
  proofsEqual,
  rawText,
  serverClients,
} from '../../../src/bridge/websocket-utils.js'
import { handshakeTranscript } from '../../../src/protocol/auth.js'
import { PROTOCOL_VERSION, type HelloMessage } from '../../../src/protocol/messages.js'

const TOKEN = '0123456789abcdef0123456789abcdef'
const EXTENSION_ID = 'abcdefghijklmnopabcdefghijklmnop'
const CLIENT_NONCE = '11'.repeat(32)

function hello(extensionId = EXTENSION_ID): HelloMessage {
  return {
    kind: 'hello',
    protocolVersion: PROTOCOL_VERSION,
    clientNonce: CLIENT_NONCE,
    client: {
      extensionId,
      extensionVersion: '0.1.0-test',
      userAgent: 'Chrome/Test',
      capabilities: ['tabs'],
    },
  }
}

function session(id: string, timestamp: number): ExtensionSession {
  return {
    id,
    socket: { marker: id } as unknown as WebSocket,
    client: hello().client,
    connectedAt: timestamp,
    lastSeenAt: timestamp,
  }
}

describe('server-side mutual authentication', () => {
  it('creates a verifiable server challenge and accepts the matching client proof', () => {
    const started = beginHandshake(EXTENSION_ID, hello(), TOKEN)
    expect(started.challenge).toMatchObject({
      kind: 'challenge',
      protocolVersion: PROTOCOL_VERSION,
      clientNonce: CLIENT_NONCE,
    })
    expect(started.challenge.serverNonce).toMatch(/^[a-f0-9]{64}$/)
    expect(started.challenge.proof).toBe(hmacProof(TOKEN, handshakeTranscript(
      'server',
      PROTOCOL_VERSION,
      EXTENSION_ID,
      CLIENT_NONCE,
      started.challenge.serverNonce,
    )))

    expect(() => verifyClientProof(started.pending, {
      kind: 'authenticate',
      clientNonce: CLIENT_NONCE,
      proof: hmacProof(TOKEN, handshakeTranscript(
        'client',
        PROTOCOL_VERSION,
        EXTENSION_ID,
        CLIENT_NONCE,
        started.challenge.serverNonce,
      )),
    }, TOKEN)).not.toThrow()
  })

  it('rejects an origin/client mismatch, a nonce mismatch, and an invalid proof', () => {
    expect(() => beginHandshake(EXTENSION_ID, hello('bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'), TOKEN))
      .toThrow('Extension ID mismatch')

    const started = beginHandshake(EXTENSION_ID, hello(), TOKEN)
    expect(() => verifyClientProof(started.pending, {
      kind: 'authenticate', clientNonce: '22'.repeat(32), proof: '33'.repeat(32),
    }, TOKEN)).toThrow('Handshake nonce mismatch')
    try {
      verifyClientProof(started.pending, {
        kind: 'authenticate', clientNonce: CLIENT_NONCE, proof: '33'.repeat(32),
      }, TOKEN)
      throw new Error('Expected authentication to fail.')
    } catch (error) {
      expect(error).toMatchObject({ code: 'AUTH_FAILED' })
    }
  })
})

describe('SessionRegistry', () => {
  it('tracks active sessions, public metadata, touch, removal, and clearing', () => {
    const registry = new SessionRegistry(2)
    const first = session('s1', 1_000)
    const second = session('s2', 2_000)

    expect(registry.get()).toBeUndefined()
    registry.add(first)
    registry.add(second)
    expect(registry.size).toBe(2)
    expect(registry.get()).toBe(second)
    expect(registry.get('s1')).toBe(first)
    expect(registry.get('missing')).toBeUndefined()

    registry.touch('s1', 3_000)
    registry.touch('missing', 4_000)
    expect(first.lastSeenAt).toBe(3_000)
    expect(registry.listInternal()).toEqual([first, second])
    expect(registry.list()).toEqual([
      {
        id: 's1',
        extensionId: EXTENSION_ID,
        extensionVersion: '0.1.0-test',
        capabilities: ['tabs'],
        connectedAt: new Date(1_000).toISOString(),
        lastSeenAt: new Date(3_000).toISOString(),
      },
      {
        id: 's2',
        extensionId: EXTENSION_ID,
        extensionVersion: '0.1.0-test',
        capabilities: ['tabs'],
        connectedAt: new Date(2_000).toISOString(),
        lastSeenAt: new Date(2_000).toISOString(),
      },
    ])

    expect(registry.remove('s2')).toBe(second)
    expect(registry.get()).toBe(first)
    expect(registry.remove('missing')).toBeUndefined()
    registry.clear()
    expect(registry.size).toBe(0)
    expect(registry.get()).toBeUndefined()
  })

  it('rejects sessions above its configured capacity', () => {
    const registry = new SessionRegistry(1)
    registry.add(session('s1', 1))
    expect(() => registry.add(session('s2', 2))).toThrow('at most 1 sessions')
  })
})

describe('WebSocket primitives', () => {
  it('normalizes raw payloads and strict Chrome extension origins', () => {
    expect(rawText('text' as never)).toBe('text')
    expect(rawText(Buffer.from('buffer'))).toBe('buffer')
    expect(parseExtensionOrigin(`chrome-extension://${EXTENSION_ID}`)).toBe(EXTENSION_ID)
    expect(parseExtensionOrigin()).toBeUndefined()
    expect(parseExtensionOrigin(`chrome-extension://${EXTENSION_ID}/page`)).toBeUndefined()
    expect(parseExtensionOrigin('https://example.test')).toBeUndefined()
  })

  it('compares fixed-length proofs without accepting different lengths', () => {
    const proof = hmacProof(TOKEN, 'transcript')
    expect(proofsEqual(proof, proof)).toBe(true)
    expect(proofsEqual(proof, `${proof.slice(0, -1)}0`)).toBe(false)
    expect(proofsEqual(proof, `${proof}00`)).toBe(false)
  })

  it('lists connected server clients and handles an absent server', () => {
    const clients = new Set([{ id: 1 }, { id: 2 }])
    expect(serverClients({ clients } as never)).toEqual([...clients])
    expect(serverClients(undefined)).toEqual([])
  })
})
