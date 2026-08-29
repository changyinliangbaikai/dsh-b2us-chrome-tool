export const BROWSER_DELEGATE_TOOL = 'browser_delegate_task'
export const BROWSER_ARTIFACT_DELIVER_TOOL = 'browser_artifact_deliver'
export const BROWSER_WORKER_PROVIDER = 'dsh-auto-chrome-worker'

export const LOW_LEVEL_BROWSER_TOOL_NAMES = [
  'browser_tabs_list',
  'browser_tabs_open',
  'browser_tabs_navigate',
  'browser_tabs_close',
  'browser_page_observe',
  'browser_page_find',
  'browser_page_wait',
  'browser_page_extract',
  'browser_page_locator',
  'browser_page_click',
  'browser_page_click_named',
  'browser_page_type',
  'browser_page_select',
  'browser_page_scroll',
  'browser_page_screenshot',
  'browser_network_start',
  'browser_network_stop',
  'browser_network_list',
  'browser_network_body',
] as const

export const BROWSER_WORKER_TOOL_NAMES = [
  'browser_status',
  ...LOW_LEVEL_BROWSER_TOOL_NAMES,
] as const

export const MAIN_BROWSER_TOOL_NAMES = [
  'browser_status',
  'browser_extension_status',
  'browser_extension_install',
  BROWSER_DELEGATE_TOOL,
  BROWSER_ARTIFACT_DELIVER_TOOL,
] as const

const LOW_LEVEL_SET: ReadonlySet<string> = new Set(LOW_LEVEL_BROWSER_TOOL_NAMES)

export function isLowLevelBrowserTool(name: string): boolean {
  return LOW_LEVEL_SET.has(name)
}
