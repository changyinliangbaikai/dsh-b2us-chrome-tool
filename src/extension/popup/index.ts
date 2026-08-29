import { PROTOCOL_VERSION } from '../../protocol/messages.js'
import { isChallengeMessage } from '../shared/bridge-messages.js'
import {
  handshakeProof,
  handshakeProofsEqual,
  randomHandshakeNonce,
} from '../shared/handshake.js'
import { loadSettings, validateSettings, websocketUrl } from '../storage/settings.js'
import {
  EXTENSION_CAPABILITIES,
  type BridgeStatus,
  type ExtensionSettings,
} from '../types.js'

interface ConfigureResponse {
  ok: boolean
  error?: string
}

const form = requiredElement<HTMLFormElement>('bridge-form')
const hostInput = requiredElement<HTMLSelectElement>('host')
const portInput = requiredElement<HTMLInputElement>('port')
const tokenInput = requiredElement<HTMLInputElement>('token')
const connectButton = requiredElement<HTMLButtonElement>('connect')
const disableButton = requiredElement<HTMLButtonElement>('disable')
const statusText = requiredElement<HTMLElement>('status-text')
const statusDot = requiredElement<HTMLElement>('status-dot')
const extensionId = requiredElement<HTMLElement>('extension-id')

extensionId.textContent = chrome.runtime.id
form.addEventListener('submit', event => {
  event.preventDefault()
  void pairFromUserGesture()
})
disableButton.addEventListener('click', () => void disableBridge())
void initialize()

async function initialize(): Promise<void> {
  try {
    const settings = await loadSettings()
    hostInput.value = settings.host
    portInput.value = String(settings.port)
    tokenInput.value = settings.token
    const status = await getBridgeStatus()
    renderBridgeStatus(status)
  } catch (error) {
    renderStatus(errorMessage(error), 'error')
  }
}

async function pairFromUserGesture(): Promise<void> {
  let settings: ExtensionSettings
  try {
    settings = readSettings(true)
    validateSettings(settings)
  } catch (error) {
    renderStatus(errorMessage(error), 'error')
    return
  }

  setBusy(true)
  renderStatus('正在请求本地网络访问并验证 DSH…', 'working')
  try {
    // This must begin in the click handler so Chrome can display its LNA prompt.
    const probe = probeBridge(settings)
    await probe
    const response = await configureBridge(settings)
    if (!response.ok) throw new Error(response.error ?? '后台连接配置失败。')
    const status = await waitForBridge(5_000)
    if (status.state === 'ready') {
      renderStatus('已连接，DSH 可以发送浏览器命令。', 'ready')
    } else {
      renderStatus('配对成功，后台正在重连。', 'working')
    }
  } catch (error) {
    renderStatus(
      `${errorMessage(error)} 请确认 DSH 已启动、令牌一致，并允许 Chrome 的本地网络访问。`,
      'error',
    )
  } finally {
    setBusy(false)
  }
}

async function disableBridge(): Promise<void> {
  setBusy(true)
  try {
    const settings = readSettings(false)
    const response = await configureBridge(settings)
    if (!response.ok) throw new Error(response.error ?? '停用失败。')
    renderStatus('后台连接已停用。', 'idle')
  } catch (error) {
    renderStatus(errorMessage(error), 'error')
  } finally {
    setBusy(false)
  }
}

function readSettings(enabled: boolean): ExtensionSettings {
  const host = hostInput.value
  if (host !== '127.0.0.1' && host !== 'localhost') {
    throw new Error('主机必须是环回地址。')
  }
  return {
    host,
    port: Number(portInput.value),
    token: tokenInput.value.trim(),
    enabled,
  }
}

function probeBridge(settings: ExtensionSettings): Promise<void> {
  return new Promise((resolve, reject) => {
    const clientNonce = randomHandshakeNonce()
    let ready = false
    let failure = '无法连接本地 DSH WebSocket。'
    let settled = false
    const socket = new WebSocket(websocketUrl(settings))
    const timeout = setTimeout(() => {
      failure = '本地 DSH 配对超时。'
      socket.close(1000, 'Pairing timeout')
    }, 12_000)

    socket.addEventListener('open', () => {
      socket.send(JSON.stringify({
        kind: 'hello',
        protocolVersion: PROTOCOL_VERSION,
        clientNonce,
        client: {
          extensionId: chrome.runtime.id,
          extensionVersion: chrome.runtime.getManifest().version,
          userAgent: navigator.userAgent,
          capabilities: EXTENSION_CAPABILITIES,
        },
      }))
    })
    socket.addEventListener('message', event => {
      const message = parseRecord(event.data)
      if (isChallengeMessage(message)) {
        void answerProbeChallenge(socket, settings, clientNonce, message).catch(error => {
          failure = errorMessage(error)
          socket.close(1008, 'Server authentication failed')
        })
        return
      }
      if (
        message?.kind === 'ready'
        && message.protocolVersion === PROTOCOL_VERSION
        && typeof message.sessionId === 'string'
      ) {
        ready = true
        socket.close(1000, 'Pairing complete')
      }
    })
    socket.addEventListener('error', () => {
      failure = '本地网络访问被拒绝，或 DSH WebSocket 不可达。'
    })
    socket.addEventListener('close', event => {
      clearTimeout(timeout)
      if (settled) return
      settled = true
      if (ready) resolve()
      else reject(new Error(event.reason || failure))
    })
  })
}

async function answerProbeChallenge(
  socket: WebSocket,
  settings: ExtensionSettings,
  clientNonce: string,
  challenge: import('../../protocol/messages.js').ChallengeMessage,
): Promise<void> {
  if (challenge.clientNonce !== clientNonce) {
    throw new Error('DSH 返回了不匹配的配对随机数。')
  }
  const expected = await handshakeProof(
    settings.token,
    'server',
    chrome.runtime.id,
    clientNonce,
    challenge.serverNonce,
  )
  if (!handshakeProofsEqual(challenge.proof, expected)) {
    throw new Error('本地服务无法证明其持有相同的配对令牌。')
  }
  socket.send(JSON.stringify({
    kind: 'authenticate',
    clientNonce,
    proof: await handshakeProof(
      settings.token,
      'client',
      chrome.runtime.id,
      clientNonce,
      challenge.serverNonce,
    ),
  }))
}

async function configureBridge(settings: ExtensionSettings): Promise<ConfigureResponse> {
  return chrome.runtime.sendMessage({
    kind: 'bridge.configure',
    settings,
    connect: settings.enabled,
  }) as Promise<ConfigureResponse>
}

async function getBridgeStatus(): Promise<BridgeStatus> {
  return chrome.runtime.sendMessage({ kind: 'bridge.status' }) as Promise<BridgeStatus>
}

async function waitForBridge(timeoutMs: number): Promise<BridgeStatus> {
  const deadline = Date.now() + timeoutMs
  let status = await getBridgeStatus()
  while (status.state !== 'ready' && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 200))
    status = await getBridgeStatus()
  }
  return status
}

function renderBridgeStatus(status: BridgeStatus): void {
  const messages: Record<BridgeStatus['state'], string> = {
    disabled: '尚未启用。',
    connecting: '正在连接本地 DSH…',
    authenticating: '正在验证配对令牌…',
    ready: '已连接，DSH 可以发送浏览器命令。',
    disconnected: status.error ? `连接已断开：${status.error}` : '连接已断开。',
  }
  const tone = status.state === 'ready'
    ? 'ready'
    : status.state === 'disabled'
      ? 'idle'
      : status.state === 'disconnected'
        ? 'error'
        : 'working'
  renderStatus(messages[status.state], tone)
}

function renderStatus(message: string, tone: 'idle' | 'working' | 'ready' | 'error'): void {
  statusText.textContent = message
  statusDot.dataset.tone = tone
}

function setBusy(busy: boolean): void {
  connectButton.disabled = busy
  disableButton.disabled = busy
  hostInput.disabled = busy
  portInput.disabled = busy
  tokenInput.disabled = busy
}

function parseRecord(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== 'string') return undefined
  try {
    const parsed = JSON.parse(value) as unknown
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : undefined
  } catch {
    return undefined
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function requiredElement<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id)
  if (!element) throw new Error(`Missing popup element: ${id}`)
  return element as T
}
