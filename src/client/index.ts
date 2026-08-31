/** Browser half: a Chrome installation tab in the standard Plugins settings section. */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-slots'
import type { ChromeSettingsSnapshot } from '../settings/types.js'
import {
  CHROME_EXTENSION_DOWNLOAD_ROUTE,
  CHROME_SETTINGS_STATUS_ROUTE,
} from '../settings/routes.js'
import { ChromeSettingsPage, type ChromeSettingsPageInjected } from './ChromeSettingsPage.js'
import { en, zh, type ChromeSettingsLocaleKey } from './locales.js'
import { parseChromeSettingsSnapshot } from './status-response.js'
import styles from './styles.css?inline'

export type { ChromeSettingsPageInjected, ChromeSettingsPageProps } from './ChromeSettingsPage.js'
export type { ChromeSettingsLocaleKey } from './locales.js'
export { parseChromeSettingsSnapshot } from './status-response.js'

export const NS = 'settings.autoChrome'
export const inject = ['slots', 'locale']

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    'settings.autoChrome': ChromeSettingsLocaleKey
  }
}

function installStyles(): () => void {
  if (typeof document === 'undefined') return () => {}
  const previous = document.querySelector('style[data-plugin-css="dsh-auto-chrome-tool"]')
  if (previous !== null) return () => {}
  const tag = document.createElement('style')
  tag.dataset.pluginCss = 'dsh-auto-chrome-tool'
  tag.textContent = styles
  document.head.appendChild(tag)
  return () => { tag.remove() }
}

async function loadStatus(signal: AbortSignal): Promise<ChromeSettingsSnapshot> {
  const response = await fetch(CHROME_SETTINGS_STATUS_ROUTE, {
    method: 'GET',
    headers: { accept: 'application/json' },
    credentials: 'same-origin',
    signal,
  })
  if (!response.ok) throw new Error(`Chrome status request failed with HTTP ${String(response.status)}.`)
  return parseChromeSettingsSnapshot(await response.json())
}

async function copyText(value: string): Promise<void> {
  if (typeof navigator === 'undefined' || navigator.clipboard === undefined) {
    throw new Error('Clipboard access is unavailable.')
  }
  await navigator.clipboard.writeText(value)
}

/** Contribute the localized page without importing Host runtime values. */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'auto-chrome: dictionaries')
  ctx.effect(installStyles, 'auto-chrome: styles')
  const t = ctx.locale.bind(NS)
  const injected = (): ChromeSettingsPageInjected => ({
    downloadUrl: CHROME_EXTENSION_DOWNLOAD_ROUTE,
    loadStatus,
    copyText,
  })
  ctx.slots.inject('settings.plugins.tab', () => ctx.slots.register({
    name: 'settings.plugins.tab',
    id: 'auto-chrome',
    order: 35,
    label: () => t('tab'),
    locale: NS,
    inject: injected,
  }, ChromeSettingsPage))
}
