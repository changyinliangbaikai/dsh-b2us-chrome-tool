import type { JsonValue } from '../domain/json.js'

export const BROWSER_ACTIONS = [
  'tabs.list',
  'tabs.open',
  'tabs.navigate',
  'tabs.close',
  'page.observe',
  'page.find',
  'page.locator',
  'page.click',
  'page.clickNamed',
  'page.type',
  'page.select',
  'page.scroll',
  'page.wait',
  'page.extract',
  'page.screenshot',
  'network.start',
  'network.stop',
  'network.list',
  'network.body',
] as const

export type BrowserAction = typeof BROWSER_ACTIONS[number]

export interface BrowserCommand {
  action: BrowserAction
  payload: { [key: string]: JsonValue }
}

export function isBrowserAction(value: unknown): value is BrowserAction {
  return typeof value === 'string'
    && (BROWSER_ACTIONS as readonly string[]).includes(value)
}
