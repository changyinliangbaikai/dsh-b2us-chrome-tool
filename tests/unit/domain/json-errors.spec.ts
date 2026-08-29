import { describe, expect, it } from 'vitest'
import { BridgeError, ProtocolError, errorMessage } from '../../../src/domain/errors.js'
import { isJsonValue, isRecord } from '../../../src/domain/json.js'

describe('lossless JSON guards', () => {
  it.each([
    null,
    'text',
    true,
    false,
    0,
    1.25,
    [],
    [1, 'two', { three: true }],
    {},
    { nested: { values: [null, false] } },
  ])('accepts %j', value => {
    expect(isJsonValue(value)).toBe(true)
  })

  it.each([
    Number.NaN,
    Number.POSITIVE_INFINITY,
    undefined,
    1n,
    () => undefined,
    [Number.NaN],
    { bad: undefined },
  ])('rejects a non-lossless value', value => {
    expect(isJsonValue(value)).toBe(false)
  })

  it('distinguishes plain object-shaped records from null and arrays', () => {
    expect(isRecord({ key: 'value' })).toBe(true)
    expect(isRecord(null)).toBe(false)
    expect(isRecord([])).toBe(false)
    expect(isRecord('record')).toBe(false)
  })
})

describe('bridge errors', () => {
  it('retains stable names, codes, details, and protocol causes', () => {
    const bridge = new BridgeError('failed', 'FAILED', { requestId: 'r1' })
    expect(bridge).toMatchObject({
      name: 'BridgeError',
      message: 'failed',
      code: 'FAILED',
      details: { requestId: 'r1' },
    })

    const cause = new SyntaxError('bad frame')
    const protocol = new ProtocolError('invalid', cause)
    expect(protocol).toMatchObject({
      name: 'ProtocolError',
      code: 'PROTOCOL_ERROR',
      details: cause,
    })
  })

  it('normalizes Error and non-Error failures', () => {
    expect(errorMessage(new Error('boom'))).toBe('boom')
    expect(errorMessage('plain failure')).toBe('plain failure')
    expect(errorMessage(null)).toBe('null')
  })
})
