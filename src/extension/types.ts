import type { BrowserAction } from '../protocol/actions.js'
import type { JsonValue } from '../domain/json.js'

export const EXTENSION_CAPABILITIES: BrowserAction[] = [
  'tabs.list',
  'tabs.open',
  'tabs.navigate',
  'tabs.close',
  'page.observe',
  'page.find',
  'page.locator',
  'page.click',
  'page.clickNamed',
  'page.type',
  'page.select',
  'page.scroll',
  'page.wait',
  'page.extract',
  'page.screenshot',
  'network.start',
  'network.stop',
  'network.list',
  'network.body',
]

export interface ExtensionSettings {
  host: '127.0.0.1' | 'localhost'
  port: number
  token: string
  enabled: boolean
}

export interface RectDescriptor {
  x: number
  y: number
  width: number
  height: number
}

export interface ElementDescriptor {
  ref: string
  frameId?: number
  role: string
  name: string
  tag: string
  type?: string
  disabled: boolean
  checked?: boolean
  value?: string
  sensitive: boolean
  filled?: boolean
  rect: RectDescriptor
}

export interface ContentObserveResult {
  snapshotId: string
  text: string
  elements: ElementDescriptor[]
}

export interface ContentFindResult {
  snapshotId: string
  elements: ElementDescriptor[]
}

export interface FrameObservation extends ContentObserveResult {
  frameId: number
  parentFrameId: number
  documentId: string
  url: string
  origin: string
}

export interface FrameFindResult extends ContentFindResult {
  frameId: number
  parentFrameId: number
  documentId: string
  url: string
  origin: string
}

export interface ContentCommand {
  kind: 'content.command'
  action:
    | 'page.observe'
    | 'page.find'
    | 'page.locator'
    | 'page.click'
    | 'page.clickNamed'
    | 'page.type'
    | 'page.select'
    | 'page.scroll'
    | 'page.wait'
    | 'page.extract'
  payload: Record<string, JsonValue>
}

export interface ContentSuccess {
  ok: true
  result: JsonValue
}

export interface ContentFailure {
  ok: false
  error: {
    code: string
    message: string
  }
}

export type ContentResponse = ContentSuccess | ContentFailure

export interface BridgeConfigureMessage {
  kind: 'bridge.configure'
  settings: ExtensionSettings
  connect: boolean
}

export interface BridgeStatusMessage {
  kind: 'bridge.status'
}

export type ExtensionRuntimeMessage = BridgeConfigureMessage | BridgeStatusMessage

export interface BridgeStatus {
  state: 'disabled' | 'connecting' | 'authenticating' | 'ready' | 'disconnected'
  error?: string
  sessionId?: string
}
