import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { BrowserService } from '../services/browser-service.js'
import { callOptions, jsonOutput, sessionParameter, tabIdParameter } from './common.js'

export function createPageLocatorTool(service: BrowserService): ToolDefinition {
  return defineTool({
    name: 'browser_page_locator',
    description: 'Capture CSS and/or XPath locators for one fresh opaque element ref. Chrome verifies every returned candidate uniquely against the live DOM; selector text is released only to the parent Agent after this Worker stops.',
    parameters: {
      ...tabIdParameter,
      ref: {
        type: 'string', required: true,
        description: 'Fresh opaque ref returned by browser_page_find or browser_page_observe.',
      },
      formats: {
        type: 'array',
        items: { type: 'string', enum: ['css', 'xpath'] },
        description: 'Unique requested formats. Defaults to both; Shadow DOM targets support CSS only.',
      },
      ...sessionParameter,
    },
    output: jsonOutput,
    async execute(args, exec) {
      if (args.ref.trim().length === 0 || args.ref.length > 200) {
        throw new TypeError('ref must contain between 1 and 200 characters.')
      }
      const formats = args.formats ?? ['css', 'xpath']
      if (formats.length < 1 || formats.length > 2 || new Set(formats).size !== formats.length) {
        throw new TypeError('formats must contain one or two unique values.')
      }
      return service.locator({ tabId: args.tabId, ref: args.ref, formats }, exec, callOptions(args.sessionId))
    },
  })
}
