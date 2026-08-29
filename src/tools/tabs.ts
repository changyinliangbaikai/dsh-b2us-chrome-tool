import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { BrowserService } from '../services/browser-service.js'
import { callOptions, jsonOutput, sessionParameter, tabIdParameter } from './common.js'

export function createTabTools(service: BrowserService): ToolDefinition[] {
  return [
    defineTool({
      name: 'browser_tabs_list',
      description: 'List normal Chrome tabs with ids, titles, URLs, window ids, and activation state.',
      parameters: { ...sessionParameter },
      output: jsonOutput,
      async execute(args, exec) {
        return service.call('tabs.list', {}, exec, callOptions(args.sessionId))
      },
    }),
    defineTool({
      name: 'browser_tabs_open',
      description: 'Open a URL in a new Chrome tab and return the created tab.',
      parameters: {
        url: { type: 'string', required: true, description: 'Absolute http:// or https:// URL to open.' },
        active: { type: 'boolean', description: 'Whether the new tab should become active. Defaults to true.' },
        ...sessionParameter,
      },
      output: jsonOutput,
      async execute(args, exec) {
        return service.call('tabs.open', { url: args.url, active: args.active }, exec, callOptions(args.sessionId))
      },
    }),
    defineTool({
      name: 'browser_tabs_navigate',
      description: 'Navigate an existing Chrome tab to an absolute URL.',
      parameters: {
        ...tabIdParameter,
        url: { type: 'string', required: true, description: 'Absolute http:// or https:// destination URL.' },
        ...sessionParameter,
      },
      output: jsonOutput,
      async execute(args, exec) {
        return service.call(
          'tabs.navigate',
          { tabId: args.tabId, url: args.url },
          exec,
          callOptions(args.sessionId),
        )
      },
    }),
    defineTool({
      name: 'browser_tabs_close',
      description: 'Close one Chrome tab by id.',
      parameters: { ...tabIdParameter, ...sessionParameter },
      output: jsonOutput,
      async execute(args, exec) {
        return service.call('tabs.close', { tabId: args.tabId }, exec, callOptions(args.sessionId))
      },
    }),
  ]
}
