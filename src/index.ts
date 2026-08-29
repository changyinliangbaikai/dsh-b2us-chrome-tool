import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import * as SubagentSpawn from '@deepseek-ai/dsh-subagent-spawn-in-process'
import { fileURLToPath } from 'node:url'
import { registerBrowserWorkerContext } from './browser-worker/context-controller.js'
import { BrowserWorkerManager } from './browser-worker/manager.js'
import {
  registerBrowserDelegationGuidance,
  registerBrowserWorkerPromptFilter,
} from './browser-worker/prompt-filter.js'
import { BrowserTaskStateStore } from './browser-worker/state-store.js'
import { BROWSER_WORKER_PROVIDER } from './browser-worker/tool-catalog.js'
import { registerBrowserToolIsolation } from './browser-worker/tool-isolation.js'
import { WebSocketBridge } from './bridge/websocket-bridge.js'
import { Config, resolveConfig, type Config as PluginConfig } from './config/schema.js'
import { ArtifactStore } from './services/artifact-store.js'
import { ArtifactDeliveryCoordinator } from './services/artifact-delivery.js'
import { BrowserService } from './services/browser-service.js'
import { LocatorStore } from './services/locator-store.js'
import { ChromeSetupService } from './services/chrome-setup-service.js'
import { ExtensionDownloadArchive } from './settings/extension-archive.js'
import { createChromeSettingsRoutes } from './settings/web-routes.js'
import {
  logStartupStatus,
  registerSetupApprovalGate,
  registerStartupNotice,
} from './setup/dsh-integration.js'
import { ExtensionBundleInstaller } from './setup/extension-installer.js'
import { registerBrowserTools } from './tools/register.js'

export const name = 'dsh-auto-chrome-tool'
export const inject = ['tools', 'agents', 'subagents', 'tokenMeter']
export { Config }
export type { PluginConfig }

/** Start the loopback bridge and register all model-facing browser tools. */
export async function apply(ctx: Context, config: PluginConfig): Promise<void> {
  const resolved = resolveConfig(config)
  await ctx.plugin(SubagentSpawn, { providerName: BROWSER_WORKER_PROVIDER })
  const bridge = new WebSocketBridge(resolved)

  await ctx.effect(async () => {
    await bridge.start()
    return async () => bridge.stop()
  }, 'dsh-auto-chrome-tool:websocket-bridge')

  const artifacts = new ArtifactStore(resolved.artifactDir, {
    maxBytes: resolved.artifactMaxBytes,
    ttlMs: resolved.artifactTtlHours * 60 * 60 * 1_000,
    networkBodyPreviewChars: resolved.browserWorkerMaxNetworkPreviewChars,
  })
  const extensionSourceDir = fileURLToPath(new URL('../extension/dist/', import.meta.url))
  const delivery = new ArtifactDeliveryCoordinator(artifacts)
  const installer = new ExtensionBundleInstaller(
    extensionSourceDir,
    resolved.extensionInstallDir,
  )
  const setup = new ChromeSetupService(installer, {
    preferredChromePath: resolved.chromeExecutablePath,
    openChromeOnInstall: resolved.openChromeOnInstall,
    platform: process.platform,
  })
  const startup = await setup.initialize()
  const isConnected = () => bridge.status().sessions.length > 0
  const extensionArchive = new ExtensionDownloadArchive(extensionSourceDir)
  ctx.inject(['webServer'], (webCtx) => {
    const routes = createChromeSettingsRoutes({
      pairing: {
        enabled: resolved.enabled,
        host: resolved.host,
        port: resolved.port,
        ...(resolved.enabled ? { token: resolved.authToken } : {}),
      },
      getBridgeStatus: () => bridge.status(),
      getSetupStatus: signal => setup.currentStatus(isConnected(), signal),
      getExtensionArchive: () => extensionArchive.get(),
    })
    for (const route of routes) {
      webCtx.effect(
        () => webCtx.webServer.register(route),
        `dsh-auto-chrome-tool:settings-route:${route.path}`,
      )
    }
  })
  const states = new BrowserTaskStateStore(resolved.browserWorkerActionHistoryLimit)
  const locators = new LocatorStore()
  const manager = new BrowserWorkerManager(ctx, resolved, states, artifacts, locators)

  ctx.effect(() => async () => manager.dispose(), 'dsh-auto-chrome-tool:browser-worker-manager')
  registerBrowserTools(
    ctx,
    new BrowserService(bridge, artifacts, locators),
    setup,
    isConnected,
    manager,
    delivery,
    resolved,
  )
  registerBrowserToolIsolation(ctx)
  registerBrowserDelegationGuidance(ctx)
  registerBrowserWorkerPromptFilter(ctx)
  registerBrowserWorkerContext(ctx, states, resolved)
  registerSetupApprovalGate(ctx, setup, isConnected)
  registerStartupNotice(ctx, setup, isConnected)

  logStartupStatus(ctx.logger(name), startup)
}
