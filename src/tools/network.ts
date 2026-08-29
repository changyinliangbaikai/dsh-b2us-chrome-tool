import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { BrowserService } from '../services/browser-service.js'
import {
  assertRange,
  callOptions,
  jsonOutput,
  networkBodyOutput,
  sessionParameter,
  tabIdParameter,
} from './common.js'

export interface NetworkLimits {
  maxEntries: number
}

export function createNetworkTools(
  service: BrowserService,
  limits: NetworkLimits,
): ToolDefinition[] {
  return [
    defineTool({
      name: 'browser_network_start',
      description: 'Start Chrome DevTools Protocol network capture for a tab. Captured headers and URLs are sanitized by the extension.',
      parameters: {
        ...tabIdParameter,
        captureBodies: { type: 'boolean', description: 'Retain bounded response bodies for browser_network_body.' },
        maxBodyBytes: { type: 'integer', description: 'Maximum retained bytes per response body.' },
        ...sessionParameter,
      },
      output: jsonOutput,
      async execute(args, exec) {
        assertRange(args.maxBodyBytes, 'maxBodyBytes', 1024, 2 * 1024 * 1024)
        return service.call('network.start', {
          tabId: args.tabId,
          captureBodies: args.captureBodies,
          maxBodyBytes: args.maxBodyBytes,
        }, exec, callOptions(args.sessionId))
      },
    }),
    defineTool({
      name: 'browser_network_stop',
      description: 'Stop network capture and detach this extension from the tab debugger.',
      parameters: { ...tabIdParameter, ...sessionParameter },
      output: jsonOutput,
      async execute(args, exec) {
        return service.call('network.stop', { tabId: args.tabId }, exec, callOptions(args.sessionId))
      },
    }),
    defineTool({
      name: 'browser_network_list',
      description: 'List bounded, sanitized network requests captured for a tab. Use a returned requestId with browser_network_body.',
      parameters: {
        ...tabIdParameter,
        limit: { type: 'integer', description: 'Maximum newest requests to return.' },
        urlPattern: { type: 'string', description: 'Optional URL substring or extension-supported pattern filter.' },
        resourceTypes: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional Chrome resource types such as Fetch, XHR, Document, or WebSocket.',
        },
        ...sessionParameter,
      },
      output: jsonOutput,
      async execute(args, exec) {
        assertRange(args.limit, 'limit', 1, limits.maxEntries)
        return service.call('network.list', {
          tabId: args.tabId,
          limit: args.limit ?? limits.maxEntries,
          urlPattern: args.urlPattern,
          resourceTypes: args.resourceTypes,
        }, exec, callOptions(args.sessionId))
      },
    }),
    defineTool({
      name: 'browser_network_body',
      description: 'Read a retained response body by request id. The body is also saved as a local artifact; sensitive headers and token-like fields are sanitized by the extension.',
      parameters: {
        ...tabIdParameter,
        requestId: { type: 'string', required: true, description: 'Request id returned by browser_network_list.' },
        ...sessionParameter,
      },
      output: networkBodyOutput,
      async execute(args, exec) {
        return service.networkBody(
          { tabId: args.tabId, requestId: args.requestId },
          exec,
          callOptions(args.sessionId),
        )
      },
    }),
  ]
}
