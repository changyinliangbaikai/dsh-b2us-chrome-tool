import type { ChromeSetupState, ChromeSetupStatus } from '../setup/types.js'
import type { ChromeSettingsSnapshot } from '../settings/types.js'

const SETUP_STATES = new Set<ChromeSetupState>([
  'chrome-missing',
  'platform-unsupported',
  'install-required',
  'update-required',
  'prepared-not-connected',
  'connected',
  'blocked',
])

const BRIDGE_STATES = new Set([
  'disabled', 'starting', 'listening', 'stopped', 'failed',
])

/** Parse the loopback HTTP response before it reaches the React component. */
export function parseChromeSettingsSnapshot(value: unknown): ChromeSettingsSnapshot {
  if (!isRecord(value) || !validSetup(value.setup) || !validBridge(value.bridge)
    || !validPairing(value.pairing)) {
    throw new Error('Chrome settings status response is invalid.')
  }
  return value as unknown as ChromeSettingsSnapshot
}

function validSetup(value: unknown): value is ChromeSetupStatus {
  if (!isRecord(value) || !SETUP_STATES.has(value.state as ChromeSetupState)) return false
  if (typeof value.message !== 'string' || typeof value.canPrepare !== 'boolean'
    || typeof value.chromeConfirmationRequired !== 'boolean'
    || typeof value.installPath !== 'string' || typeof value.extensionVersion !== 'string') {
    return false
  }
  return value.chrome === undefined || validChrome(value.chrome)
}

function validChrome(value: unknown): boolean {
  if (!isRecord(value)) return false
  return (value.platform === 'darwin' || value.platform === 'linux' || value.platform === 'win32')
    && (value.channel === 'stable' || value.channel === 'beta'
      || value.channel === 'dev' || value.channel === 'canary')
    && typeof value.executablePath === 'string'
    && (value.source === 'configured' || value.source === 'known-path' || value.source === 'path')
}

function validBridge(value: unknown): boolean {
  if (!isRecord(value) || !BRIDGE_STATES.has(String(value.state))) return false
  if (typeof value.address !== 'string' || typeof value.pendingRequests !== 'number'
    || !Array.isArray(value.sessions) || !value.sessions.every(validSession)) return false
  return value.error === undefined || typeof value.error === 'string'
}

function validSession(value: unknown): boolean {
  return isRecord(value)
    && typeof value.id === 'string'
    && typeof value.extensionId === 'string'
    && typeof value.extensionVersion === 'string'
    && Array.isArray(value.capabilities)
    && value.capabilities.every(capability => typeof capability === 'string')
    && typeof value.connectedAt === 'string'
    && typeof value.lastSeenAt === 'string'
}

function validPairing(value: unknown): boolean {
  return isRecord(value)
    && typeof value.enabled === 'boolean'
    && typeof value.host === 'string'
    && typeof value.port === 'number'
    && (value.token === undefined || typeof value.token === 'string')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
