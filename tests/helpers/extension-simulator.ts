import { WebSocket } from 'ws'
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import type { JsonValue } from '../../src/domain/json.js'
import { handshakeTranscript } from '../../src/protocol/auth.js'
import type {
  CancelMessage,
  CommandMessage,
  ReadyMessage,
  ServerMessage,
} from '../../src/protocol/messages.js'
import { PROTOCOL_VERSION, isCommandMessage } from '../../src/protocol/messages.js'

const DEFAULT_EXTENSION_ID = 'abcdefghijklmnopabcdefghijklmnop'

export interface ExtensionSimulatorOptions {
  url: string
  token: string
  extensionId?: string
  extensionVersion?: string
  origin?: string
  capabilities?: string[]
  autoHello?: boolean
  authenticateToken?: string
}

export interface SimulatedCommandErrorOptions {
  code: string
  details?: JsonValue
}

export class SimulatedCommandError extends Error {
  readonly code: string
  readonly details: JsonValue | undefined

  constructor(message: string, options: SimulatedCommandErrorOptions) {
    super(message)
    this.name = 'SimulatedCommandError'
    this.code = options.code
    this.details = options.details
  }
}

type CommandHandler = (command: CommandMessage) => JsonValue | Promise<JsonValue>

/**
 * A deliberately small, independent Chrome-extension protocol peer.
 *
 * It uses a real TCP/WebSocket connection and sends the same frames as the MV3
 * service worker, without mocking the bridge. It does not import or reuse the
 * production extension client, so a bridge/client integration regression is
 * less likely to be hidden by two copies of the same faulty implementation.
 */
export class ExtensionSimulator {
  readonly messages: ServerMessage[] = []
  readonly commands: CommandMessage[] = []
  readonly cancels: CancelMessage[] = []
  readonly socket: WebSocket

  #handler: CommandHandler | undefined
  #clientNonce: string | undefined
  #ready?: ReadyMessage
  #closed?: { code: number; reason: string }
  readonly #waiters = new Set<() => void>()
  readonly #options: Required<Pick<ExtensionSimulatorOptions, 'extensionId' | 'extensionVersion' | 'capabilities'>>
    & ExtensionSimulatorOptions

  constructor(options: ExtensionSimulatorOptions) {
    this.#options = {
      extensionId: options.extensionId ?? DEFAULT_EXTENSION_ID,
      extensionVersion: options.extensionVersion ?? '0.1.0-test',
      capabilities: options.capabilities ?? ['tabs', 'dom', 'network'],
      ...options,
    }
    this.socket = new WebSocket(options.url, {
      origin: options.origin ?? `chrome-extension://${this.#options.extensionId}`,
    })
    this.socket.on('message', raw => void this.#receive(raw.toString('utf8')))
    this.socket.on('close', (code, reason) => {
      this.#closed = { code, reason: reason.toString('utf8') }
      this.#notify()
    })
  }

  setCommandHandler(handler: CommandHandler | undefined): void {
    this.#handler = handler
  }

  async connect(): Promise<ReadyMessage> {
    if (this.socket.readyState === WebSocket.CONNECTING) {
      await new Promise<void>((resolve, reject) => {
        this.socket.once('open', resolve)
        this.socket.once('error', reject)
      })
    }
    if (this.#options.autoHello !== false) this.sendHello()
    return this.waitForReady()
  }

  sendHello(overrides: Record<string, unknown> = {}): void {
    this.#clientNonce = randomBytes(32).toString('hex')
    this.sendRaw(JSON.stringify({
      kind: 'hello',
      protocolVersion: PROTOCOL_VERSION,
      clientNonce: this.#clientNonce,
      client: {
        extensionId: this.#options.extensionId,
        extensionVersion: this.#options.extensionVersion,
        userAgent: 'dsh-auto-chrome-tool-extension-simulator',
        capabilities: this.#options.capabilities,
      },
      ...overrides,
    }))
  }

  sendRaw(frame: string): void {
    this.socket.send(frame)
  }

  sendResult(requestId: string, result: JsonValue): void {
    this.sendRaw(JSON.stringify({ kind: 'result', requestId, ok: true, result }))
  }

  sendError(requestId: string, error: SimulatedCommandError): void {
    this.sendRaw(JSON.stringify({
      kind: 'result',
      requestId,
      ok: false,
      error: {
        code: error.code,
        message: error.message,
        ...(error.details === undefined ? {} : { details: error.details }),
      },
    }))
  }

  async waitForReady(timeoutMs = 2_000): Promise<ReadyMessage> {
    await this.#waitFor(() => Boolean(this.#ready) || Boolean(this.#closed), timeoutMs)
    if (this.#ready) return this.#ready
    throw new Error(
      `Extension connection closed before ready (${this.#closed?.code}: ${this.#closed?.reason}).`,
    )
  }

  async waitForCommand(
    predicate: (command: CommandMessage) => boolean = () => true,
    timeoutMs = 2_000,
  ): Promise<CommandMessage> {
    await this.#waitFor(() => this.commands.some(predicate) || Boolean(this.#closed), timeoutMs)
    const command = this.commands.find(predicate)
    if (command) return command
    throw new Error('Extension connection closed before the expected command arrived.')
  }

  async waitForCancel(requestId: string, timeoutMs = 2_000): Promise<CancelMessage> {
    await this.#waitFor(
      () => this.cancels.some(cancel => cancel.requestId === requestId) || Boolean(this.#closed),
      timeoutMs,
    )
    const cancel = this.cancels.find(message => message.requestId === requestId)
    if (cancel) return cancel
    throw new Error('Extension connection closed before the expected cancel arrived.')
  }

  async waitForClose(timeoutMs = 2_000): Promise<{ code: number; reason: string }> {
    await this.#waitFor(() => Boolean(this.#closed), timeoutMs)
    return this.#closed as { code: number; reason: string }
  }

  async close(): Promise<void> {
    if (this.socket.readyState === WebSocket.CLOSED) return
    const closed = this.waitForClose()
    this.socket.close(1000, 'Test completed')
    await closed
  }

  async #receive(frame: string): Promise<void> {
    const value = JSON.parse(frame) as ServerMessage
    this.messages.push(value)
    if (value.kind === 'challenge') {
      const clientNonce = this.#clientNonce
      if (!clientNonce || value.clientNonce !== clientNonce) {
        this.socket.close(1008, 'Handshake nonce mismatch')
        return
      }
      const expected = proof(this.#options.token, handshakeTranscript(
        'server',
        PROTOCOL_VERSION,
        this.#options.extensionId,
        clientNonce,
        value.serverNonce,
      ))
      if (!proofsEqual(value.proof, expected)) {
        this.socket.close(1008, 'Server authentication failed')
        return
      }
      this.sendRaw(JSON.stringify({
        kind: 'authenticate',
        clientNonce,
        proof: proof(this.#options.authenticateToken ?? this.#options.token, handshakeTranscript(
          'client',
          PROTOCOL_VERSION,
          this.#options.extensionId,
          clientNonce,
          value.serverNonce,
        )),
      }))
      return
    }
    if (value.kind === 'ready') this.#ready = value
    if (isCommandMessage(value)) {
      this.commands.push(value)
      this.#notify()
      const handler = this.#handler
      if (handler) {
        try {
          this.sendResult(value.requestId, await handler(value))
        } catch (error) {
          const commandError = error instanceof SimulatedCommandError
            ? error
            : new SimulatedCommandError(
              error instanceof Error ? error.message : String(error),
              { code: 'SIMULATED_COMMAND_FAILED' },
            )
          this.sendError(value.requestId, commandError)
        }
      }
      return
    }
    if (value.kind === 'cancel') this.cancels.push(value)
    if (value.kind === 'ping') {
      this.sendRaw(JSON.stringify({ kind: 'pong', timestamp: value.timestamp }))
    }
    this.#notify()
  }

  async #waitFor(predicate: () => boolean, timeoutMs: number): Promise<void> {
    if (predicate()) return
    await new Promise<void>((resolve, reject) => {
      const waiter = () => {
        if (!predicate()) return
        clearTimeout(timer)
        this.#waiters.delete(waiter)
        resolve()
      }
      const timer = setTimeout(() => {
        this.#waiters.delete(waiter)
        reject(new Error(`Timed out after ${timeoutMs}ms waiting for extension simulator state.`))
      }, timeoutMs)
      this.#waiters.add(waiter)
    })
  }

  #notify(): void {
    for (const waiter of [...this.#waiters]) waiter()
  }
}

function proof(token: string, transcript: string): string {
  return createHmac('sha256', token).update(transcript, 'utf8').digest('hex')
}

function proofsEqual(actual: string, expected: string): boolean {
  const actualBytes = Buffer.from(actual)
  const expectedBytes = Buffer.from(expected)
  return actualBytes.length === expectedBytes.length
    && timingSafeEqual(actualBytes, expectedBytes)
}
