import { afterEach, describe, expect, it } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import {
  ToolArgsError,
  validateJsonSchemaValue,
  type ToolDefinition,
  type ToolRunContext,
} from '@deepseek-ai/dsh-tools'
import type { ResolvedConfig } from '../../../src/config/schema.js'
import { WebSocketBridge } from '../../../src/bridge/websocket-bridge.js'
import { ArtifactStore } from '../../../src/services/artifact-store.js'
import { BrowserService } from '../../../src/services/browser-service.js'
import { registerBrowserTools } from '../../../src/tools/register.js'
import { ExtensionSimulator } from '../../helpers/extension-simulator.js'
import { getFreeLoopbackPort } from '../../helpers/network.js'
import { inertChromeSetup } from '../../helpers/chrome-setup.js'
import {
  BROWSER_WORKER_TEST_CONFIG,
  INERT_ARTIFACT_DELIVERY,
  INERT_BROWSER_TASK_RUNNER,
} from '../../helpers/browser-worker-config.js'

const TOKEN = '0123456789abcdef0123456789abcdef'
const EXTENSION_ID = 'abcdefghijklmnopabcdefghijklmnop'

const TOOL_NAMES = [
  'browser_status',
  'browser_extension_status',
  'browser_extension_install',
  'browser_delegate_task',
  'browser_artifact_deliver',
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

type ToolName = typeof TOOL_NAMES[number]

const INVALID_ARGUMENTS: Record<ToolName, unknown> = {
  browser_status: null,
  browser_extension_status: null,
  browser_extension_install: null,
  browser_delegate_task: {},
  browser_artifact_deliver: {},
  browser_tabs_list: { sessionId: 7 },
  browser_tabs_open: {},
  browser_tabs_navigate: { tabId: '12', url: 'https://example.test/' },
  browser_tabs_close: {},
  browser_page_observe: { tabId: 12, maxElements: 'many' },
  browser_page_find: { tabId: 12, query: 'submit', maxResults: 'many' },
  browser_page_wait: { tabId: 12, state: 'moving' },
  browser_page_extract: { tabId: 12, mode: 'html' },
  browser_page_locator: { tabId: 12 },
  browser_page_click: { tabId: 12 },
  browser_page_click_named: { tabId: 12 },
  browser_page_type: { tabId: 12, ref: 'e1' },
  browser_page_select: { tabId: 12, ref: 'e1', value: 7 },
  browser_page_scroll: { tabId: 12, behavior: 'instant' },
  browser_page_screenshot: { tabId: 12, format: 'webp' },
  browser_network_start: { tabId: 12, maxBodyBytes: 'large' },
  browser_network_stop: {},
  browser_network_list: { tabId: 12, resourceTypes: [1] },
  browser_network_body: { tabId: 12 },
}

interface Peer {
  bridge: WebSocketBridge
  simulator: ExtensionSimulator
}

const peers: Peer[] = []

afterEach(async () => {
  await Promise.allSettled(peers.splice(0).map(async ({ bridge, simulator }) => {
    await simulator.close().catch(() => undefined)
    await bridge.stop().catch(() => undefined)
  }))
})

function captureTools(service: BrowserService): ToolDefinition[] {
  const captured: ToolDefinition[] = []
  const ctx = {
    tools: {
      register(definition: ToolDefinition) {
        captured.push(definition)
        return () => undefined
      },
    },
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
  return captured
}

function byName(tools: readonly ToolDefinition[], name: ToolName): ToolDefinition {
  const tool = tools.find(candidate => candidate.name === name)
  if (!tool) throw new Error(`Missing registered tool ${name}.`)
  return tool
}

function runContext(signal: AbortSignal = new AbortController().signal): ToolRunContext {
  // Direct contract execution only consumes signal; the real DSH runtime owns
  // and supplies the remaining opaque call identity fields.
  return { signal } as ToolRunContext
}

function inertService(): BrowserService {
  const fail = () => {
    throw new Error('The service must not run when defineTool rejects arguments.')
  }
  return {
    status: fail,
    call: fail,
    screenshot: fail,
    networkBody: fail,
  } as unknown as BrowserService
}

function config(port: number): ResolvedConfig {
  return {
    host: '127.0.0.1',
    port,
    authToken: TOKEN,
    allowedExtensionIds: [EXTENSION_ID],
    requestTimeoutMs: 1_000,
    heartbeatMs: 1_000,
    maxPendingRequests: 64,
    maxSessions: 4,
    maxMessageBytes: 1024 * 1024,
    artifactDir: '.test-artifacts',
    artifactMaxBytes: 16 * 1024 * 1024,
    artifactTtlHours: 1,
    chromeExecutablePath: '',
    extensionInstallDir: '.test-extension',
    openChromeOnInstall: false,
    enabled: true,
    ...BROWSER_WORKER_TEST_CONFIG,
  }
}

async function connectedTools(): Promise<{
  bridge: WebSocketBridge
  simulator: ExtensionSimulator
  tools: ToolDefinition[]
}> {
  const port = await getFreeLoopbackPort()
  const bridge = new WebSocketBridge(config(port))
  await bridge.start()
  const simulator = new ExtensionSimulator({
    url: `ws://127.0.0.1:${port}`,
    token: TOKEN,
    extensionId: EXTENSION_ID,
  })
  peers.push({ bridge, simulator })
  await simulator.connect()
  const service = new BrowserService(bridge, new ArtifactStore('.test-artifacts', {
    maxBytes: 16 * 1024 * 1024,
    ttlMs: 60 * 60 * 1_000,
    networkBodyPreviewChars: 16_000,
  }))
  return { bridge, simulator, tools: captureTools(service) }
}

describe('DSH browser-tool registration contract', () => {
  it('registers the exact 24 unique public tools', () => {
    const tools = captureTools(inertService())
    const names = tools.map(tool => tool.name)

    expect(names).toEqual(TOOL_NAMES)
    expect(tools).toHaveLength(24)
    expect(new Set(names).size).toBe(24)
    expect(tools.every(tool => tool.description.length > 0)).toBe(true)
  })

  it.each(TOOL_NAMES)('%s rejects an invalid argument envelope before dispatch', async (name) => {
    const tool = byName(captureTools(inertService()), name)

    await expect(tool.execute(INVALID_ARGUMENTS[name], runContext()))
      .rejects.toBeInstanceOf(ToolArgsError)
  })

  it('enforces semantic argument constraints that are stricter than JSON Schema', async () => {
    const tools = captureTools(inertService())

    await expect(byName(tools, 'browser_page_select').execute(
      { tabId: 12, ref: 'e1' },
      runContext(),
    )).rejects.toThrow('exactly one of value or label')
    await expect(byName(tools, 'browser_page_scroll').execute(
      { tabId: 12 },
      runContext(),
    )).rejects.toThrow('at least one scroll coordinate/delta')
    await expect(byName(tools, 'browser_page_screenshot').execute(
      { tabId: 12, format: 'png', quality: 80 },
      runContext(),
    )).rejects.toThrow('quality is only valid for jpeg')
    await expect(byName(tools, 'browser_page_locator').execute(
      { tabId: 12, ref: 'e1', formats: ['css', 'css'] },
      runContext(),
    )).rejects.toThrow('unique values')
  })

  it('declares a validating JSON output and a total text renderer for every tool', () => {
    const tools = captureTools(inertService())
    for (const tool of tools) {
      const value = tool.name === 'browser_delegate_task'
        ? {
            status: 'completed',
            executionStatus: 'completed',
            deliveryStatus: 'not-requested',
            summary: 'Done.',
            needsUserDecision: false,
            sideEffects: 'none',
            retryable: false,
          }
        : tool.name === 'browser_artifact_deliver'
          ? {
              purpose: 'proof',
              artifactId: '77b35f6e-5e62-4a96-8e11-d067477838d3',
              required: true,
              status: 'delivered',
              relativePath: 'proof.png',
              path: '/tmp/proof.png',
            }
        : { ok: true, rows: [1, 2] }
      expect(validateJsonSchemaValue(tool.output.schema, value), tool.name).toEqual([])
      expect(tool.output.render({}, value), tool.name).toEqual([{
        type: 'text',
        text: JSON.stringify(value),
      }])
    }
  })

  it('renders artifact-specialized screenshot and network-body summaries', () => {
    const tools = captureTools(inertService())
    const artifact = {
      id: '77b35f6e-5e62-4a96-8e11-d067477838d3',
      kind: 'screenshot',
      mimeType: 'image/png',
      byteLength: 128,
      suggestedName: 'capture.png',
    }

    expect(byName(tools, 'browser_page_screenshot').output.render({}, { artifact }))
      .toEqual([{
        type: 'text',
        text: 'Screenshot artifact 77b35f6e-5e62-4a96-8e11-d067477838d3 created (image/png, 128 bytes; suggested name capture.png).',
      }])
    expect(byName(tools, 'browser_network_body').output.render({}, {
      bodyPreview: 'response text',
      base64Encoded: false,
      artifact,
    })).toEqual([{
      type: 'text',
      text: 'Response body artifact 77b35f6e-5e62-4a96-8e11-d067477838d3 created (image/png, 128 bytes; suggested name capture.png).\nresponse text',
    }])
  })
})

describe('direct registered-tool execution over the real bridge protocol', () => {
  it('executes browser_status and browser_tabs_list against ExtensionSimulator', async () => {
    const { simulator, tools } = await connectedTools()
    simulator.setCommandHandler((command) => {
      expect(command.action).toBe('tabs.list')
      expect(command.payload).toEqual({})
      return { tabs: [{ id: 42, title: 'Example', url: 'https://example.test/' }] }
    })

    await expect(byName(tools, 'browser_status').execute({}, runContext()))
      .resolves.toMatchObject({ state: 'listening', sessions: [{ extensionId: EXTENSION_ID }] })
    await expect(byName(tools, 'browser_tabs_list').execute({}, runContext()))
      .resolves.toEqual({
        tabs: [{ id: 42, title: 'Example', url: 'https://example.test/' }],
      })
  })

  it('forwards exec.signal through the tabs tool and emits protocol cancel', async () => {
    const { simulator, tools } = await connectedTools()
    const controller = new AbortController()
    const tabsList = byName(tools, 'browser_tabs_list')
    const call = tabsList.execute({}, runContext(controller.signal))
    const command = await simulator.waitForCommand(message => message.action === 'tabs.list')

    controller.abort()

    await expect(call).rejects.toMatchObject({ name: 'AbortError' })
    await expect(simulator.waitForCancel(command.requestId)).resolves.toEqual({
      kind: 'cancel',
      requestId: command.requestId,
    })
  })
})
