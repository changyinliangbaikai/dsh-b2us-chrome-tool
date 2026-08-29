import type { ExtensionSettings } from '../types.js'
import { ExtensionError } from '../shared/errors.js'

const SETTINGS_KEY = 'bridgeSettings'

export const DEFAULT_EXTENSION_SETTINGS: ExtensionSettings = {
  host: '127.0.0.1',
  port: 17321,
  token: '',
  enabled: false,
}

export async function restrictStorageAccess(): Promise<void> {
  await chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' })
}

export async function loadSettings(): Promise<ExtensionSettings> {
  const stored = await chrome.storage.local.get(SETTINGS_KEY)
  const candidate = stored[SETTINGS_KEY]
  if (!isSettings(candidate)) return { ...DEFAULT_EXTENSION_SETTINGS }
  return candidate
}

export async function saveSettings(settings: ExtensionSettings): Promise<void> {
  validateSettings(settings)
  await restrictStorageAccess()
  await chrome.storage.local.set({ [SETTINGS_KEY]: settings })
}

export function validateSettings(settings: ExtensionSettings): void {
  if (!['127.0.0.1', 'localhost'].includes(settings.host)) {
    throw new ExtensionError('INVALID_SETTINGS', 'Bridge host must be loopback-only.')
  }
  if (!Number.isInteger(settings.port) || settings.port < 1 || settings.port > 65535) {
    throw new ExtensionError('INVALID_SETTINGS', 'Bridge port must be between 1 and 65535.')
  }
  if (settings.enabled && settings.token.trim().length < 16) {
    throw new ExtensionError('INVALID_SETTINGS', 'Bridge token must contain at least 16 characters.')
  }
}

export function websocketUrl(settings: ExtensionSettings): string {
  validateSettings(settings)
  return `ws://${settings.host}:${settings.port}`
}

function isSettings(value: unknown): value is ExtensionSettings {
  if (typeof value !== 'object' || value === null) return false
  const settings = value as Partial<ExtensionSettings>
  return (settings.host === '127.0.0.1' || settings.host === 'localhost')
    && typeof settings.port === 'number'
    && typeof settings.token === 'string'
    && typeof settings.enabled === 'boolean'
}
