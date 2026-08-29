import { describe, expect, it } from 'vitest'
import { ProtocolError } from '../../../src/domain/errors.js'
import {
  PROTOCOL_VERSION,
  encodeServerMessage,
  isCommandMessage,
  parseClientMessage,
} from '../../../src/protocol/messages.js'

const extensionId = 'abcdefghijklmnopabcdefghijklmnop'
const clientNonce = '11'.repeat(32)

function hello(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    kind: 'hello',
    protocolVersion: PROTOCOL_VERSION,
    clientNonce,
    client: {
      extensionId,
      extensionVersion: '0.1.0',
      userAgent: 'Chrome/Test',
      capabilities: ['tabs', 'dom'],
    },
    ...overrides,
  })
}

describe('client protocol parsing', () => {
  it('parses and normalizes a valid hello message', () => {
    expect(parseClientMessage(hello())).toEqual({
      kind: 'hello',
      protocolVersion: PROTOCOL_VERSION,
      clientNonce,
      client: {
        extensionId,
        extensionVersion: '0.1.0',
        userAgent: 'Chrome/Test',
        capabilities: ['tabs', 'dom'],
      },
    })
  })

  it.each([
    ['invalid JSON', '{'],
    ['non-object JSON', '[]'],
    ['missing kind', '{}'],
    ['unknown kind', '{"kind":"execute-javascript"}'],
    ['wrong protocol version', hello({ protocolVersion: PROTOCOL_VERSION + 1 })],
    ['invalid client descriptor', hello({ client: { extensionId } })],
  ])('rejects %s', (_label, frame) => {
    expect(() => parseClientMessage(frame)).toThrow(ProtocolError)
  })

  it('parses successful, failed, and heartbeat messages', () => {
    expect(parseClientMessage(JSON.stringify({
      kind: 'authenticate', clientNonce, proof: '22'.repeat(32),
    }))).toEqual({ kind: 'authenticate', clientNonce, proof: '22'.repeat(32) })

    expect(parseClientMessage(JSON.stringify({
      kind: 'result', requestId: 'r1', ok: true, result: { rows: [1, 2] },
    }))).toEqual({ kind: 'result', requestId: 'r1', ok: true, result: { rows: [1, 2] } })

    expect(parseClientMessage(JSON.stringify({
      kind: 'result',
      requestId: 'r2',
      ok: false,
      error: { code: 'STALE_ELEMENT', message: 'Element is stale.', details: { ref: 'e7' } },
    }))).toEqual({
      kind: 'result',
      requestId: 'r2',
      ok: false,
      error: { code: 'STALE_ELEMENT', message: 'Element is stale.', details: { ref: 'e7' } },
    })

    expect(parseClientMessage('{"kind":"ping","timestamp":123}'))
      .toEqual({ kind: 'ping', timestamp: 123 })
    expect(parseClientMessage('{"kind":"pong","timestamp":456}'))
      .toEqual({ kind: 'pong', timestamp: 456 })
    expect(parseClientMessage('{"kind":"result","requestId":"r3","ok":true}'))
      .toEqual({ kind: 'result', requestId: 'r3', ok: true })
    expect(parseClientMessage(JSON.stringify({
      kind: 'result', requestId: 'r4', ok: false, error: { code: 'FAILED', message: 'failed' },
    }))).toEqual({
      kind: 'result', requestId: 'r4', ok: false, error: { code: 'FAILED', message: 'failed' },
    })
  })

  it('rejects non-lossless result values and malformed error envelopes', () => {
    expect(() => parseClientMessage(
      '{"kind":"result","requestId":"r1","ok":true,"result":1e400}',
    )).toThrow('Result is not lossless JSON')

    expect(() => parseClientMessage(JSON.stringify({
      kind: 'result', requestId: 'r2', ok: false,
    }))).toThrow('Missing result error')
    expect(() => parseClientMessage(JSON.stringify({
      kind: 'authenticate', clientNonce: 'short', proof: 'also-short',
    }))).toThrow('Invalid authenticate message')
  })

  it.each([
    ['bad heartbeat', { kind: 'ping', timestamp: 'now' }, 'Heartbeat timestamp'],
    ['bad result request id', { kind: 'result', requestId: 7, ok: true }, 'Invalid result envelope'],
    ['bad result ok flag', { kind: 'result', requestId: 'r1', ok: 'yes' }, 'Invalid result envelope'],
    ['bad error code', { kind: 'result', requestId: 'r1', ok: false, error: { code: 7, message: 'x' } }, 'Invalid result error'],
    ['bad error message', { kind: 'result', requestId: 'r1', ok: false, error: { code: 'X', message: 7 } }, 'Invalid result error'],
  ])('rejects %s', (_label, value, message) => {
    expect(() => parseClientMessage(JSON.stringify(value))).toThrow(message)
  })

  it('rejects non-finite error details after JSON parsing', () => {
    expect(() => parseClientMessage(
      '{"kind":"result","requestId":"r1","ok":false,"error":{"code":"X","message":"x","details":1e400}}',
    )).toThrow('Error details are not lossless JSON')
  })

  it.each([
    { protocolVersion: PROTOCOL_VERSION, clientNonce: 'short', client: {} },
    { protocolVersion: PROTOCOL_VERSION, clientNonce, client: [] },
  ])('rejects an invalid hello envelope: %j', overrides => {
    expect(() => parseClientMessage(hello(overrides))).toThrow('Invalid hello message')
  })

  it.each([
    { extensionId: 1, extensionVersion: '1', userAgent: 'ua', capabilities: [] },
    { extensionId, extensionVersion: 1, userAgent: 'ua', capabilities: [] },
    { extensionId, extensionVersion: '1', userAgent: 1, capabilities: [] },
    { extensionId, extensionVersion: '1', userAgent: 'ua', capabilities: 'tabs' },
    { extensionId, extensionVersion: '1', userAgent: 'ua', capabilities: ['tabs', 1] },
  ])('rejects invalid client descriptor field: %j', client => {
    expect(() => parseClientMessage(hello({ client }))).toThrow('Invalid client descriptor')
  })
})

describe('server protocol encoding', () => {
  it('encodes a command without changing its public wire fields', () => {
    const command = {
      kind: 'command' as const,
      requestId: 'r1',
      action: 'page.click' as const,
      payload: { tabId: 12, ref: 'e2' },
    }
    const encoded = encodeServerMessage(command)
    expect(JSON.parse(encoded)).toEqual(command)
    expect(isCommandMessage(JSON.parse(encoded))).toBe(true)
  })

  it.each([
    null,
    [],
    { kind: 'not-command' },
    { kind: 'command', requestId: 'r1', action: 'page.eval', payload: {} },
    { kind: 'command', requestId: 'r1', action: 'page.click', payload: [] },
    { kind: 'command', requestId: 7, action: 'page.click', payload: {} },
    { kind: 'command', requestId: 'r1', action: 'page.click', payload: { bad: Number.NaN } },
  ])('does not identify malformed commands as executable: %j', value => {
    expect(isCommandMessage(value)).toBe(false)
  })
})
