import type { BridgeStatus } from '../bridge/transport.js'
import type { ChromeSetupStatus } from '../setup/types.js'

/** Browser-safe pairing values shown only by the loopback settings surface. */
export interface ChromePairingConfiguration {
  enabled: boolean
  host: string
  port: number
  token?: string
}

/** Complete read-only snapshot rendered by Settings > Plugins > Chrome. */
export interface ChromeSettingsSnapshot {
  setup: ChromeSetupStatus
  bridge: BridgeStatus
  pairing: ChromePairingConfiguration
}

/** Generated downloadable extension archive. */
export interface ExtensionArchivePayload {
  bytes: Uint8Array
  filename: string
}
