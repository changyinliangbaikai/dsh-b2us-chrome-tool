import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolve } from 'node:path'
import { Config, resolveConfig, type Config as PluginConfig } from '../../../src/config/schema.js'

function config(overrides: Partial<PluginConfig> = {}): PluginConfig {
  return {
    host: '127.0.0.1',
    port: 17321,
    authToken: '0123456789abcdef',
    allowedExtensionIds: [],
    requestTimeoutMs: 30_000,
    heartbeatMs: 15_000,
    maxPendingRequests: 64,
    maxSessions: 4,
    maxMessageBytes: 8 * 1024 * 1024,
    artifactDir: '.artifacts',
    artifactMaxBytes: 256 * 1024 * 1024,
    artifactTtlHours: 24,
    ...overrides,
  }
}

afterEach(() => vi.unstubAllEnvs())

describe('DSH plugin configuration', () => {
  it('publishes a Schemastery schema that fills every default', () => {
    const result = Config['~standard'].validate({})
    expect(result).not.toHaveProperty('issues')
    expect(result).toMatchObject({
      value: {
        host: '127.0.0.1',
        port: 17321,
        authToken: '',
        allowedExtensionIds: [],
        requestTimeoutMs: 30_000,
        heartbeatMs: 15_000,
        maxPendingRequests: 64,
        maxSessions: 4,
        maxMessageBytes: 8 * 1024 * 1024,
        artifactDir: '.dsh-auto-chrome/artifacts',
        artifactMaxBytes: 256 * 1024 * 1024,
        artifactTtlHours: 24,
        chromeExecutablePath: '',
        extensionInstallDir: '',
        openChromeOnInstall: true,
      },
    })
  })

  it.each(['127.0.0.1', '::1', 'localhost'])('accepts loopback host %s', host => {
    expect(resolveConfig(config({ host })).enabled).toBe(true)
  })

  it('uses a trimmed explicit token before the environment', () => {
    vi.stubEnv('DSH_AUTO_CHROME_TOKEN', 'environment-token-long-enough')
    expect(resolveConfig(config({ authToken: '  explicit-token-1234  ' }))).toMatchObject({
      authToken: 'explicit-token-1234',
      enabled: true,
    })
  })

  it('falls back to a trimmed environment token', () => {
    vi.stubEnv('DSH_AUTO_CHROME_TOKEN', '  environment-token-long-enough  ')
    expect(resolveConfig(config({ authToken: '   ' }))).toMatchObject({
      authToken: 'environment-token-long-enough',
      enabled: true,
    })
  })

  it('fails closed with an actionable reason when no strong token exists', () => {
    vi.stubEnv('DSH_AUTO_CHROME_TOKEN', ' short ')
    expect(resolveConfig(config({ authToken: '' }))).toMatchObject({
      authToken: 'short',
      enabled: false,
      disabledReason: expect.stringContaining('at least 16 characters'),
    })
  })

  it('normalizes a completely absent token to the empty string', () => {
    vi.stubEnv('DSH_AUTO_CHROME_TOKEN', '')
    expect(resolveConfig(config({ authToken: '' }))).toMatchObject({
      authToken: '',
      enabled: false,
    })
  })

  it('resolves setup defaults and trims explicit Chrome setup paths', () => {
    const defaults = resolveConfig(config())
    expect(defaults.extensionInstallDir).toMatch(/\.dsh-auto-chrome-tool[\\/]extension$/)
    expect(defaults.chromeExecutablePath).toBe('')
    expect(defaults.openChromeOnInstall).toBe(true)

    expect(resolveConfig(config({
      chromeExecutablePath: '  /opt/chrome  ',
      extensionInstallDir: '  .local-extension  ',
      openChromeOnInstall: false,
    }))).toMatchObject({
      chromeExecutablePath: '/opt/chrome',
      extensionInstallDir: resolve('.local-extension'),
      openChromeOnInstall: false,
    })
  })

  it('accepts valid extension ids and rejects invalid ids', () => {
    const valid = 'abcdefghijklmnopabcdefghijklmnop'
    expect(resolveConfig(config({ allowedExtensionIds: [valid] })).allowedExtensionIds)
      .toEqual([valid])
    expect(() => resolveConfig(config({ allowedExtensionIds: ['not-an-extension-id'] })))
      .toThrow('invalid Chrome extension ID')
  })

  it('rejects any non-loopback bridge host', () => {
    expect(() => resolveConfig(config({ host: '0.0.0.0' })))
      .toThrow('Bridge host must be loopback-only')
  })

  it('requires a complete Browser Worker model route and ordered pressure limits', () => {
    expect(() => resolveConfig(config({ browserWorkerLlmProvider: 'deepseek' })))
      .toThrow('must be set together')
    expect(() => resolveConfig(config({ browserWorkerModel: 'deepseek-v4-flash' })))
      .toThrow('must be set together')
    expect(resolveConfig(config({
      browserWorkerLlmProvider: ' deepseek ',
      browserWorkerModel: ' deepseek-v4-flash ',
    }))).toMatchObject({
      browserWorkerLlmProvider: 'deepseek',
      browserWorkerModel: 'deepseek-v4-flash',
    })
    expect(() => resolveConfig(config({
      browserWorkerSoftTokenLimit: 8192,
      browserWorkerHardTokenLimit: 8192,
    }))).toThrow('must be greater')
    expect(resolveConfig(config())).toMatchObject({
      browserWorkerMaxSteps: 32,
      browserWorkerMaxToolCalls: 40,
      browserWorkerMaxNoProgressActions: 8,
      browserWorkerMaxRepeatedFailures: 3,
      browserWorkerTaskTimeoutMs: 180_000,
      browserParentMaxDelegationsPerTurn: 8,
      browserParentMaxUnsuccessfulDelegationsPerTurn: 2,
    })
  })

  it.each([Number.NaN, 255, 32_769])(
    'rejects invalid Browser Worker integer bound %s',
    browserWorkerMaxOutputTokens => {
      expect(() => resolveConfig(config({ browserWorkerMaxOutputTokens })))
        .toThrow('browserWorkerMaxOutputTokens must be an integer between')
    },
  )

  it.each([
    [{ browserWorkerMaxSteps: 3 }, 'browserWorkerMaxSteps'],
    [{ browserWorkerMaxToolCalls: 3 }, 'browserWorkerMaxToolCalls'],
    [{ browserWorkerMaxNoProgressActions: 1 }, 'browserWorkerMaxNoProgressActions'],
    [{ browserWorkerMaxRepeatedFailures: 0 }, 'browserWorkerMaxRepeatedFailures'],
    [{ browserWorkerTaskTimeoutMs: 9_999 }, 'browserWorkerTaskTimeoutMs'],
    [{ browserParentMaxDelegationsPerTurn: 0 }, 'browserParentMaxDelegationsPerTurn'],
    [{ browserParentMaxUnsuccessfulDelegationsPerTurn: 17 }, 'browserParentMaxUnsuccessfulDelegationsPerTurn'],
  ] as const)('rejects an out-of-range deterministic Worker guard: %s', (overrides, field) => {
    expect(() => resolveConfig(config(overrides))).toThrow(`${field} must be an integer between`)
  })
})
