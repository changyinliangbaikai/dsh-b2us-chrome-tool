import type { ExtensionBundleInstaller, ExtensionInstallResult } from '../setup/extension-installer.js'
import { ExtensionInstallError } from '../setup/extension-installer.js'
import { isChromePlatform, locateChrome } from '../setup/chrome-locator.js'
import type { ChromeInstallation, ChromeSetupResult, ChromeSetupStatus } from '../setup/types.js'
import { openChromeExtensions } from '../setup/chrome-launcher.js'

export interface ChromeSetupOptions {
  preferredChromePath: string
  openChromeOnInstall: boolean
  platform: NodeJS.Platform
}

export interface ChromeSetupDependencies {
  locate(preferredPath: string): Promise<ChromeInstallation | undefined>
  open(executablePath: string): Promise<void>
}

const defaultDependencies: ChromeSetupDependencies = {
  locate: preferredPath => locateChrome(preferredPath),
  open: executablePath => openChromeExtensions(executablePath),
}

/** Owns startup Chrome detection and the user-approved local extension preparation. */
export class ChromeSetupService {
  private chrome: ChromeInstallation | undefined
  private initialized = false
  private cachedStatus: ChromeSetupStatus | undefined

  constructor(
    private readonly installer: ExtensionBundleInstaller,
    private readonly options: ChromeSetupOptions,
    private readonly dependencies: ChromeSetupDependencies = defaultDependencies,
  ) {}

  async initialize(signal: AbortSignal = new AbortController().signal): Promise<ChromeSetupStatus> {
    return this.refresh(false, signal)
  }

  async refresh(connected: boolean, signal: AbortSignal): Promise<ChromeSetupStatus> {
    throwIfAborted(signal)
    this.chrome = isChromePlatform(this.options.platform)
      ? await this.dependencies.locate(this.options.preferredChromePath)
      : undefined
    throwIfAborted(signal)
    this.initialized = true
    const status = await this.inspectStatus(connected)
    this.cachedStatus = status
    return status
  }

  async statusAsync(connected: boolean, signal: AbortSignal): Promise<ChromeSetupStatus> {
    return this.refresh(connected, signal)
  }

  status(connected: boolean): ChromeSetupStatus {
    if (!this.initialized) {
      throw new ExtensionInstallError('SETUP_NOT_INITIALIZED', 'Chrome setup service is not initialized.')
    }
    if (connected) {
      return this.baseStatus(
        'connected',
        'An authenticated Chrome extension session is connected.',
        true,
        false,
      )
    }
    if (!isChromePlatform(this.options.platform)) {
      return this.baseStatus(
        'platform-unsupported',
        `Chrome setup is not supported on ${this.options.platform}.`,
        false,
        false,
      )
    }
    if (!this.chrome) {
      return this.baseStatus(
        'chrome-missing',
        'Google Chrome was not found. Install Chrome before using this plugin.',
        false,
        false,
      )
    }
    if (this.cachedStatus) return this.cachedStatus
    throw new ExtensionInstallError(
      'SETUP_INSPECTION_REQUIRED',
      'Use statusAsync() when no extension session is connected.',
    )
  }

  async inspectStatus(connected: boolean): Promise<ChromeSetupStatus> {
    const base = this.statusIfTerminal(connected)
    if (base) return base
    const inspection = await this.installer.inspect()
    if (inspection.state === 'missing') {
      return this.withInspection(
        'install-required',
        'Chrome is installed, but the extension bundle has not been prepared.',
        true,
        inspection.extensionVersion,
      )
    }
    if (inspection.state === 'update-required') {
      return this.withInspection(
        'update-required',
        'A newer packaged extension is ready to be prepared.',
        true,
        inspection.extensionVersion,
      )
    }
    if (inspection.state === 'prepared') {
      return this.withInspection(
        'prepared-not-connected',
        'The extension bundle is prepared but no authenticated Chrome session is connected.',
        true,
        inspection.extensionVersion,
      )
    }
    return this.withInspection(
      'blocked',
      inspection.state === 'tampered'
        ? 'The prepared extension directory was modified; automatic replacement is blocked.'
        : 'The configured extension directory is not owned by this plugin; automatic replacement is blocked.',
      false,
      inspection.extensionVersion,
    )
  }

  async currentStatus(connected: boolean, signal: AbortSignal): Promise<ChromeSetupStatus> {
    return this.refresh(connected, signal)
  }

  async install(connected: boolean, signal: AbortSignal): Promise<ChromeSetupResult> {
    await this.refresh(connected, signal)
    if (!isChromePlatform(this.options.platform) || !this.chrome) {
      throw new ExtensionInstallError(
        'CHROME_NOT_FOUND',
        'Google Chrome was not found on a supported desktop platform.',
      )
    }
    const installed = await this.installer.install(signal)
    const launch = await this.launchChrome()
    const status = await this.resultStatus(connected, installed)
    this.cachedStatus = status
    return {
      ...status,
      changed: installed.changed,
      openedChrome: launch.opened,
      instructions: [
        'In chrome://extensions, enable Developer mode.',
        `Choose Load unpacked and select: ${installed.installPath}`,
        'Open the extension popup, enter the same bridge token, and choose Connect DSH.',
      ],
      ...(launch.error ? { launchError: launch.error } : {}),
    }
  }

  private statusIfTerminal(connected: boolean): ChromeSetupStatus | undefined {
    if (connected) return this.baseStatus(
      'connected',
      'An authenticated Chrome extension session is connected.',
      true,
      false,
    )
    if (!isChromePlatform(this.options.platform)) {
      return this.baseStatus(
        'platform-unsupported',
        `Chrome setup is not supported on ${this.options.platform}.`,
        false,
        false,
      )
    }
    if (!this.chrome) return this.baseStatus(
      'chrome-missing',
      'Google Chrome was not found. Install Chrome before using this plugin.',
      false,
      false,
    )
    return undefined
  }

  private async resultStatus(
    connected: boolean,
    installed: ExtensionInstallResult,
  ): Promise<ChromeSetupStatus> {
    if (connected) return this.status(true)
    return this.withInspection(
      'prepared-not-connected',
      'The extension bundle is prepared. Chrome still requires its own Load unpacked confirmation.',
      true,
      installed.extensionVersion,
    )
  }

  private async launchChrome(): Promise<{ opened: boolean; error?: string }> {
    if (!this.options.openChromeOnInstall) return { opened: false }
    try {
      await this.dependencies.open((this.chrome as ChromeInstallation).executablePath)
      return { opened: true }
    } catch (error) {
      return { opened: false, error: error instanceof Error ? error.message : String(error) }
    }
  }

  private withInspection(
    state: ChromeSetupStatus['state'],
    message: string,
    canPrepare: boolean,
    extensionVersion: string,
  ): ChromeSetupStatus {
    return {
      state,
      message,
      canPrepare,
      chromeConfirmationRequired: true,
      installPath: this.installer.installDir,
      extensionVersion,
      chrome: this.chrome as ChromeInstallation,
    }
  }

  private baseStatus(
    state: ChromeSetupStatus['state'],
    message: string,
    canPrepare: boolean,
    chromeConfirmationRequired: boolean,
  ): ChromeSetupStatus {
    return {
      state,
      message,
      canPrepare,
      chromeConfirmationRequired,
      installPath: this.installer.installDir,
      extensionVersion: 'unknown',
      ...(this.chrome ? { chrome: this.chrome } : {}),
    }
  }
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw new DOMException('Chrome setup status check was cancelled.', 'AbortError')
}
