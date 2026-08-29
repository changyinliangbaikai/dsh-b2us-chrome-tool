import { describe, expect, it } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '../../../src/domain/json.js'
import type { BrowserAction } from '../../../src/protocol/actions.js'
import type { BrowserCallOptions, BrowserService } from '../../../src/services/browser-service.js'
import {
  assertRange,
  callOptions,
  jsonOutput,
  networkBodyOutput,
  screenshotOutput,
} from '../../../src/tools/common.js'
import { registerBrowserTools } from '../../../src/tools/register.js'
import { inertChromeSetup } from '../../helpers/chrome-setup.js'
import {
  BROWSER_WORKER_TEST_CONFIG,
  INERT_ARTIFACT_DELIVERY,
  INERT_BROWSER_TASK_RUNNER,
} from '../../helpers/browser-worker-config.js'

interface ServiceCall {
  method: 'call' | 'screenshot' | 'networkBody' | 'locator'
  action?: BrowserAction
  input: Record<string, unknown>
  options: BrowserCallOptions
  signal: AbortSignal
}

function fixture(): {
  tools: ToolDefinition[]
  calls: ServiceCall[]
} {
  const calls: ServiceCall[] = []
  const result = { ok: true }
  const service = {
    status: () => ({ state: 'listening' }),
    async call(
      action: BrowserAction,
      input: Record<string, unknown>,
      exec: ToolRunContext,
      options: BrowserCallOptions = {},
    ) {
      calls.push({ method: 'call', action, input, options, signal: exec.signal })
      return result
    },
    async screenshot(
      input: Record<string, unknown>,
      exec: ToolRunContext,
      options: BrowserCallOptions = {},
    ) {
      calls.push({ method: 'screenshot', input, options, signal: exec.signal })
      return result
    },
    async networkBody(
      input: Record<string, unknown>,
      exec: ToolRunContext,
      options: BrowserCallOptions = {},
    ) {
      calls.push({ method: 'networkBody', input, options, signal: exec.signal })
      return result
    },
    async locator(
      input: Record<string, unknown>,
      exec: ToolRunContext,
      options: BrowserCallOptions = {},
    ) {
      calls.push({ method: 'locator', input, options, signal: exec.signal })
      return result
    },
  } as unknown as BrowserService
  const tools: ToolDefinition[] = []
  const ctx = {
    tools: { register: (tool: ToolDefinition) => tools.push(tool) },
  } as unknown as Context
  registerBrowserTools(
    ctx,
    service,
    inertChromeSetup(),
    () => false,
    INERT_BROWSER_TASK_RUNNER,
    INERT_ARTIFACT_DELIVERY,
    BROWSER_WORKER_TEST_CONFIG,
  )
  return { tools, calls }
}

function byName(tools: ToolDefinition[], name: string): ToolDefinition {
  const tool = tools.find(candidate => candidate.name === name)
  if (!tool) throw new Error(`Missing tool ${name}`)
  return tool
}

function exec(): ToolRunContext {
  return { signal: new AbortController().signal } as ToolRunContext
}

describe('browser tool execution mapping', () => {
  it('executes status and every tab operation with canonical payloads', async () => {
    const { tools, calls } = fixture()
    await expect(byName(tools, 'browser_status').execute({}, exec()))
      .resolves.toEqual({ state: 'listening' })
    await byName(tools, 'browser_tabs_list').execute({ sessionId: 's1' }, exec())
    await byName(tools, 'browser_tabs_open').execute({
      url: 'https://example.test/', active: false, sessionId: 's1',
    }, exec())
    await byName(tools, 'browser_tabs_navigate').execute({
      tabId: 2, url: 'https://example.test/next', sessionId: 's1',
    }, exec())
    await byName(tools, 'browser_tabs_close').execute({ tabId: 2, sessionId: 's1' }, exec())

    expect(calls.map(({ action, input, options }) => ({ action, input, options }))).toEqual([
      { action: 'tabs.list', input: {}, options: { sessionId: 's1' } },
      {
        action: 'tabs.open',
        input: { url: 'https://example.test/', active: false },
        options: { sessionId: 's1' },
      },
      {
        action: 'tabs.navigate',
        input: { tabId: 2, url: 'https://example.test/next' },
        options: { sessionId: 's1' },
      },
      { action: 'tabs.close', input: { tabId: 2 }, options: { sessionId: 's1' } },
    ])
  })

  it('executes observe, both wait modes, and extraction modes', async () => {
    const { tools, calls } = fixture()
    await byName(tools, 'browser_page_observe').execute({
      tabId: 3, maxElements: 25, maxTextChars: 2_000, sessionId: 's2',
    }, exec())
    await byName(tools, 'browser_page_wait').execute({
      tabId: 3, ref: 'e1', state: 'visible', timeoutMs: 5_000, sessionId: 's2',
    }, exec())
    await byName(tools, 'browser_page_wait').execute({ tabId: 3, text: 'Ready' }, exec())
    await byName(tools, 'browser_page_extract').execute({
      tabId: 3, ref: 'e2', mode: 'attributes', attributeNames: ['href'], sessionId: 's2',
    }, exec())
    await byName(tools, 'browser_page_extract').execute({ tabId: 3 }, exec())

    expect(calls.map(({ action, input, options }) => ({ action, input, options }))).toEqual([
      {
        action: 'page.observe',
        input: { tabId: 3, maxElements: 25, maxTextChars: 2_000 },
        options: { sessionId: 's2' },
      },
      {
        action: 'page.wait',
        input: { tabId: 3, timeoutMs: 5_000, ref: 'e1', state: 'visible', text: undefined },
        options: { sessionId: 's2', timeoutMs: 6_000 },
      },
      {
        action: 'page.wait',
        input: { tabId: 3, timeoutMs: undefined, ref: undefined, state: undefined, text: 'Ready' },
        options: {},
      },
      {
        action: 'page.extract',
        input: {
          tabId: 3,
          ref: 'e2',
          mode: 'attributes',
          attributeNames: ['href'],
          maxChars: 24_000,
        },
        options: { sessionId: 's2' },
      },
      {
        action: 'page.extract',
        input: {
          tabId: 3,
          ref: undefined,
          mode: undefined,
          attributeNames: undefined,
          maxChars: 24_000,
        },
        options: {},
      },
    ])
  })

  it('executes source-side find and applies bounded observation/extraction defaults', async () => {
    const { tools, calls } = fixture()
    await byName(tools, 'browser_page_observe').execute({ tabId: 3 }, exec())
    await byName(tools, 'browser_page_find').execute({
      tabId: 3,
      query: 'submit order',
      roles: ['button'],
      maxResults: 4,
      sessionId: 's2',
    }, exec())
    await byName(tools, 'browser_page_find').execute({ tabId: 3, query: 'cancel' }, exec())
    await byName(tools, 'browser_page_extract').execute({ tabId: 3, maxChars: 50 }, exec())
    await byName(tools, 'browser_page_locator').execute({
      tabId: 3, ref: 'e3', formats: ['css'], sessionId: 's2',
    }, exec())
    await byName(tools, 'browser_page_locator').execute({ tabId: 3, ref: 'e4' }, exec())

    expect(calls.map(({ action, input, options }) => ({ action, input, options }))).toEqual([
      {
        action: 'page.observe',
        input: { tabId: 3, maxElements: 200, maxTextChars: 24_000 },
        options: {},
      },
      {
        action: 'page.find',
        input: { tabId: 3, query: 'submit order', roles: ['button'], maxResults: 4 },
        options: { sessionId: 's2' },
      },
      {
        action: 'page.find',
        input: { tabId: 3, query: 'cancel', roles: undefined, maxResults: 50 },
        options: {},
      },
      {
        action: 'page.extract',
        input: {
          tabId: 3,
          ref: undefined,
          mode: undefined,
          attributeNames: undefined,
          maxChars: 50,
        },
        options: {},
      },
      {
        action: undefined,
        input: { tabId: 3, ref: 'e3', formats: ['css'] },
        options: { sessionId: 's2' },
      },
      {
        action: undefined,
        input: { tabId: 3, ref: 'e4', formats: ['css', 'xpath'] },
        options: {},
      },
    ])
  })

  it.each([
    [{ tabId: 3, query: '   ' }, 'query'],
    [{ tabId: 3, query: 'x'.repeat(501) }, 'query'],
    [{ tabId: 3, query: 'x', roles: Array.from({ length: 21 }, () => 'button') }, 'roles'],
    [{ tabId: 3, query: 'x', roles: [''] }, 'roles'],
    [{ tabId: 3, query: 'x', roles: ['x'.repeat(101)] }, 'roles'],
    [{ tabId: 3, query: 'x', maxResults: 51 }, 'maxResults'],
  ] as const)('rejects an invalid source-side find request %#', async (args, message) => {
    const { tools } = fixture()
    await expect(byName(tools, 'browser_page_find').execute(args, exec())).rejects.toThrow(message)
  })

  it('rejects semantically incomplete wait and extraction requests', async () => {
    const { tools } = fixture()
    await expect(byName(tools, 'browser_page_wait').execute({
      tabId: 3, state: 'visible', text: 'Ready',
    }, exec())).rejects.toThrow('state requires ref')
    await expect(byName(tools, 'browser_page_wait').execute({ tabId: 3 }, exec()))
      .rejects.toThrow('Provide ref or text')
    await expect(byName(tools, 'browser_page_extract').execute({
      tabId: 3, mode: 'attributes',
    }, exec())).rejects.toThrow('attributeNames is required')
    await expect(byName(tools, 'browser_page_locator').execute({
      tabId: 3, ref: '   ',
    }, exec())).rejects.toThrow('ref must contain')
    await expect(byName(tools, 'browser_page_locator').execute({
      tabId: 3, ref: 'e1', formats: ['css', 'css'],
    }, exec())).rejects.toThrow('unique values')
  })

  it('executes every page action and both select variants', async () => {
    const { tools, calls } = fixture()
    await byName(tools, 'browser_page_click').execute({ tabId: 4, ref: 'e1' }, exec())
    await byName(tools, 'browser_page_click_named').execute({
      tabId: 4, name: '每日签到', roles: ['link'], sessionId: 's3',
    }, exec())
    await byName(tools, 'browser_page_click_named').execute({
      tabId: 4, name: 'Continue',
    }, exec())
    await byName(tools, 'browser_page_type').execute({
      tabId: 4, ref: 'e2', text: 'hello', clear: false, sessionId: 's3',
    }, exec())
    await byName(tools, 'browser_page_select').execute({ tabId: 4, ref: 'e3', value: 'v1' }, exec())
    await byName(tools, 'browser_page_select').execute({ tabId: 4, ref: 'e3', label: 'Label' }, exec())
    await byName(tools, 'browser_page_scroll').execute({
      tabId: 4, ref: 'e4', behavior: 'smooth', sessionId: 's3',
    }, exec())
    await byName(tools, 'browser_page_scroll').execute({ tabId: 4, x: 10, y: 20, deltaX: 1, deltaY: 2 }, exec())
    await byName(tools, 'browser_page_screenshot').execute({
      tabId: 4, format: 'jpeg', quality: 85, sessionId: 's3',
    }, exec())
    await byName(tools, 'browser_page_screenshot').execute({ tabId: 4, format: 'png' }, exec())

    expect(calls).toEqual(expect.arrayContaining([
      expect.objectContaining({ method: 'call', action: 'page.click', input: { tabId: 4, ref: 'e1' } }),
      expect.objectContaining({ method: 'call', action: 'page.clickNamed', input: {
        tabId: 4, name: '每日签到', roles: ['link'],
      }, options: { sessionId: 's3' } }),
      expect.objectContaining({ method: 'call', action: 'page.clickNamed', input: {
        tabId: 4, name: 'Continue', roles: undefined,
      }, options: {} }),
      expect.objectContaining({ method: 'call', action: 'page.type', input: {
        tabId: 4, ref: 'e2', text: 'hello', clear: false,
      } }),
      expect.objectContaining({ method: 'call', action: 'page.select', input: {
        tabId: 4, ref: 'e3', value: 'v1', label: undefined,
      } }),
      expect.objectContaining({ method: 'call', action: 'page.select', input: {
        tabId: 4, ref: 'e3', value: undefined, label: 'Label',
      } }),
      expect.objectContaining({ method: 'call', action: 'page.scroll' }),
      expect.objectContaining({ method: 'screenshot', input: { tabId: 4, format: 'jpeg', quality: 85 } }),
      expect.objectContaining({ method: 'screenshot', input: { tabId: 4, format: 'png', quality: undefined } }),
    ]))
  })

  it.each([
    [{ tabId: 4, name: '   ' }, 'name'],
    [{ tabId: 4, name: 'x'.repeat(501) }, 'name'],
    [{ tabId: 4, name: 'Submit', roles: Array.from({ length: 21 }, () => 'button') }, 'roles'],
    [{ tabId: 4, name: 'Submit', roles: [''] }, 'roles'],
    [{ tabId: 4, name: 'Submit', roles: ['x'.repeat(101)] }, 'roles'],
  ] as const)('rejects an invalid atomic named-click request %#', async (args, message) => {
    const { tools } = fixture()
    await expect(byName(tools, 'browser_page_click_named').execute(args, exec()))
      .rejects.toThrow(message)
  })

  it('executes every network operation with bounded options', async () => {
    const { tools, calls } = fixture()
    await byName(tools, 'browser_network_start').execute({
      tabId: 5, captureBodies: true, maxBodyBytes: 4096, sessionId: 's4',
    }, exec())
    await byName(tools, 'browser_network_stop').execute({ tabId: 5 }, exec())
    await byName(tools, 'browser_network_list').execute({
      tabId: 5,
      limit: 10,
      urlPattern: '/api/',
      resourceTypes: ['Fetch', 'XHR'],
      sessionId: 's4',
    }, exec())
    await byName(tools, 'browser_network_list').execute({ tabId: 5 }, exec())
    await byName(tools, 'browser_network_body').execute({
      tabId: 5, requestId: 'r1', sessionId: 's4',
    }, exec())

    expect(calls.map(({ method, action, input, options }) => ({ method, action, input, options })))
      .toEqual([
        {
          method: 'call',
          action: 'network.start',
          input: { tabId: 5, captureBodies: true, maxBodyBytes: 4096 },
          options: { sessionId: 's4' },
        },
        { method: 'call', action: 'network.stop', input: { tabId: 5 }, options: {} },
        {
          method: 'call',
          action: 'network.list',
          input: {
            tabId: 5,
            limit: 10,
            urlPattern: '/api/',
            resourceTypes: ['Fetch', 'XHR'],
          },
          options: { sessionId: 's4' },
        },
        {
          method: 'call',
          action: 'network.list',
          input: {
            tabId: 5,
            limit: 100,
            urlPattern: undefined,
            resourceTypes: undefined,
          },
          options: {},
        },
        {
          method: 'networkBody',
          action: undefined,
          input: { tabId: 5, requestId: 'r1' },
          options: { sessionId: 's4' },
        },
      ])
  })
})

describe('tool output and option helpers', () => {
  it('builds sparse call options', () => {
    expect(callOptions()).toEqual({})
    expect(callOptions('s1')).toEqual({ sessionId: 's1' })
    expect(callOptions(undefined, 500)).toEqual({ timeoutMs: 500 })
    expect(callOptions('s1', 500)).toEqual({ sessionId: 's1', timeoutMs: 500 })
  })

  it('accepts a finite in-range value or omission and rejects every invalid range class', () => {
    expect(() => assertRange(undefined, 'limit', 1, 10)).not.toThrow()
    expect(() => assertRange(1, 'limit', 1, 10)).not.toThrow()
    expect(() => assertRange(10, 'limit', 1, 10)).not.toThrow()
    expect(() => assertRange(Number.NaN, 'limit', 1, 10)).toThrow('between 1 and 10')
    expect(() => assertRange(0, 'limit', 1, 10)).toThrow('between 1 and 10')
    expect(() => assertRange(11, 'limit', 1, 10)).toThrow('between 1 and 10')
  })

  it('renders canonical JSON and every artifact/body summary branch', () => {
    expect(jsonOutput.render({}, { ok: true })).toEqual([{ type: 'text', text: '{"ok":true}' }])
    expect(screenshotOutput.render({}, 'raw')).toEqual([{ type: 'text', text: '"raw"' }])
    expect(screenshotOutput.render({}, {
      artifact: { id: 'a1', mimeType: 'image/png', byteLength: 4, suggestedName: 'a.png' },
    })).toEqual([{
      type: 'text', text: 'Screenshot artifact a1 created (image/png, 4 bytes; suggested name a.png).',
    }])
    expect(networkBodyOutput.render({}, 'raw')).toEqual([{ type: 'text', text: '"raw"' }])
    expect(networkBodyOutput.render({}, { bodyPreview: 'text', base64Encoded: false })).toEqual([
      { type: 'text', text: 'text' },
    ])
    expect(networkBodyOutput.render({}, { body: 'hidden', base64Encoded: true })).toEqual([
      { type: 'text', text: '{"body":"hidden","base64Encoded":true}' },
    ])
    expect(networkBodyOutput.render({}, {
      bodyPreview: 'text',
      artifact: { id: 'b1', mimeType: 'text/plain', byteLength: 4, suggestedName: 'b.txt' },
    })).toEqual([{
      type: 'text',
      text: 'Response body artifact b1 created (text/plain, 4 bytes; suggested name b.txt).\ntext',
    }])
  })

  it.each([
    { artifact: null },
    { artifact: [] },
    { artifact: { id: 1, mimeType: 'image/png', byteLength: 1, suggestedName: 'a.png' } },
    { artifact: { id: 'a1', mimeType: 1, byteLength: 1, suggestedName: 'a.png' } },
    { artifact: { id: 'a1', mimeType: 'image/png', byteLength: '1', suggestedName: 'a.png' } },
    { artifact: { id: 'a1', mimeType: 'image/png', byteLength: 1, suggestedName: 1 } },
  ] as JsonValue[])('falls back to JSON for malformed artifact metadata', value => {
    expect(screenshotOutput.render({}, value)).toEqual([{
      type: 'text', text: JSON.stringify(value),
    }])
  })
})
