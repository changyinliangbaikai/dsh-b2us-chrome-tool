import { describe, expect, it } from 'vitest'
import {
  isSensitiveNetworkUrl,
  redactBody,
  redactHeaders,
  redactUrl,
} from '../../../src/extension/background/redaction.js'
import {
  createCaptureSession,
  storeRequest,
  storeResponseBody,
  type RequestRecord,
} from '../../../src/extension/background/network-session.js'

describe('network redaction', () => {
  it('redacts credentials, sensitive query/fragment fields, and headers', () => {
    const redacted = redactUrl(
      'https://alice:secret@example.test/data?token=abc&view=full#session=xyz&tab=1',
    )
    expect(redacted).not.toContain('alice')
    expect(redacted).not.toContain('secret')
    expect(redacted).not.toContain('abc')
    expect(redacted).not.toContain('xyz')
    expect(redacted).toContain('view=full')
    expect(redactHeaders({ Authorization: 'Bearer abc', Accept: 'application/json' }))
      .toEqual({ Authorization: '[REDACTED]', Accept: 'application/json' })
  })

  it('recursively redacts JSON secrets and bearer tokens', () => {
    const redacted = redactBody(JSON.stringify({
      user: 'alice',
      credentials: { password: 'secret', apiKey: 'key' },
      note: 'Bearer signed.payload.value',
    }))
    expect(JSON.parse(redacted)).toEqual({
      user: 'alice',
      credentials: '[REDACTED]',
      note: 'Bearer [REDACTED]',
    })
  })

  it('classifies login, OAuth, token, SSO, password, and secret-query URLs', () => {
    const sensitive = [
      'https://example.test/login',
      'https://example.test/oauth/callback',
      'https://example.test/api/token',
      'https://sso.example.test/start',
      'https://example.test/password/reset',
      'https://example.test/data?session=secret',
    ]
    expect(sensitive.every(url => isSensitiveNetworkUrl(url))).toBe(true)
    expect(isSensitiveNetworkUrl('https://example.test/api/products?page=2')).toBe(false)
  })
})

describe('network body memory budget', () => {
  it('evicts older bodies and keeps the total at or below 8 MiB', () => {
    const capture = createCaptureSession(1, true, 2 * 1024 * 1024)
    const records: RequestRecord[] = []
    for (let index = 0; index < 5; index += 1) {
      const record: RequestRecord = {
        requestId: `n_${index}`,
        cdpRequestId: String(index),
        sessionId: 'root',
        url: `https://example.test/data/${index}`,
        method: 'GET',
        type: 'Fetch',
        startedAt: index,
        finished: true,
        failed: false,
        sensitiveUrl: false,
      }
      records.push(record)
      storeRequest(capture, record)
      storeResponseBody(capture, record, {
        body: 'x'.repeat(2 * 1024 * 1024),
        base64Encoded: false,
        mimeType: 'application/json',
        truncated: false,
      })
    }

    expect(capture.bodyBytes).toBeLessThanOrEqual(8 * 1024 * 1024)
    expect(records[0]?.body).toBeUndefined()
    expect(records.at(-1)?.body).toBeDefined()
  })
})
