import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { ChromeSetupService } from '../services/chrome-setup-service.js'
import type { JsonValue } from '../domain/json.js'

export const EXTENSION_STATUS_TOOL = 'browser_extension_status'
export const EXTENSION_INSTALL_TOOL = 'browser_extension_install'

export function createSetupTools(
  service: ChromeSetupService,
  isConnected: () => boolean,
): ToolDefinition[] {
  return [
    defineTool({
      name: EXTENSION_STATUS_TOOL,
      description: 'Detect Google Chrome and report whether the packaged dsh-auto-chrome-tool extension is prepared and connected. This never reads Chrome profiles or password storage.',
      parameters: {},
      output: jsonOutput,
      async execute(_args, exec) {
        return service.currentStatus(isConnected(), exec.signal) as unknown as JsonValue
      },
    }),
    defineTool({
      name: EXTENSION_INSTALL_TOOL,
      description: 'After DSH one-shot user approval, prepare the trusted unpacked MV3 extension in a stable local directory and open chrome://extensions. Chrome itself still requires Developer mode and Load unpacked confirmation.',
      parameters: {},
      output: jsonOutput,
      async execute(_args, exec) {
        return service.install(isConnected(), exec.signal) as unknown as JsonValue
      },
    }),
  ]
}

const jsonOutput = {
  schema: { type: 'json' } as const,
  render: (_args: unknown, value: unknown) => [{
    type: 'text' as const,
    text: JSON.stringify(value),
  }],
}
