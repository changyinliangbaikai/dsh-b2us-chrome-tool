import { createHash } from 'node:crypto'
import type { ToolExecution, ToolExecutionResult } from '@deepseek-ai/dsh-tools'

export interface BrowserCurrentPage {
  tabId?: number
  url?: string
  title?: string
}

interface CurrentPageState {
  currentPage?: BrowserCurrentPage
}

export function updateCurrentPage(
  state: CurrentPageState,
  exec: Readonly<ToolExecution>,
  value: unknown,
): boolean {
  const result = record(value)
  const source = record(result?.tab) ?? result
  const args = record(exec.arguments)
  const tabId = numberValue(source?.id) ?? numberValue(source?.tabId) ?? numberValue(args?.tabId)
  const url = stringValue(source?.url) ?? (
    exec.name === 'browser_tabs_open' || exec.name === 'browser_tabs_navigate'
      ? stringValue(args?.url)
      : undefined
  )
  const title = stringValue(source?.title)
  if (tabId === undefined && url === undefined && title === undefined) return false
  const previous = state.currentPage
  const next = {
    ...previous,
    ...(tabId === undefined ? {} : { tabId }),
    ...(url === undefined ? {} : { url: url.slice(0, 2048) }),
    ...(title === undefined ? {} : { title: title.slice(0, 300) }),
  }
  state.currentPage = next
  return previous?.tabId !== next.tabId
    || previous?.url !== next.url
    || previous?.title !== next.title
}

export function successAction(exec: Readonly<ToolExecution>): string {
  if (exec.name === 'browser_page_type') {
    const text = stringValue(record(exec.arguments)?.text) ?? ''
    return `Typed ${Array.from(text).length} characters into a field.`
  }
  const labels: Record<string, string> = {
    browser_status: 'Checked the browser connection.',
    browser_tabs_list: 'Listed browser tabs.',
    browser_tabs_open: 'Opened a browser tab.',
    browser_tabs_navigate: 'Navigated a browser tab.',
    browser_tabs_close: 'Closed a browser tab.',
    browser_page_observe: 'Observed bounded page semantics.',
    browser_page_find: 'Searched page semantics.',
    browser_page_locator: 'Captured one verified page locator.',
    browser_page_wait: 'Waited for a page condition.',
    browser_page_extract: 'Extracted bounded page data.',
    browser_page_click: 'Clicked a page element.',
    browser_page_click_named: 'Found and clicked one exactly named page element.',
    browser_page_select: 'Selected a page option.',
    browser_page_scroll: 'Scrolled the page.',
    browser_page_screenshot: 'Captured a page screenshot artifact.',
    browser_network_start: 'Started bounded network capture.',
    browser_network_stop: 'Stopped network capture.',
    browser_network_list: 'Listed bounded network records.',
    browser_network_body: 'Read a bounded network body preview.',
  }
  return labels[exec.name] ?? 'Completed a Browser Worker action.'
}

export function failureAction(
  name: string,
  code: string | undefined,
  repeats: number,
): string {
  const label = name.startsWith('browser_') ? 'Browser action' : 'Worker action'
  if (code === undefined) return `${label} failed.`
  return `${label} failed (${code}; repeated ${repeats}x).`
}

export function failureCode(result: Readonly<ToolExecutionResult>): string {
  const candidate = result.isError ? result.error?.info?.code : undefined
  if (typeof candidate !== 'string' || candidate.length === 0) return 'UNCLASSIFIED'
  return candidate.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 80)
}

export function failureSignature(exec: Readonly<ToolExecution>, code: string): string {
  const args = record(exec.arguments)
  const safeTarget = Object.fromEntries(Object.entries(args ?? {})
    .filter(([key]) => !['ref', 'text', 'sessionId', 'requestId'].includes(key))
    .map(([key, value]) => [key, safeScalar(value)]))
  const digest = createHash('sha256')
    .update(JSON.stringify(safeTarget))
    .digest('hex')
    .slice(0, 16)
  return `${exec.name}|${code}|${digest}`
}

export function isProgressAction(name: string): boolean {
  return PROGRESS_ACTIONS.has(name)
}

const PROGRESS_ACTIONS: ReadonlySet<string> = new Set([
  'browser_tabs_open',
  'browser_tabs_navigate',
  'browser_tabs_close',
  'browser_page_click',
  'browser_page_click_named',
  'browser_page_type',
  'browser_page_select',
  'browser_page_scroll',
  'browser_page_locator',
])

function safeScalar(value: unknown): unknown {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean' || value === null) return value
  if (Array.isArray(value)) return value.map(safeScalar)
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>)
      .map(([key, nested]) => [key, safeScalar(nested)]))
  }
  return typeof value
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function numberValue(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : undefined
}
