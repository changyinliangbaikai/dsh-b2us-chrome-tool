import type { IncomingMessage, ServerResponse } from 'node:http'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import type { BridgeStatus } from '../bridge/transport.js'
import type { ChromeSetupStatus } from '../setup/types.js'
import type {
  ChromePairingConfiguration,
  ChromeSettingsSnapshot,
  ExtensionArchivePayload,
} from './types.js'
import {
  CHROME_EXTENSION_DOWNLOAD_ROUTE,
  CHROME_SETTINGS_STATUS_ROUTE,
} from './routes.js'

export { CHROME_EXTENSION_DOWNLOAD_ROUTE, CHROME_SETTINGS_STATUS_ROUTE } from './routes.js'

export interface ChromeSettingsRouteDependencies {
  readonly pairing: ChromePairingConfiguration
  getBridgeStatus(): BridgeStatus
  getSetupStatus(signal: AbortSignal): Promise<ChromeSetupStatus>
  getExtensionArchive(): Promise<ExtensionArchivePayload>
}

/** Create the two loopback-only, read-only routes owned by the settings page. */
export function createChromeSettingsRoutes(
  dependencies: ChromeSettingsRouteDependencies,
): readonly WebRoute[] {
  return [
    {
      kind: 'exact',
      path: CHROME_SETTINGS_STATUS_ROUTE,
      handler: (req, res) => serveStatus(req, res, dependencies),
    },
    {
      kind: 'exact',
      path: CHROME_EXTENSION_DOWNLOAD_ROUTE,
      handler: (req, res) => serveExtension(req, res, dependencies),
    },
  ]
}

async function serveStatus(
  req: IncomingMessage,
  res: ServerResponse,
  dependencies: ChromeSettingsRouteDependencies,
): Promise<void> {
  if (!admit(req, res)) return
  try {
    const setup = await dependencies.getSetupStatus(new AbortController().signal)
    const snapshot: ChromeSettingsSnapshot = {
      setup,
      bridge: dependencies.getBridgeStatus(),
      pairing: dependencies.pairing,
    }
    send(req, res, 200, Buffer.from(JSON.stringify(snapshot)), {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    })
  } catch (error) {
    send(req, res, 500, Buffer.from(JSON.stringify({ error: errorMessage(error) })), {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    })
  }
}

async function serveExtension(
  req: IncomingMessage,
  res: ServerResponse,
  dependencies: ChromeSettingsRouteDependencies,
): Promise<void> {
  if (!admit(req, res)) return
  try {
    const archive = await dependencies.getExtensionArchive()
    send(req, res, 200, archive.bytes, {
      'content-type': 'application/zip',
      'content-disposition': `attachment; filename="${archive.filename}"`,
      'cache-control': 'private, max-age=300',
    })
  } catch (error) {
    send(req, res, 500, Buffer.from(errorMessage(error)), {
      'content-type': 'text/plain; charset=utf-8',
      'cache-control': 'no-store',
    })
  }
}

function admit(req: IncomingMessage, res: ServerResponse): boolean {
  if (!isTrustedSettingsRequest(req)) {
    send(req, res, 403, Buffer.from('forbidden'), { 'content-type': 'text/plain; charset=utf-8' })
    return false
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    send(req, res, 405, Buffer.from('method not allowed'), {
      allow: 'GET, HEAD',
      'content-type': 'text/plain; charset=utf-8',
    })
    return false
  }
  return true
}

/** Accept only a same-origin browser request served from a loopback authority. */
export function isTrustedSettingsRequest(req: IncomingMessage): boolean {
  const authority = singleHeader(req.headers.host)
  if (authority === undefined) return false
  let host: URL
  try {
    host = new URL(`http://${authority}`)
  } catch {
    return false
  }
  if (host.host !== authority || !isLoopback(host.hostname)) return false
  if (singleHeader(req.headers['sec-fetch-site']) === 'cross-site') return false
  const origin = singleHeader(req.headers.origin)
  if (origin === undefined) return true
  try {
    const parsed = new URL(origin)
    return parsed.protocol === 'http:' && parsed.host === host.host && parsed.origin === origin
  } catch {
    return false
  }
}

function send(
  req: IncomingMessage,
  res: ServerResponse,
  status: number,
  body: Uint8Array,
  headers: Record<string, string>,
): void {
  res.writeHead(status, {
    ...headers,
    'content-length': String(body.byteLength),
    'x-content-type-options': 'nosniff',
  })
  res.end(req.method === 'HEAD' ? undefined : body)
}

function singleHeader(value: string | string[] | undefined): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function isLoopback(hostname: string): boolean {
  return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '[::1]'
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
