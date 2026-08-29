import { saveSettings, restrictStorageAccess } from '../storage/settings.js'
import type { ExtensionRuntimeMessage } from '../types.js'
import { BridgeClient } from './bridge-client.js'
import { CommandRouter } from './command-router.js'

const RECONNECT_ALARM = 'bridge-reconnect'
const bridge = new BridgeClient(new CommandRouter())
let initialization: Promise<void> | undefined

void initialize()

chrome.runtime.onInstalled.addListener(() => {
  void initialize()
})

chrome.runtime.onStartup.addListener(() => {
  void initialize()
})

chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm.name === RECONNECT_ALARM) bridge.ensureConnected()
})

chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
  if (!isRuntimeMessage(message)) return false
  if (message.kind === 'bridge.status') {
    sendResponse(bridge.getStatus())
    return false
  }
  if (sender.tab) {
    sendResponse({ ok: false, error: 'Only extension pages may configure the bridge.' })
    return false
  }
  void saveSettings(message.settings)
    .then(() => bridge.reconfigure(message.settings))
    .then(() => sendResponse({ ok: true }))
    .catch(error => sendResponse({
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    }))
  return true
})

async function initialize(): Promise<void> {
  if (initialization) return initialization
  initialization = initializeOnce()
  return initialization
}

async function initializeOnce(): Promise<void> {
  await restrictStorageAccess()
  const existing = await chrome.alarms.get(RECONNECT_ALARM)
  if (!existing) {
    await chrome.alarms.create(RECONNECT_ALARM, { periodInMinutes: 0.5 })
  }
  await bridge.start()
}

function isRuntimeMessage(value: unknown): value is ExtensionRuntimeMessage {
  if (typeof value !== 'object' || value === null) return false
  const message = value as Partial<ExtensionRuntimeMessage>
  return message.kind === 'bridge.status'
    || (
      message.kind === 'bridge.configure'
      && typeof message.settings === 'object'
      && message.settings !== null
      && typeof message.connect === 'boolean'
    )
}
