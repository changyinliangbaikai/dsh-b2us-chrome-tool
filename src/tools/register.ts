import type { Context } from '@deepseek-ai/cordis'
import type { BrowserService } from '../services/browser-service.js'
import { createNetworkTools } from './network.js'
import { createPageActionTools } from './page-actions.js'
import { createPageObservationTools } from './page-observation.js'
import { createPageLocatorTool } from './page-locator.js'
import { createStatusTool } from './status.js'
import { createTabTools } from './tabs.js'
import { createSetupTools } from './setup.js'
import type { ChromeSetupService } from '../services/chrome-setup-service.js'
import type { ResolvedConfig } from '../config/schema.js'
import { createDelegateTool, type BrowserTaskRunner } from './delegate.js'
import { createArtifactDeliveryTool } from './artifact-delivery.js'
import type { ArtifactDeliveryCoordinator } from '../services/artifact-delivery.js'

export function registerBrowserTools(
  ctx: Context,
  service: BrowserService,
  setup: ChromeSetupService,
  isConnected: () => boolean,
  runner: BrowserTaskRunner,
  delivery: ArtifactDeliveryCoordinator,
  config: Pick<ResolvedConfig,
    | 'browserWorkerMaxObservationElements'
    | 'browserWorkerMaxObservationTextChars'
    | 'browserWorkerMaxExtractionChars'
    | 'browserWorkerMaxNetworkEntries'
  >,
): void {
  const tools = [
    createStatusTool(service),
    ...createSetupTools(setup, isConnected),
    createDelegateTool(runner),
    createArtifactDeliveryTool(delivery),
    ...createTabTools(service),
    ...createPageObservationTools(service, {
      maxElements: config.browserWorkerMaxObservationElements,
      maxTextChars: config.browserWorkerMaxObservationTextChars,
      maxExtractionChars: config.browserWorkerMaxExtractionChars,
    }),
    createPageLocatorTool(service),
    ...createPageActionTools(service),
    ...createNetworkTools(service, { maxEntries: config.browserWorkerMaxNetworkEntries }),
  ]
  for (const tool of tools) ctx.tools.register(tool)
}
