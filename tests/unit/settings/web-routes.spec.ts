import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from 'node:http'
import { describe, expect, it, vi } from 'vitest'
import type { ChromeSettingsRouteDependencies } from '../../../src/settings/web-routes.js'
import {
  createChromeSettingsRoutes,
  isTrustedSettingsRequest,
} from '../../../src/settings/web-routes.js'

interface CapturedResponse {
  status?: number
  headers?: Record<string, string>
  body?: Uint8Array
}

function request(method = 'GET', headers: IncomingHttpHeaders = {
  host: '127.0.0.1:4173',
  origin: 'http://127.0.0.1:4173',
  'sec-fetch-site': 'same-origin',
}): IncomingMessage {
  return { method, headers } as IncomingMessage
}

function response(captured: CapturedResponse): ServerResponse {
  return {
    writeHead(status: number, headers: Record<string, string>) {
      captured.status = status
      captured.headers = headers
      return this
    },
    end(body?: Uint8Array) {
      if (body !== undefined) captured.body = body
      return this
    },
  } as unknown as ServerResponse
}

function dependencies(): ChromeSettingsRouteDependencies {
  return {
    pairing: { enabled: true, host: '127.0.0.1', port: 17321, token: '0123456789abcdef' },
    getBridgeStatus: () => ({
      state: 'listening', address: 'ws://127.0.0.1:17321', pendingRequests: 0, sessions: [],
    }),
    getSetupStatus: vi.fn().mockResolvedValue({
      state: 'install-required', message: 'install', canPrepare: true,
      chromeConfirmationRequired: true, installPath: '/extension', extensionVersion: '1.0.0',
      chrome: { platform: 'darwin', channel: 'stable', executablePath: '/Chrome', source: 'known-path' },
    }),
    getExtensionArchive: vi.fn().mockResolvedValue({
      bytes: new Uint8Array([1, 2, 3]), filename: 'extension.zip',
    }),
  }
}

describe('Chrome settings web routes', () => {
  it('serves status JSON and the downloadable archive with bounded headers', async () => {
    const deps = dependencies()
    const [statusRoute, downloadRoute] = createChromeSettingsRoutes(deps)
    const status = {} as CapturedResponse
    await statusRoute?.handler(request(), response(status))
    expect(status.status).toBe(200)
    expect(status.headers).toMatchObject({
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    })
    expect(JSON.parse(new TextDecoder().decode(status.body))).toMatchObject({
      setup: { state: 'install-required' },
      bridge: { state: 'listening' },
      pairing: { port: 17321 },
    })

    const download = {} as CapturedResponse
    await downloadRoute?.handler(request(), response(download))
    expect(download.status).toBe(200)
    expect(download.headers).toMatchObject({
      'content-type': 'application/zip',
      'content-disposition': 'attachment; filename="extension.zip"',
      'content-length': '3',
    })
    expect(download.body).toEqual(new Uint8Array([1, 2, 3]))
  })

  it('supports HEAD and refuses mutations or non-loopback browser requests', async () => {
    const [statusRoute, downloadRoute] = createChromeSettingsRoutes(dependencies())
    const head = {} as CapturedResponse
    await statusRoute?.handler(request('HEAD'), response(head))
    expect(head).toMatchObject({ status: 200 })
    expect(head.body).toBeUndefined()

    const mutation = {} as CapturedResponse
    await statusRoute?.handler(request('POST'), response(mutation))
    expect(mutation).toMatchObject({ status: 405, headers: { allow: 'GET, HEAD' } })

    const forbidden = {} as CapturedResponse
    await statusRoute?.handler(request('GET', { host: 'example.com' }), response(forbidden))
    expect(forbidden.status).toBe(403)

    const forbiddenDownload = {} as CapturedResponse
    await downloadRoute?.handler(
      request('GET', { host: '127.0.0.1:4173', 'sec-fetch-site': 'cross-site' }),
      response(forbiddenDownload),
    )
    expect(forbiddenDownload.status).toBe(403)
  })

  it('returns contained diagnostics when status or archive generation fails', async () => {
    const statusDeps = dependencies()
    statusDeps.getSetupStatus = vi.fn().mockRejectedValue(new Error('detection failed'))
    const [statusRoute] = createChromeSettingsRoutes(statusDeps)
    const status = {} as CapturedResponse
    await statusRoute?.handler(request(), response(status))
    expect(status.status).toBe(500)
    expect(new TextDecoder().decode(status.body)).toContain('detection failed')

    const archiveDeps = dependencies()
    archiveDeps.getExtensionArchive = vi.fn().mockRejectedValue('archive failed')
    const [, downloadRoute] = createChromeSettingsRoutes(archiveDeps)
    const download = {} as CapturedResponse
    await downloadRoute?.handler(request(), response(download))
    expect(download.status).toBe(500)
    expect(new TextDecoder().decode(download.body)).toBe('archive failed')
  })
})

describe('settings route browser-trust check', () => {
  it.each([
    [{}, false],
    [{ host: ['127.0.0.1:4173'] }, false],
    [{ host: 'bad host' }, false],
    [{ host: '127.0.0.1:4173/path' }, false],
    [{ host: '10.0.0.5:4173' }, false],
    [{ host: '127.0.0.1:4173', 'sec-fetch-site': 'cross-site' }, false],
    [{ host: '127.0.0.1:4173' }, true],
    [{ host: 'localhost:4173', origin: 'http://localhost:4173' }, true],
    [{ host: '[::1]:4173', origin: 'http://[::1]:4173' }, true],
    [{ host: '127.0.0.1:4173', origin: 'not an origin' }, false],
    [{ host: '127.0.0.1:4173', origin: 'https://127.0.0.1:4173' }, false],
    [{ host: '127.0.0.1:4173', origin: 'http://localhost:4173' }, false],
    [{ host: '127.0.0.1:4173', origin: 'http://127.0.0.1:4173/' }, false],
  ] as const)('checks headers %j', (headers, expected) => {
    expect(isTrustedSettingsRequest(request('GET', headers as IncomingHttpHeaders))).toBe(expected)
  })
})
