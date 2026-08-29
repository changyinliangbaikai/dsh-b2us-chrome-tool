import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { BrowserService } from '../services/browser-service.js'

export function createStatusTool(service: BrowserService): ToolDefinition {
  return defineTool({
    name: 'browser_status',
    description: 'Inspect the local Chrome bridge state and list authenticated extension sessions. Call this before browser actions when connection state is unknown.',
    parameters: {},
    output: {
      schema: { type: 'json' },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute() {
      return service.status()
    },
  })
}
