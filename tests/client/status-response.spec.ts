import { describe, expect, it } from 'vitest'
import { parseChromeSettingsSnapshot } from '../../src/client/status-response.js'

const valid = {
  setup: {
    state: 'install-required', message: 'install', canPrepare: true,
    chromeConfirmationRequired: true, installPath: '/extension', extensionVersion: '1.0.0',
    chrome: { platform: 'linux', channel: 'beta', executablePath: '/chrome', source: 'path' },
  },
  bridge: {
    state: 'listening', address: 'ws://127.0.0.1:17321', pendingRequests: 0,
    sessions: [{
      id: 'one', extensionId: 'abcdefghijklmnopabcdefghijklmnop', extensionVersion: '1.0.0',
      capabilities: ['tabs.list'], connectedAt: 'now', lastSeenAt: 'now',
    }],
  },
  pairing: { enabled: true, host: '127.0.0.1', port: 17321, token: '0123456789abcdef' },
}

describe('Chrome settings status parser', () => {
  it('accepts the complete browser-safe status response', () => {
    expect(parseChromeSettingsSnapshot(valid)).toEqual(valid)
    expect(parseChromeSettingsSnapshot({
      ...valid,
      setup: { ...valid.setup, chrome: undefined },
      bridge: { ...valid.bridge, error: 'none' },
      pairing: { enabled: false, host: 'localhost', port: 1 },
    })).toMatchObject({ pairing: { enabled: false } })
  })

  it.each([
    null,
    { ...valid, setup: { ...valid.setup, state: 'other' } },
    { ...valid, setup: { ...valid.setup, message: 1 } },
    { ...valid, setup: { ...valid.setup, chrome: { ...valid.setup.chrome, platform: 'other' } } },
    { ...valid, bridge: { ...valid.bridge, state: 'other' } },
    { ...valid, bridge: { ...valid.bridge, sessions: [{}] } },
    { ...valid, pairing: { enabled: true, host: '127.0.0.1', port: '17321' } },
  ])('rejects malformed response %#', value => {
    expect(() => parseChromeSettingsSnapshot(value)).toThrow('status response is invalid')
  })
})
