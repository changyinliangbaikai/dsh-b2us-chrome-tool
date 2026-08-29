import { WebSocket as NodeWebSocket } from 'ws'
import { afterEach, describe, expect, it } from 'vitest'
import type { ResolvedConfig } from '../../src/config/schema.js'
import { WebSocketBridge } from '../../src/bridge/websocket-bridge.js'
import type { JsonValue } from '../../src/domain/json.js'
import type { BrowserAction } from '../../src/protocol/actions.js'
import { BridgeClient } from '../../src/extension/background/bridge-client.js'
import type { CommandRouter } from '../../src/extension/background/command-router.js'
import { getFreeLoopbackPort } from '../helpers/network.js'
import { BROWSER_WORKER_TEST_CONFIG } from '../helpers/browser-worker-config.js'

const TOKEN = '0123456789abcdef0123456789abcdef'
const EXTENSION_ID = 'abcdefghijklmnopabcdefghijklmnop'
const originalWebSocket = globalThis.WebSocket
const originalChrome = globalThis.chrome

afterEach(() => {
  globalThis.WebSocket = originalWebSocket
  globalThis.chrome = originalChrome
})

function config(port: number): ResolvedConfig {
  return {
    host: '127.0.0.1',
    port,
    authToken: TOKEN,
    allowedExtensionIds: [EXTENSION_ID],
    requestTimeoutMs: 1_000,
    heartbeatMs: 1_000,
    maxPendingRequests: 8,
    maxSessions: 1,
    maxMessageBytes: 1024 * 1024,
    artifactDir: '.test-artifacts',
    artifactMaxBytes: 16 * 1024 * 1024,
    artifactTtlHours: 1,
    chromeExecutablePath: '',
    extensionInstallDir: '.test-extension',
    openChromeOnInstall: false,
    enabled: true,
    ...BROWSER_WORKER_TEST_CONFIG,
  }
}

function installExtensionGlobals(): void {
  class OriginWebSocket extends NodeWebSocket {
    constructor(url: string | URL) {
      super(url, { origin: `chrome-extension://${EXTENSION_ID}` })
    }
  }
  globalThis.WebSocket = OriginWebSocket as unknown as typeof WebSocket
  globalThis.chrome = {
    runtime: {
      id: EXTENSION_ID,
      getManifest: () => ({ version: '0.1.0-test' }),
    },
    action: {
      setBadgeText: async () => undefined,
      setBadgeBackgroundColor: async () => undefined,
    },
  } as unknown as typeof chrome
}

async function waitForReady(client: BridgeClient): Promise<void> {
  const deadline = Date.now() + 2_000
  while (client.getStatus().state !== 'ready' && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  expect(client.getStatus()).toMatchObject({ state: 'ready' })
}

describe('actual extension BridgeClient over a real WebSocket', () => {
  it('performs mutual HMAC authentication and executes a routed command', async () => {
    installExtensionGlobals()
    const port = await getFreeLoopbackPort()
    const bridge = new WebSocketBridge(config(port))
    await bridge.start()
    const calls: Array<{ action: BrowserAction; payload: Record<string, JsonValue> }> = []
    const router = {
      async execute(
        action: BrowserAction,
        payload: Record<string, JsonValue>,
      ): Promise<JsonValue> {
        calls.push({ action, payload })
        if (action === 'page.locator') return {
          scope: 'document',
          recommended: { type: 'css', value: '#save', matchCount: 1, verified: true },
        }
        return { tabs: [{ id: 7, title: 'Actual client path' }] }
      },
    } as unknown as CommandRouter
    const client = new BridgeClient(router)

    try {
      await client.reconfigure({
        host: '127.0.0.1',
        port,
        token: TOKEN,
        enabled: true,
      })
      await waitForReady(client)
      await expect(bridge.call('tabs.list', {})).resolves.toEqual({
        tabs: [{ id: 7, title: 'Actual client path' }],
      })
      await expect(bridge.call('page.locator', { tabId: 7, ref: 'opaque' }))
        .resolves.toMatchObject({ recommended: { value: '#save', verified: true } })
      expect(calls).toEqual([
        { action: 'tabs.list', payload: {} },
        { action: 'page.locator', payload: { tabId: 7, ref: 'opaque' } },
      ])
      expect(bridge.status().sessions[0]?.capabilities).toContain('page.locator')
    } finally {
      await client.reconfigure({
        host: '127.0.0.1',
        port,
        token: TOKEN,
        enabled: false,
      })
      await bridge.stop()
    }
  })
})
