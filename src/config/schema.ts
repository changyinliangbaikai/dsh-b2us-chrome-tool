import Schema from '@deepseek-ai/schemastery'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

export interface Config {
  host: string
  port: number
  authToken: string
  allowedExtensionIds: string[]
  requestTimeoutMs: number
  heartbeatMs: number
  maxPendingRequests: number
  maxSessions: number
  maxMessageBytes: number
  artifactDir: string
  artifactMaxBytes: number
  artifactTtlHours: number
  chromeExecutablePath?: string
  extensionInstallDir?: string
  openChromeOnInstall?: boolean
  browserWorkerLlmProvider?: string
  browserWorkerModel?: string
  browserWorkerMaxOutputTokens?: number
  browserWorkerSoftTokenLimit?: number
  browserWorkerHardTokenLimit?: number
  browserWorkerMaxRollovers?: number
  browserWorkerMaxSteps?: number
  browserWorkerMaxToolCalls?: number
  browserWorkerMaxNoProgressActions?: number
  browserWorkerMaxRepeatedFailures?: number
  browserWorkerTaskTimeoutMs?: number
  browserParentMaxDelegationsPerTurn?: number
  browserParentMaxUnsuccessfulDelegationsPerTurn?: number
  browserWorkerActionHistoryLimit?: number
  browserWorkerResultMaxBytes?: number
  browserWorkerMaxObservationElements?: number
  browserWorkerMaxObservationTextChars?: number
  browserWorkerMaxExtractionChars?: number
  browserWorkerMaxNetworkEntries?: number
  browserWorkerMaxNetworkPreviewChars?: number
}

export const Config: Schema<Config> = Schema.object({
  host: Schema.string()
    .default('127.0.0.1')
    .description('Loopback address used by the local WebSocket bridge.'),
  port: Schema.natural()
    .min(1)
    .max(65535)
    .default(17321)
    .description('Loopback WebSocket port.'),
  authToken: Schema.string()
    .default('')
    .description('Shared token. DSH_AUTO_CHROME_TOKEN is used when this is empty.'),
  allowedExtensionIds: Schema.array(Schema.string())
    .default([])
    .description('Optional allowlist of Chrome extension IDs.'),
  requestTimeoutMs: Schema.natural()
    .min(250)
    .max(300000)
    .default(30000),
  heartbeatMs: Schema.natural()
    .min(1000)
    .max(60000)
    .default(15000),
  maxPendingRequests: Schema.natural()
    .min(1)
    .max(1024)
    .default(64),
  maxSessions: Schema.natural()
    .min(1)
    .max(16)
    .default(4),
  maxMessageBytes: Schema.natural()
    .min(1024)
    .max(64 * 1024 * 1024)
    .default(8 * 1024 * 1024),
  artifactDir: Schema.string()
    .default('.dsh-auto-chrome/artifacts')
    .description('Directory used for screenshots and captured response bodies.'),
  artifactMaxBytes: Schema.natural()
    .min(1024 * 1024)
    .max(10 * 1024 * 1024 * 1024)
    .default(256 * 1024 * 1024)
    .description('Maximum total bytes retained for browser artifacts.'),
  artifactTtlHours: Schema.natural()
    .min(1)
    .max(720)
    .default(24)
    .description('Maximum artifact age before automatic cleanup.'),
  chromeExecutablePath: Schema.string()
    .default('')
    .description('Optional absolute Google Chrome executable path; auto-detected when empty.'),
  extensionInstallDir: Schema.string()
    .default('')
    .description('Stable directory used for the prepared unpacked extension; a user-local directory is used when empty.'),
  openChromeOnInstall: Schema.boolean()
    .default(true)
    .description('Open chrome://extensions after the approved extension preparation step.'),
  browserWorkerLlmProvider: Schema.string()
    .default('')
    .description('Optional LLM provider override for the isolated Browser Worker.'),
  browserWorkerModel: Schema.string()
    .default('')
    .description('Optional model override for the isolated Browser Worker.'),
  browserWorkerMaxOutputTokens: Schema.natural().min(256).max(32768).default(4096),
  browserWorkerSoftTokenLimit: Schema.natural().min(4096).max(1_000_000).default(96_000),
  browserWorkerHardTokenLimit: Schema.natural().min(8192).max(1_000_000).default(128_000),
  browserWorkerMaxRollovers: Schema.natural().max(32).default(4),
  browserWorkerMaxSteps: Schema.natural().min(4).max(512).default(32),
  browserWorkerMaxToolCalls: Schema.natural().min(4).max(1024).default(40),
  browserWorkerMaxNoProgressActions: Schema.natural().min(2).max(128).default(8),
  browserWorkerMaxRepeatedFailures: Schema.natural().min(1).max(20).default(3),
  browserWorkerTaskTimeoutMs: Schema.natural().min(10_000).max(900_000).default(180_000),
  browserParentMaxDelegationsPerTurn: Schema.natural().min(1).max(64).default(8)
    .description('Maximum Browser Worker delegations allowed from one parent Agent turn.'),
  browserParentMaxUnsuccessfulDelegationsPerTurn: Schema.natural().min(1).max(16).default(2)
    .description('Blocked or failed Browser Worker outcomes allowed before the parent-turn browser circuit opens.'),
  browserWorkerActionHistoryLimit: Schema.natural().min(1).max(256).default(32),
  browserWorkerResultMaxBytes: Schema.natural().min(1024).max(32768).default(8192),
  browserWorkerMaxObservationElements: Schema.natural().min(1).max(1000).default(200),
  browserWorkerMaxObservationTextChars: Schema.natural().max(100_000).default(24_000),
  browserWorkerMaxExtractionChars: Schema.natural().min(1).max(100_000).default(24_000),
  browserWorkerMaxNetworkEntries: Schema.natural().min(1).max(500).default(100),
  browserWorkerMaxNetworkPreviewChars: Schema.natural().max(100_000).default(16_000),
})

export interface ResolvedConfig extends Omit<
  Config,
  | 'chromeExecutablePath'
  | 'extensionInstallDir'
  | 'openChromeOnInstall'
  | 'browserWorkerLlmProvider'
  | 'browserWorkerModel'
  | 'browserWorkerMaxOutputTokens'
  | 'browserWorkerSoftTokenLimit'
  | 'browserWorkerHardTokenLimit'
  | 'browserWorkerMaxRollovers'
  | 'browserWorkerMaxSteps'
  | 'browserWorkerMaxToolCalls'
  | 'browserWorkerMaxNoProgressActions'
  | 'browserWorkerMaxRepeatedFailures'
  | 'browserWorkerTaskTimeoutMs'
  | 'browserParentMaxDelegationsPerTurn'
  | 'browserParentMaxUnsuccessfulDelegationsPerTurn'
  | 'browserWorkerActionHistoryLimit'
  | 'browserWorkerResultMaxBytes'
  | 'browserWorkerMaxObservationElements'
  | 'browserWorkerMaxObservationTextChars'
  | 'browserWorkerMaxExtractionChars'
  | 'browserWorkerMaxNetworkEntries'
  | 'browserWorkerMaxNetworkPreviewChars'
> {
  enabled: boolean
  disabledReason?: string
  chromeExecutablePath: string
  extensionInstallDir: string
  openChromeOnInstall: boolean
  browserWorkerLlmProvider: string
  browserWorkerModel: string
  browserWorkerMaxOutputTokens: number
  browserWorkerSoftTokenLimit: number
  browserWorkerHardTokenLimit: number
  browserWorkerMaxRollovers: number
  browserWorkerMaxSteps: number
  browserWorkerMaxToolCalls: number
  browserWorkerMaxNoProgressActions: number
  browserWorkerMaxRepeatedFailures: number
  browserWorkerTaskTimeoutMs: number
  browserParentMaxDelegationsPerTurn: number
  browserParentMaxUnsuccessfulDelegationsPerTurn: number
  browserWorkerActionHistoryLimit: number
  browserWorkerResultMaxBytes: number
  browserWorkerMaxObservationElements: number
  browserWorkerMaxObservationTextChars: number
  browserWorkerMaxExtractionChars: number
  browserWorkerMaxNetworkEntries: number
  browserWorkerMaxNetworkPreviewChars: number
}

export function resolveConfig(config: Config): ResolvedConfig {
  assertLoopbackHost(config.host)
  assertExtensionIds(config.allowedExtensionIds)
  const authToken = config.authToken.trim()
    || process.env.DSH_AUTO_CHROME_TOKEN?.trim()
    || ''
  const browserWorker = resolveBrowserWorkerConfig(config)

  return {
    ...config,
    authToken,
    chromeExecutablePath: config.chromeExecutablePath?.trim() ?? '',
    extensionInstallDir: resolve(
      config.extensionInstallDir?.trim()
      || join(homedir(), '.dsh-auto-chrome-tool', 'extension'),
    ),
    openChromeOnInstall: config.openChromeOnInstall ?? true,
    ...browserWorker,
    enabled: authToken.length >= 16,
    ...(
      authToken.length >= 16
        ? {}
        : { disabledReason: 'Set authToken or DSH_AUTO_CHROME_TOKEN to at least 16 characters.' }
    ),
  }
}

function resolveBrowserWorkerConfig(config: Config): Pick<ResolvedConfig,
  | 'browserWorkerLlmProvider'
  | 'browserWorkerModel'
  | 'browserWorkerMaxOutputTokens'
  | 'browserWorkerSoftTokenLimit'
  | 'browserWorkerHardTokenLimit'
  | 'browserWorkerMaxRollovers'
  | 'browserWorkerMaxSteps'
  | 'browserWorkerMaxToolCalls'
  | 'browserWorkerMaxNoProgressActions'
  | 'browserWorkerMaxRepeatedFailures'
  | 'browserWorkerTaskTimeoutMs'
  | 'browserParentMaxDelegationsPerTurn'
  | 'browserParentMaxUnsuccessfulDelegationsPerTurn'
  | 'browserWorkerActionHistoryLimit'
  | 'browserWorkerResultMaxBytes'
  | 'browserWorkerMaxObservationElements'
  | 'browserWorkerMaxObservationTextChars'
  | 'browserWorkerMaxExtractionChars'
  | 'browserWorkerMaxNetworkEntries'
  | 'browserWorkerMaxNetworkPreviewChars'
> {
  const browserWorkerLlmProvider = config.browserWorkerLlmProvider?.trim() ?? ''
  const browserWorkerModel = config.browserWorkerModel?.trim() ?? ''
  if ((browserWorkerLlmProvider.length === 0) !== (browserWorkerModel.length === 0)) {
    throw new Error('browserWorkerLlmProvider and browserWorkerModel must be set together.')
  }
  const soft = boundedInteger(
    config.browserWorkerSoftTokenLimit, 96_000, 4096, 1_000_000,
    'browserWorkerSoftTokenLimit',
  )
  const hard = boundedInteger(
    config.browserWorkerHardTokenLimit, 128_000, 8192, 1_000_000,
    'browserWorkerHardTokenLimit',
  )
  if (hard <= soft) {
    throw new Error('browserWorkerHardTokenLimit must be greater than browserWorkerSoftTokenLimit.')
  }
  return {
    browserWorkerLlmProvider,
    browserWorkerModel,
    browserWorkerMaxOutputTokens: boundedInteger(config.browserWorkerMaxOutputTokens, 4096, 256, 32768, 'browserWorkerMaxOutputTokens'),
    browserWorkerSoftTokenLimit: soft,
    browserWorkerHardTokenLimit: hard,
    browserWorkerMaxRollovers: boundedInteger(config.browserWorkerMaxRollovers, 4, 0, 32, 'browserWorkerMaxRollovers'),
    browserWorkerMaxSteps: boundedInteger(config.browserWorkerMaxSteps, 32, 4, 512, 'browserWorkerMaxSteps'),
    browserWorkerMaxToolCalls: boundedInteger(config.browserWorkerMaxToolCalls, 40, 4, 1024, 'browserWorkerMaxToolCalls'),
    browserWorkerMaxNoProgressActions: boundedInteger(config.browserWorkerMaxNoProgressActions, 8, 2, 128, 'browserWorkerMaxNoProgressActions'),
    browserWorkerMaxRepeatedFailures: boundedInteger(config.browserWorkerMaxRepeatedFailures, 3, 1, 20, 'browserWorkerMaxRepeatedFailures'),
    browserWorkerTaskTimeoutMs: boundedInteger(config.browserWorkerTaskTimeoutMs, 180_000, 10_000, 900_000, 'browserWorkerTaskTimeoutMs'),
    browserParentMaxDelegationsPerTurn: boundedInteger(config.browserParentMaxDelegationsPerTurn, 8, 1, 64, 'browserParentMaxDelegationsPerTurn'),
    browserParentMaxUnsuccessfulDelegationsPerTurn: boundedInteger(config.browserParentMaxUnsuccessfulDelegationsPerTurn, 2, 1, 16, 'browserParentMaxUnsuccessfulDelegationsPerTurn'),
    browserWorkerActionHistoryLimit: boundedInteger(config.browserWorkerActionHistoryLimit, 32, 1, 256, 'browserWorkerActionHistoryLimit'),
    browserWorkerResultMaxBytes: boundedInteger(config.browserWorkerResultMaxBytes, 8192, 1024, 32768, 'browserWorkerResultMaxBytes'),
    browserWorkerMaxObservationElements: boundedInteger(config.browserWorkerMaxObservationElements, 200, 1, 1000, 'browserWorkerMaxObservationElements'),
    browserWorkerMaxObservationTextChars: boundedInteger(config.browserWorkerMaxObservationTextChars, 24_000, 0, 100_000, 'browserWorkerMaxObservationTextChars'),
    browserWorkerMaxExtractionChars: boundedInteger(config.browserWorkerMaxExtractionChars, 24_000, 1, 100_000, 'browserWorkerMaxExtractionChars'),
    browserWorkerMaxNetworkEntries: boundedInteger(config.browserWorkerMaxNetworkEntries, 100, 1, 500, 'browserWorkerMaxNetworkEntries'),
    browserWorkerMaxNetworkPreviewChars: boundedInteger(config.browserWorkerMaxNetworkPreviewChars, 16_000, 0, 100_000, 'browserWorkerMaxNetworkPreviewChars'),
  }
}

function boundedInteger(
  value: number | undefined,
  fallback: number,
  min: number,
  max: number,
  name: string,
): number {
  const resolved = value ?? fallback
  if (!Number.isSafeInteger(resolved) || resolved < min || resolved > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}.`)
  }
  return resolved
}

function assertExtensionIds(extensionIds: readonly string[]): void {
  const invalid = extensionIds.find(id => !/^[a-p]{32}$/.test(id))
  if (invalid) {
    throw new Error(`allowedExtensionIds contains an invalid Chrome extension ID: ${invalid}`)
  }
}

function assertLoopbackHost(host: string): void {
  const allowed = new Set(['127.0.0.1', '::1', 'localhost'])
  if (!allowed.has(host)) {
    throw new Error(`Bridge host must be loopback-only; received ${host}`)
  }
}
