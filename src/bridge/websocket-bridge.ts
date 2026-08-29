import { randomUUID } from 'node:crypto'
import { WebSocketServer, WebSocket, type ServerOptions } from 'ws'
import { BridgeError, errorMessage, ProtocolError } from '../domain/errors.js'
import type { JsonValue } from '../domain/json.js'
import type { ResolvedConfig } from '../config/schema.js'
import type { BrowserAction } from '../protocol/actions.js'
import {
  PROTOCOL_VERSION,
  encodeServerMessage,
  parseClientMessage,
  type ResultMessage,
} from '../protocol/messages.js'
import { PendingRequestStore } from './pending-requests.js'
import { SessionRegistry, type ExtensionSession } from './session-registry.js'
import { beginHandshake, verifyClientProof, type PendingHandshake } from './server-handshake.js'
import type { BridgeStatus, BrowserTransport, CallOptions } from './transport.js'
import { parseExtensionOrigin, rawText, serverClients } from './websocket-utils.js'

export type WebSocketServerFactory = (options: ServerOptions) => WebSocketServer

const createWebSocketServer: WebSocketServerFactory = options => new WebSocketServer(options)

export class WebSocketBridge implements BrowserTransport {
  readonly #sessions: SessionRegistry
  readonly #pending: PendingRequestStore
  #server: WebSocketServer | undefined
  #heartbeat: NodeJS.Timeout | undefined
  #state: BridgeStatus['state'] = 'stopped'
  #error: string | undefined

  constructor(
    private readonly config: ResolvedConfig,
    private readonly serverFactory: WebSocketServerFactory = createWebSocketServer,
  ) {
    this.#sessions = new SessionRegistry(config.maxSessions)
    this.#pending = new PendingRequestStore(config.maxPendingRequests)
    if (!config.enabled) {
      this.#state = 'disabled'
      this.#error = config.disabledReason
    }
  }

  async start(): Promise<void> {
    if (!this.config.enabled || this.#state === 'listening') return
    this.#state = 'starting'

    try {
      const server = this.serverFactory({
        host: this.config.host,
        port: this.config.port,
        maxPayload: this.config.maxMessageBytes,
        perMessageDeflate: false,
      })
      this.#server = server
      server.on('connection', (socket, request) => this.#onConnection(socket, request.headers.origin))
      await new Promise<void>((resolve, reject) => {
        server.once('listening', resolve)
        server.once('error', reject)
      })
      server.on('error', (error) => {
        this.#state = 'failed'
        this.#error = errorMessage(error)
        this.#pending.rejectAll(new BridgeError(this.#error, 'BRIDGE_FAILED'))
      })
      this.#state = 'listening'
      this.#error = undefined
      this.#startHeartbeat()
    } catch (error) {
      this.#state = 'failed'
      this.#error = errorMessage(error)
      throw error
    }
  }

  async stop(): Promise<void> {
    clearInterval(this.#heartbeat)
    this.#heartbeat = undefined
    this.#pending.rejectAll(new BridgeError('Bridge stopped.', 'BRIDGE_STOPPED'))
    for (const socket of serverClients(this.#server)) socket.terminate()
    this.#sessions.clear()

    const server = this.#server
    this.#server = undefined
    if (server) {
      await new Promise<void>(resolve => server.close(() => resolve()))
    }
    this.#state = this.config.enabled ? 'stopped' : 'disabled'
  }

  status(): BridgeStatus {
    return {
      state: this.#state,
      address: `ws://${this.config.host}:${this.config.port}`,
      pendingRequests: this.#pending.size,
      sessions: this.#sessions.list(),
      ...(this.#error ? { error: this.#error } : {}),
    }
  }

  async call(
    action: BrowserAction,
    payload: { [key: string]: JsonValue },
    options: CallOptions = {},
  ): Promise<JsonValue> {
    if (this.#state !== 'listening') {
      throw new BridgeError(this.#error ?? 'Browser bridge is not listening.', 'BRIDGE_UNAVAILABLE')
    }
    const session = this.#sessions.get(options.sessionId)
    if (!session) throw new BridgeError('No authenticated Chrome extension is connected.', 'NO_SESSION')
    if (session.socket.readyState !== WebSocket.OPEN) {
      throw new BridgeError('Chrome extension connection is not open.', 'SESSION_CLOSED')
    }

    const requestId = randomUUID()
    const result = this.#pending.create(
      requestId,
      session.id,
      options.timeoutMs ?? this.config.requestTimeoutMs,
      options.signal,
      {
        onAbort: () => this.#sendCancel(session, requestId),
        onTimeout: () => this.#sendCancel(session, requestId),
      },
    )

    try {
      if (!this.#send(session, { kind: 'command', requestId, action, payload })) {
        this.#pending.reject(
          requestId,
          new BridgeError('Chrome extension connection closed before dispatch.', 'SESSION_CLOSED'),
        )
      }
    } catch (error) {
      this.#pending.reject(requestId, error instanceof Error ? error : new Error(String(error)))
    }
    return await result
  }

  #onConnection(socket: WebSocket, origin?: string): void {
    const originExtensionId = parseExtensionOrigin(origin)
    if (!originExtensionId || !this.#isAllowedExtension(originExtensionId)) {
      socket.close(1008, 'Extension origin is not allowed')
      return
    }

    let session: ExtensionSession | undefined
    let pendingHandshake: PendingHandshake | undefined
    const helloTimer = setTimeout(() => socket.close(1008, 'Authentication timeout'), 5000)
    helloTimer.unref()

    socket.on('message', (raw) => {
      try {
        const message = parseClientMessage(rawText(raw))
        if (!session) {
          if (!pendingHandshake) {
            if (message.kind !== 'hello') throw new ProtocolError('First message must be hello.')
            const started = beginHandshake(originExtensionId, message, this.config.authToken)
            pendingHandshake = started.pending
            this.#sendSocket(socket, started.challenge)
            return
          }
          if (message.kind !== 'authenticate') {
            throw new ProtocolError('Authenticate message must follow the challenge.')
          }
          verifyClientProof(pendingHandshake, message, this.config.authToken)
          session = this.#openSession(socket, pendingHandshake.hello)
          clearTimeout(helloTimer)
          return
        }

        this.#sessions.touch(session.id)
        if (message.kind === 'result') {
          this.#settleResult(session.id, message)
        } else if (message.kind === 'ping') {
          this.#send(session, { kind: 'pong', timestamp: message.timestamp })
        } else if (message.kind !== 'pong') {
          throw new ProtocolError(`Unexpected ${message.kind} message after authentication.`)
        }
      } catch (error) {
        socket.close(1008, errorMessage(error).slice(0, 120))
      }
    })

    socket.on('close', () => {
      clearTimeout(helloTimer)
      if (!session) return
      this.#sessions.remove(session.id)
      this.#pending.rejectSession(
        session.id,
        new BridgeError('Chrome extension disconnected.', 'SESSION_DISCONNECTED'),
      )
    })
    socket.on('error', () => {
      // The close handler owns session and pending-request cleanup.
    })
  }

  #openSession(
    socket: WebSocket,
    hello: PendingHandshake['hello'],
  ): ExtensionSession {
    const now = Date.now()
    const session: ExtensionSession = {
      id: randomUUID(),
      socket,
      client: hello.client,
      connectedAt: now,
      lastSeenAt: now,
    }
    this.#sessions.add(session)
    this.#send(session, {
      kind: 'ready',
      protocolVersion: PROTOCOL_VERSION,
      sessionId: session.id,
      heartbeatMs: this.config.heartbeatMs,
    })
    return session
  }

  #settleResult(sessionId: string, message: ResultMessage): void {
    if (message.ok) {
      this.#pending.resolveForSession(message.requestId, sessionId, message.result ?? null)
      return
    }
    const error = message.error
    this.#pending.rejectForSession(
      message.requestId,
      sessionId,
      new BridgeError(error.message, error.code, error.details),
    )
  }

  #startHeartbeat(): void {
    this.#heartbeat = setInterval(() => {
      const now = Date.now()
      for (const session of this.#sessions.listInternal()) {
        if (now - session.lastSeenAt > this.config.heartbeatMs * 3) {
          session.socket.terminate()
          continue
        }
        this.#send(session, { kind: 'ping', timestamp: now })
      }
    }, this.config.heartbeatMs)
    this.#heartbeat.unref()
  }

  #send(session: ExtensionSession, message: Parameters<typeof encodeServerMessage>[0]): boolean {
    return this.#sendSocket(session.socket, message)
  }

  #sendSocket(socket: WebSocket, message: Parameters<typeof encodeServerMessage>[0]): boolean {
    if (socket.readyState !== WebSocket.OPEN) return false
    socket.send(encodeServerMessage(message))
    return true
  }

  #sendCancel(session: ExtensionSession, requestId: string): void {
    try {
      this.#send(session, { kind: 'cancel', requestId })
    } catch {
      // Cancellation is best effort; the local pending request still settles.
    }
  }

  #isAllowedExtension(extensionId: string): boolean {
    const allowed = this.config.allowedExtensionIds
    return allowed.length === 0 || allowed.includes(extensionId)
  }
}
