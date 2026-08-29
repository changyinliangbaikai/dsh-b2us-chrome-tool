export type ChromePlatform = 'darwin' | 'linux' | 'win32'
export type ChromeChannel = 'stable' | 'beta' | 'dev' | 'canary'

export interface ChromeInstallation {
  platform: ChromePlatform
  channel: ChromeChannel
  executablePath: string
  source: 'configured' | 'known-path' | 'path'
}

export type ExtensionInspectionState =
  | 'missing'
  | 'prepared'
  | 'update-required'
  | 'unowned'
  | 'tampered'

export interface ExtensionInspection {
  state: ExtensionInspectionState
  bundleHash: string
  extensionVersion: string
  installPath: string
}

export type ChromeSetupState =
  | 'chrome-missing'
  | 'platform-unsupported'
  | 'install-required'
  | 'update-required'
  | 'prepared-not-connected'
  | 'connected'
  | 'blocked'

export interface ChromeSetupStatus {
  state: ChromeSetupState
  message: string
  canPrepare: boolean
  chromeConfirmationRequired: boolean
  installPath: string
  extensionVersion: string
  chrome?: ChromeInstallation
}

export interface ChromeSetupResult extends ChromeSetupStatus {
  changed: boolean
  openedChrome: boolean
  instructions: string[]
  launchError?: string
}
