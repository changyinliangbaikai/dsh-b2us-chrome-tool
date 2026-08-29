import { EventEmitter } from 'node:events'
import { createHmac } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WebSocket, type ServerOptions, type WebSocketServer } from 'ws'
import {
  WebSocketBridge,
  type WebSocketServerFactory,
} from '../../../src/bridge/websocket-bridge.js'
import type { ResolvedConfig } from '../../../src/config/schema.js'
import { handshakeTranscript } from '../../../src/protocol/auth.js'
import {
  PROTOCOL_VERSION,
  type ChallengeMessage,
  type CommandMessage,
  type ReadyMessage,
  type ServerMessage,
} from '../../../src/protocol/messages.js'
import { BROWSER_WORKER_TEST_CONFIG } from '../../helpers/browser-worker-config.js'

const TOKEN = '0123456789abcdef0123456789abcdef'
const EXTENSION_ID = 'abcdefghijklmnopabcdefghijklmnop'
const OTHER_EXTENSION_ID = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'

function config(overrides: Partial<ResolvedConfig> = {}): ResolvedConfig {
  return {
    host: '127.0.0.1',
    port: 17321,
    authToken: TOKEN,
    allowedExtensionIds: [EXTENSION_ID],
    requestTimeoutMs: 1_000,
    heartbeatMs: 1_000,
    maxPendingRequests: 8,
    maxSessions: 2,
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

class FakeSocket extends EventEmitter {
  state: number = WebSocket.OPEN
  stateReads: number[] = []
  sent: string[] = []
  closes: Array<{ code: number; reason: string }> = []
  terminated = 0
  sendFailure: unknown = undefined

  get readyState(): number {
    return this.stateReads.shift() ?? this.state
  }

  send(frame: string): void {
    if (this.sendFailure !== undefined) {
      const failure = this.sendFailure
      this.sendFailure = undefined
      throw failure
    }
    this.sent.push(String(frame))
  }

  close(code = 1000, reason = ''): void {
    this.closes.push({ code, reason })
    this.state = WebSocket.CLOSED
    this.emit('close', code, Buffer.from(reason))
  }

  terminate(): void {
    this.terminated += 1
    this.state = WebSocket.CLOSED
    this.emit('close', 1006, Buffer.alloc(0))
  }

  receive(value: unknown): void {
    const frame = typeof value === 'string' ? value : JSON.stringify(value)
    this.emit('message', Buffer.from(frame))
  }

  messages(): ServerMessage[] {
    return this.sent.map(frame => JSON.parse(frame) as ServerMessage)
  }
}

class FakeServer extends EventEmitter {
  readonly clients = new Set<WebSocket>()
  closed = false

  accept(socket: FakeSocket, origin = `chrome-extension://${EXTENSION_ID}`): void {
    this.clients.add(socket as unknown as WebSocket)
    this.emit('connection', socket, { headers: { origin } })
  }

  close(callback: () => void): void {
    this.closed = true
    callback()
  }
}

function listeningFactory(server: FakeServer): WebSocketServerFactory {
  return (_options: ServerOptions) => {
    void Promise.resolve().then(() => server.emit('listening'))
    return server as unknown as WebSocketServer
  }
}

function failingFactory(server: FakeServer, error: unknown): WebSocketServerFactory {
  return () => {
    void Promise.resolve().then(() => server.emit('error', error))
    return server as unknown as WebSocketServer
  }
}

function proof(token: string, transcript: string): string {
  return createHmac('sha256', token).update(transcript, 'utf8').digest('hex')
}

function sendHello(socket: FakeSocket, extensionId = EXTENSION_ID): string {
  const clientNonce = '11'.repeat(32)
  socket.receive({
    kind: 'hello',
    protocolVersion: PROTOCOL_VERSION,
    clientNonce,
    client: {
      extensionId,
      extensionVersion: '0.1.0-fake',
      userAgent: 'Fake Chrome',
      capabilities: ['tabs', 'dom'],
    },
  })
  return clientNonce
}

function authenticate(socket: FakeSocket, extensionId = EXTENSION_ID): ReadyMessage {
  const clientNonce = sendHello(socket, extensionId)
  const challenge = socket.messages().find(
    (message): message is ChallengeMessage => message.kind === 'challenge',
  )
  if (!challenge) throw new Error('Missing server challenge.')
  socket.receive({
    kind: 'authenticate',
    clientNonce,
    proof: proof(TOKEN, handshakeTranscript(
      'client',
      PROTOCOL_VERSION,
      extensionId,
      clientNonce,
      challenge.serverNonce,
    )),
  })
  const ready = socket.messages().find(
    (message): message is ReadyMessage => message.kind === 'ready',
  )
  if (!ready) throw new Error('Missing server ready message.')
  return ready
}

function lastCommand(socket: FakeSocket): CommandMessage {
  const commands = socket.messages().filter(
    (message): message is CommandMessage => message.kind === 'command',
  )
  const command = commands.at(-1)
  if (!command) throw new Error('Missing command.')
  return command
}

afterEach(() => {
  vi.useRealTimers()
})

describe('WebSocketBridge deterministic lifecycle', () => {
  it('keeps a disabled bridge disabled without constructing a server', async () => {
    const factory = vi.fn(() => {
      throw new Error('must not construct')
    })
    const bridge = new WebSocketBridge(config({
      enabled: false,
      disabledReason: 'No token configured.',
    }), factory)
    await bridge.start()
    expect(factory).not.toHaveBeenCalled()
    expect(bridge.status()).toMatchObject({ state: 'disabled', error: 'No token configured.' })
    await bridge.stop()
    expect(bridge.status().state).toBe('disabled')
  })

  it('starts once, ignores a duplicate start, and closes the owned server', async () => {
    const server = new FakeServer()
    const factory = vi.fn(listeningFactory(server))
    const bridge = new WebSocketBridge(config(), factory)
    await bridge.start()
    await bridge.start()
    expect(factory).toHaveBeenCalledOnce()
    await bridge.stop()
    expect(server.closed).toBe(true)
    expect(bridge.status()).toMatchObject({ state: 'stopped', sessions: [] })
    await expect(bridge.call('tabs.list', {})).rejects.toMatchObject({
      code: 'BRIDGE_UNAVAILABLE',
      message: 'Browser bridge is not listening.',
    })
  })

  it('reports startup and post-listen server failures', async () => {
    const startupServer = new FakeServer()
    const startup = new WebSocketBridge(config(), failingFactory(startupServer, new Error('bind failed')))
    await expect(startup.start()).rejects.toThrow('bind failed')
    expect(startup.status()).toMatchObject({ state: 'failed', error: 'bind failed' })
    await startup.stop()

    const runtimeServer = new FakeServer()
    const runtime = new WebSocketBridge(config(), listeningFactory(runtimeServer))
    await runtime.start()
    runtimeServer.emit('error', 'runtime failure')
    expect(runtime.status()).toMatchObject({ state: 'failed', error: 'runtime failure' })
    await runtime.stop()
  })
})

describe('WebSocketBridge deterministic protocol state machine', () => {
  it('closes unauthenticated peers on timeout and tolerates their socket error event', async () => {
    vi.useFakeTimers()
    const server = new FakeServer()
    const bridge = new WebSocketBridge(config(), listeningFactory(server))
    await bridge.start()
    const socket = new FakeSocket()
    server.accept(socket)
    socket.emit('error', new Error('transport noise'))
    await vi.advanceTimersByTimeAsync(5_000)
    expect(socket.closes).toContainEqual({ code: 1008, reason: 'Authentication timeout' })
    await bridge.stop()
  })

  it('enforces hello/authenticate ordering and matching extension identity', async () => {
    const server = new FakeServer()
    const bridge = new WebSocketBridge(config(), listeningFactory(server))
    await bridge.start()

    const firstNotHello = new FakeSocket()
    server.accept(firstNotHello)
    firstNotHello.receive({ kind: 'ping', timestamp: 1 })
    expect(firstNotHello.closes.at(-1)?.reason).toContain('First message must be hello')

    const secondNotAuthenticate = new FakeSocket()
    server.accept(secondNotAuthenticate)
    sendHello(secondNotAuthenticate)
    secondNotAuthenticate.receive({ kind: 'ping', timestamp: 2 })
    expect(secondNotAuthenticate.closes.at(-1)?.reason)
      .toContain('Authenticate message must follow')

    const mismatch = new FakeSocket()
    server.accept(mismatch)
    sendHello(mismatch, OTHER_EXTENSION_ID)
    expect(mismatch.closes.at(-1)?.reason).toContain('Extension ID mismatch')
    await bridge.stop()
  })

  it('accepts an empty allowlist, handles ping/pong, and rejects post-auth hello', async () => {
    const server = new FakeServer()
    const bridge = new WebSocketBridge(
      config({ allowedExtensionIds: [] }),
      listeningFactory(server),
    )
    await bridge.start()
    const socket = new FakeSocket()
    server.accept(socket, `chrome-extension://${OTHER_EXTENSION_ID}`)
    authenticate(socket, OTHER_EXTENSION_ID)

    const beforePing = socket.sent.length
    socket.receive({ kind: 'ping', timestamp: 123 })
    expect(socket.messages().slice(beforePing)).toContainEqual({ kind: 'pong', timestamp: 123 })
    const beforePong = socket.sent.length
    socket.receive({ kind: 'pong', timestamp: 124 })
    expect(socket.sent).toHaveLength(beforePong)
    socket.receive({
      kind: 'hello',
      protocolVersion: PROTOCOL_VERSION,
      clientNonce: '22'.repeat(32),
      client: {
        extensionId: OTHER_EXTENSION_ID,
        extensionVersion: 'x',
        userAgent: 'x',
        capabilities: [],
      },
    })
    expect(socket.closes.at(-1)?.reason).toContain('Unexpected hello message')
    await bridge.stop()
  })
})

describe('WebSocketBridge deterministic dispatch races', () => {
  async function connected(): Promise<{
    bridge: WebSocketBridge
    server: FakeServer
    socket: FakeSocket
    sessionId: string
  }> {
    const server = new FakeServer()
    const bridge = new WebSocketBridge(config(), listeningFactory(server))
    await bridge.start()
    const socket = new FakeSocket()
    server.accept(socket)
    const ready = authenticate(socket)
    return { bridge, server, socket, sessionId: ready.sessionId }
  }

  it('resolves a successful result without a body as null and honors an explicit session', async () => {
    const { bridge, socket, sessionId } = await connected()
    const call = bridge.call('tabs.list', {}, { sessionId })
    const command = lastCommand(socket)
    socket.receive({ kind: 'result', requestId: command.requestId, ok: true })
    await expect(call).resolves.toBeNull()
    await bridge.stop()
  })

  it('rejects a registered session whose socket is already closed', async () => {
    const { bridge, socket, sessionId } = await connected()
    socket.state = WebSocket.CLOSED
    await expect(bridge.call('tabs.list', {}, { sessionId })).rejects.toMatchObject({
      code: 'SESSION_CLOSED',
    })
    await bridge.stop()
  })

  it('rejects when the socket closes between readiness check and dispatch', async () => {
    const { bridge, socket } = await connected()
    socket.stateReads.push(WebSocket.OPEN, WebSocket.CLOSED)
    await expect(bridge.call('tabs.list', {})).rejects.toMatchObject({ code: 'SESSION_CLOSED' })
    await bridge.stop()
  })

  it.each([
    new Error('send failed'),
    'non-error send failure',
  ])('normalizes a thrown socket send failure: %s', async failure => {
    const { bridge, socket } = await connected()
    socket.sendFailure = failure
    await expect(bridge.call('tabs.list', {})).rejects.toThrow(String(
      failure instanceof Error ? failure.message : failure,
    ))
    await bridge.stop()
  })

  it('keeps cancellation best-effort when sending cancel itself throws', async () => {
    const { bridge, socket } = await connected()
    const controller = new AbortController()
    const call = bridge.call('page.wait', { tabId: 1 }, { signal: controller.signal })
    lastCommand(socket)
    socket.sendFailure = new Error('cancel send failed')
    controller.abort()
    await expect(call).rejects.toMatchObject({ name: 'AbortError' })
    await bridge.stop()
  })

  it('sends heartbeat pings to live sessions and terminates stale sessions', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'))
    const { bridge, socket } = await connected()
    const before = socket.sent.length
    await vi.advanceTimersByTimeAsync(1_000)
    expect(socket.messages().slice(before)).toContainEqual({
      kind: 'ping', timestamp: new Date('2026-01-01T00:00:01.000Z').getTime(),
    })
    await vi.advanceTimersByTimeAsync(3_001)
    expect(socket.terminated).toBeGreaterThan(0)
    await bridge.stop()
  })
})
