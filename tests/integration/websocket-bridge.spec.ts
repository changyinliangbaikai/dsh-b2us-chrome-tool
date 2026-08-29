import { afterEach, describe, expect, it } from 'vitest'
import type { ResolvedConfig } from '../../src/config/schema.js'
import { BridgeError } from '../../src/domain/errors.js'
import { WebSocketBridge } from '../../src/bridge/websocket-bridge.js'
import {
  ExtensionSimulator,
  SimulatedCommandError,
} from '../helpers/extension-simulator.js'
import { getFreeLoopbackPort } from '../helpers/network.js'
import { BROWSER_WORKER_TEST_CONFIG } from '../helpers/browser-worker-config.js'

const TOKEN = '0123456789abcdef0123456789abcdef'
const EXTENSION_ID = 'abcdefghijklmnopabcdefghijklmnop'

function config(port: number, overrides: Partial<ResolvedConfig> = {}): ResolvedConfig {
  return {
    host: '127.0.0.1',
    port,
    authToken: TOKEN,
    allowedExtensionIds: [EXTENSION_ID],
    requestTimeoutMs: 1_000,
    heartbeatMs: 1_000,
    maxPendingRequests: 64,
    maxSessions: 4,
    maxMessageBytes: 1024 * 1024,
    artifactDir: '.test-artifacts',
    artifactMaxBytes: 16 * 1024 * 1024,
    artifactTtlHours: 1,
    chromeExecutablePath: '',
    extensionInstallDir: '.test-extension',
    openChromeOnInstall: false,
    enabled: true,
    ...BROWSER_WORKER_TEST_CONFIG,
    ...overrides,
  }
}

interface TestPeer {
  bridge: WebSocketBridge
  simulator: ExtensionSimulator
}

const peers: TestPeer[] = []

afterEach(async () => {
  await Promise.allSettled(peers.splice(0).map(async ({ bridge, simulator }) => {
    await simulator.close().catch(() => undefined)
    await bridge.stop().catch(() => undefined)
  }))
})

async function connectedPeer(overrides: Partial<ResolvedConfig> = {}): Promise<TestPeer> {
  const port = await getFreeLoopbackPort()
  const bridge = new WebSocketBridge(config(port, overrides))
  await bridge.start()
  const simulator = new ExtensionSimulator({
    url: `ws://127.0.0.1:${port}`,
    token: TOKEN,
    extensionId: EXTENSION_ID,
  })
  peers.push({ bridge, simulator })
  await simulator.connect()
  return { bridge, simulator }
}

describe('WebSocketBridge with a real WebSocket extension peer', () => {
  it('authenticates, sends a browser command, and returns lossless JSON', async () => {
    const { bridge, simulator } = await connectedPeer()
    simulator.setCommandHandler(command => {
      expect(command.action).toBe('tabs.open')
      expect(command.payload).toEqual({ url: 'https://example.test/' })
      return { tabId: 42, url: command.payload.url ?? null }
    })

    await expect(bridge.call('tabs.open', { url: 'https://example.test/' }))
      .resolves.toEqual({ tabId: 42, url: 'https://example.test/' })

    expect(bridge.status()).toMatchObject({
      state: 'listening',
      pendingRequests: 0,
      sessions: [{ extensionId: EXTENSION_ID, extensionVersion: '0.1.0-test' }],
    })
  })

  it('maps a structured extension error to BridgeError', async () => {
    const { bridge, simulator } = await connectedPeer()
    simulator.setCommandHandler(() => {
      throw new SimulatedCommandError('The page changed.', {
        code: 'STALE_ELEMENT',
        details: { ref: 'e7', pageVersion: 4 },
      })
    })

    const call = bridge.call('page.click', { tabId: 12, ref: 'e7' })
    await expect(call).rejects.toMatchObject({
      name: 'BridgeError',
      code: 'STALE_ELEMENT',
      message: 'The page changed.',
      details: { ref: 'e7', pageVersion: 4 },
    })
  })

  it('correlates concurrent responses even when they complete out of order', async () => {
    const { bridge, simulator } = await connectedPeer()
    simulator.setCommandHandler(async command => {
      const ordinal = Number(command.payload.ordinal)
      await new Promise(resolve => setTimeout(resolve, (12 - ordinal) * 3))
      return { ordinal, requestId: command.requestId }
    })

    const calls = Array.from({ length: 12 }, (_, ordinal) => (
      bridge.call('page.extract', { ordinal })
    ))
    const results = await Promise.all(calls)

    expect(results.map(result => (result as { ordinal: number }).ordinal))
      .toEqual(Array.from({ length: 12 }, (_, index) => index))
    expect(new Set(
      results.map(result => (result as { requestId: string }).requestId),
    ).size).toBe(12)
  })

  it('sends cancel and rejects promptly when the DSH call is aborted', async () => {
    const { bridge, simulator } = await connectedPeer()
    const controller = new AbortController()
    const call = bridge.call(
      'page.wait',
      { tabId: 3, timeoutMs: 30_000 },
      { signal: controller.signal },
    )
    const command = await simulator.waitForCommand()

    controller.abort()
    await expect(call).rejects.toMatchObject({ name: 'AbortError' })
    await expect(simulator.waitForCancel(command.requestId)).resolves.toMatchObject({
      kind: 'cancel', requestId: command.requestId,
    })
    expect(bridge.status().pendingRequests).toBe(0)
  })

  it('does not dispatch a pre-aborted or backpressured side-effect command', async () => {
    const { bridge, simulator } = await connectedPeer({ maxPendingRequests: 1 })
    const firstController = new AbortController()
    const first = bridge.call('page.wait', { tabId: 3 }, { signal: firstController.signal })
    await simulator.waitForCommand()

    await expect(bridge.call('tabs.navigate', {
      tabId: 3,
      url: 'https://should-not-run.example/',
    })).rejects.toThrow('Too many pending browser requests')

    const preAborted = new AbortController()
    preAborted.abort()
    await expect(bridge.call(
      'page.click',
      { tabId: 3, ref: 'r_never' },
      { signal: preAborted.signal },
    )).rejects.toMatchObject({ name: 'AbortError' })
    await new Promise<void>(resolve => setImmediate(resolve))
    expect(simulator.commands).toHaveLength(1)

    firstController.abort()
    await expect(first).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('sends cancel when the local request timeout expires', async () => {
    const { bridge, simulator } = await connectedPeer()
    const call = bridge.call('page.wait', { tabId: 3 }, { timeoutMs: 25 })
    const command = await simulator.waitForCommand()

    await expect(call).rejects.toThrow('timed out after 25ms')
    await expect(simulator.waitForCancel(command.requestId)).resolves.toMatchObject({
      kind: 'cancel', requestId: command.requestId,
    })
  })

  it('rejects pending work when the extension disconnects', async () => {
    const { bridge, simulator } = await connectedPeer()
    const call = bridge.call('page.wait', { tabId: 3 })
    const outcome = call.catch(error => error as unknown)
    await simulator.waitForCommand()
    await simulator.close()

    await expect(outcome).resolves.toMatchObject({
      name: 'BridgeError',
      code: 'SESSION_DISCONNECTED',
    })
    expect(bridge.status()).toMatchObject({ sessions: [], pendingRequests: 0 })
  })

  it('rejects webpage origins before accepting a hello frame', async () => {
    const port = await getFreeLoopbackPort()
    const bridge = new WebSocketBridge(config(port))
    await bridge.start()
    const simulator = new ExtensionSimulator({
      url: `ws://127.0.0.1:${port}`,
      token: TOKEN,
      extensionId: EXTENSION_ID,
      origin: 'https://malicious.example',
      autoHello: false,
    })
    peers.push({ bridge, simulator })

    const closed = await simulator.waitForClose()
    expect(closed.code).toBe(1008)
    expect(closed.reason).toContain('origin')
    expect(bridge.status().sessions).toEqual([])
  })

  it('rejects an incorrect shared token', async () => {
    const port = await getFreeLoopbackPort()
    const bridge = new WebSocketBridge(config(port))
    await bridge.start()
    const simulator = new ExtensionSimulator({
      url: `ws://127.0.0.1:${port}`,
      token: 'wrong-token-wrong-token',
      extensionId: EXTENSION_ID,
    })
    peers.push({ bridge, simulator })

    await expect(simulator.connect()).rejects.toThrow('Server authentication failed')
    expect(bridge.status().sessions).toEqual([])
  })

  it('rejects a forged client proof after the server proof is verified', async () => {
    const port = await getFreeLoopbackPort()
    const bridge = new WebSocketBridge(config(port))
    await bridge.start()
    const simulator = new ExtensionSimulator({
      url: `ws://127.0.0.1:${port}`,
      token: TOKEN,
      authenticateToken: 'forged-client-token',
      extensionId: EXTENSION_ID,
    })
    peers.push({ bridge, simulator })

    await expect(simulator.connect()).rejects.toThrow('Authentication failed')
    expect(bridge.status().sessions).toEqual([])
  })

  it('refuses calls when disabled or when no authenticated extension exists', async () => {
    const disabled = new WebSocketBridge(config(17321, {
      enabled: false,
      disabledReason: 'No token configured.',
    }))
    await expect(disabled.call('tabs.list', {})).rejects.toMatchObject({
      code: 'BRIDGE_UNAVAILABLE', message: 'No token configured.',
    })

    const port = await getFreeLoopbackPort()
    const bridge = new WebSocketBridge(config(port))
    await bridge.start()
    await expect(bridge.call('tabs.list', {})).rejects.toBeInstanceOf(BridgeError)
    await expect(bridge.call('tabs.list', {})).rejects.toMatchObject({ code: 'NO_SESSION' })
    await bridge.stop()
  })
})
