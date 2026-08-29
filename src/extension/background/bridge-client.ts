import {
  PROTOCOL_VERSION,
  isCommandMessage,
  type ClientMessage,
  type CommandMessage,
} from '../../protocol/messages.js'
import { serializeExtensionError } from '../shared/errors.js'
import {
  isCancelMessage,
  isChallengeMessage,
  isHeartbeat,
  isReadyMessage,
  createResultMessage,
} from '../shared/bridge-messages.js'
import {
  handshakeProof,
  handshakeProofsEqual,
  randomHandshakeNonce,
} from '../shared/handshake.js'
import { loadSettings, websocketUrl } from '../storage/settings.js'
import {
  EXTENSION_CAPABILITIES,
  type BridgeStatus,
  type ExtensionSettings,
} from '../types.js'
import { CommandRouter } from './command-router.js'

const KEEPALIVE_MS = 20_000
const MAX_MESSAGE_CHARS = 8 * 1024 * 1024
const MAX_PENDING_COMMANDS = 64

export class BridgeClient {
  private socket: WebSocket | null = null
  private settings: ExtensionSettings | null = null
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined
  private keepaliveTimer: ReturnType<typeof setInterval> | undefined
  private reconnectAttempt = 0
  private generation = 0
  private clientNonce: string | undefined
  private status: BridgeStatus = { state: 'disabled' }
  private readonly pending = new Map<string, AbortController>()

  constructor(private readonly router: CommandRouter) {}

  getStatus(): BridgeStatus {
    return { ...this.status }
  }

  async start(): Promise<void> {
    this.settings = await loadSettings()
    if (!this.settings.enabled) {
      this.setStatus({ state: 'disabled' })
      return
    }
    this.connect()
  }

  async reconfigure(settings: ExtensionSettings): Promise<void> {
    this.settings = settings
    this.closeSocket()
    this.reconnectAttempt = 0
    if (!settings.enabled) {
      this.setStatus({ state: 'disabled' })
      return
    }
    this.connect()
  }

  ensureConnected(): void {
    if (
      this.settings?.enabled
      && (!this.socket || this.socket.readyState === WebSocket.CLOSED)
    ) this.connect()
  }

  private connect(): void {
    const settings = this.settings
    if (!settings?.enabled) return
    this.clearTimers()
    const generation = ++this.generation
    this.setStatus({ state: 'connecting' })
    let socket: WebSocket
    try {
      socket = new WebSocket(websocketUrl(settings))
    } catch (error) {
      this.setStatus({
        state: 'disconnected',
        error: error instanceof Error ? error.message : String(error),
      })
      this.scheduleReconnect()
      return
    }
    this.socket = socket
    socket.addEventListener('open', () => {
      if (!this.isCurrent(socket, generation)) return
      this.setStatus({ state: 'authenticating' })
      this.clientNonce = randomHandshakeNonce()
      this.send({
        kind: 'hello',
        protocolVersion: PROTOCOL_VERSION,
        clientNonce: this.clientNonce,
        client: {
          extensionId: chrome.runtime.id,
          extensionVersion: chrome.runtime.getManifest().version,
          userAgent: navigator.userAgent,
          capabilities: EXTENSION_CAPABILITIES,
        },
      })
      this.keepaliveTimer = setInterval(() => {
        this.send({ kind: 'ping', timestamp: Date.now() })
      }, KEEPALIVE_MS)
    })
    socket.addEventListener('message', event => {
      if (!this.isCurrent(socket, generation)) return
      void this.onMessage(event.data).catch(error => {
        if (!this.isCurrent(socket, generation)) return
        this.setStatus({
          state: 'disconnected',
          error: error instanceof Error ? error.message : String(error),
        })
        socket.close(1008, 'Server authentication failed')
      })
    })
    socket.addEventListener('error', () => {
      if (this.isCurrent(socket, generation)) {
        this.setStatus({ state: 'disconnected', error: 'WebSocket connection failed.' })
      }
    })
    socket.addEventListener('close', event => {
      if (!this.isCurrent(socket, generation)) return
      this.socket = null
      this.clientNonce = undefined
      this.clearTimers()
      this.cancelPending('Bridge connection closed.')
      this.setStatus({
        state: 'disconnected',
        ...(event.reason ? { error: event.reason.slice(0, 500) } : {}),
      })
      this.scheduleReconnect()
    })
  }

  private async onMessage(data: unknown): Promise<void> {
    if (typeof data !== 'string' || data.length > MAX_MESSAGE_CHARS) {
      this.socket?.close(1009, 'Message too large')
      return
    }
    let message: unknown
    try {
      message = JSON.parse(data)
    } catch {
      this.socket?.close(1003, 'Invalid JSON')
      return
    }
    if (isReadyMessage(message)) {
      this.clientNonce = undefined
      this.reconnectAttempt = 0
      this.setStatus({ state: 'ready', sessionId: message.sessionId })
      return
    }
    if (isChallengeMessage(message)) {
      await this.answerChallenge(message)
      return
    }
    if (isHeartbeat(message)) {
      if (message.kind === 'ping') this.send({ kind: 'pong', timestamp: message.timestamp })
      return
    }
    if (isCancelMessage(message)) {
      this.pending.get(message.requestId)?.abort()
      return
    }
    if (isCommandMessage(message)) await this.runCommand(message)
  }

  private async answerChallenge(
    challenge: import('../../protocol/messages.js').ChallengeMessage,
  ): Promise<void> {
    const settings = this.settings
    const clientNonce = this.clientNonce
    if (!settings || !clientNonce || challenge.clientNonce !== clientNonce) {
      throw new Error('DSH handshake nonce did not match this connection.')
    }
    const expected = await handshakeProof(
      settings.token,
      'server',
      chrome.runtime.id,
      clientNonce,
      challenge.serverNonce,
    )
    if (!handshakeProofsEqual(challenge.proof, expected)) {
      throw new Error('DSH server could not prove knowledge of the pairing token.')
    }
    this.send({
      kind: 'authenticate',
      clientNonce,
      proof: await handshakeProof(
        settings.token,
        'client',
        chrome.runtime.id,
        clientNonce,
        challenge.serverNonce,
      ),
    })
  }

  private async runCommand(command: CommandMessage): Promise<void> {
    if (this.status.state !== 'ready') {
      this.send(createResultMessage(command.requestId, false, undefined, {
        code: 'BRIDGE_NOT_READY',
        message: 'Extension bridge has not completed authentication.',
      }))
      return
    }
    if (this.pending.size >= MAX_PENDING_COMMANDS || this.pending.has(command.requestId)) {
      this.send(createResultMessage(command.requestId, false, undefined, {
        code: 'TOO_MANY_REQUESTS',
        message: 'Extension command capacity is exhausted.',
      }))
      return
    }
    const controller = new AbortController()
    this.pending.set(command.requestId, controller)
    try {
      const result = await this.router.execute(command.action, command.payload, controller.signal)
      if (controller.signal.aborted) {
        this.send(createResultMessage(command.requestId, false, undefined, {
          code: 'CANCELLED',
          message: 'Command was cancelled.',
        }))
      } else {
        this.send(createResultMessage(command.requestId, true, result))
      }
    } catch (error) {
      this.send(createResultMessage(
        command.requestId,
        false,
        undefined,
        serializeExtensionError(error),
      ))
    } finally {
      this.pending.delete(command.requestId)
    }
  }

  private send(message: ClientMessage): void {
    if (this.socket?.readyState === WebSocket.OPEN) {
      this.socket.send(JSON.stringify(message))
    }
  }

  private scheduleReconnect(): void {
    if (!this.settings?.enabled || this.reconnectTimer) return
    const delay = Math.min(30_000, 500 * (2 ** Math.min(6, this.reconnectAttempt)))
      + Math.floor(Math.random() * 250)
    this.reconnectAttempt += 1
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined
      this.connect()
    }, delay)
  }

  private closeSocket(): void {
    this.generation += 1
    this.clearTimers()
    this.cancelPending('Bridge was reconfigured.')
    this.clientNonce = undefined
    this.socket?.close(1000, 'Reconfigured')
    this.socket = null
  }

  private clearTimers(): void {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
    if (this.keepaliveTimer) clearInterval(this.keepaliveTimer)
    this.reconnectTimer = undefined
    this.keepaliveTimer = undefined
  }

  private cancelPending(_reason: string): void {
    for (const controller of this.pending.values()) controller.abort()
    this.pending.clear()
  }

  private isCurrent(socket: WebSocket, generation: number): boolean {
    return this.socket === socket && this.generation === generation
  }

  private setStatus(status: BridgeStatus): void {
    this.status = status
    const badge = status.state === 'ready' ? 'ON' : status.state === 'disabled' ? '' : '…'
    void chrome.action.setBadgeText({ text: badge })
    void chrome.action.setBadgeBackgroundColor({
      color: status.state === 'ready' ? '#188038' : '#b06000',
    })
  }
}
