import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import { describe, expect, it, vi } from 'vitest'
import type { ChromeSetupService } from '../../../src/services/chrome-setup-service.js'
import {
  createSetupTools,
  EXTENSION_INSTALL_TOOL,
  EXTENSION_STATUS_TOOL,
} from '../../../src/tools/setup.js'

function exec(): ToolRunContext {
  return { signal: new AbortController().signal } as ToolRunContext
}

describe('Chrome setup tools', () => {
  it('forwards connection state and cancellation to status and install services', async () => {
    const currentStatus = vi.fn(async () => ({ state: 'install-required' }))
    const install = vi.fn(async () => ({ state: 'prepared-not-connected', changed: true }))
    const service = { currentStatus, install } as unknown as ChromeSetupService
    let connected = false
    const tools = createSetupTools(service, () => connected)
    expect(tools.map(tool => tool.name)).toEqual([EXTENSION_STATUS_TOOL, EXTENSION_INSTALL_TOOL])
    const statusTool = tools[0]
    const installTool = tools[1]
    if (!statusTool || !installTool) throw new Error('Setup tools were not registered.')

    const statusExec = exec()
    await expect(statusTool.execute({}, statusExec)).resolves.toEqual({ state: 'install-required' })
    expect(currentStatus).toHaveBeenCalledWith(false, statusExec.signal)

    connected = true
    const installExec = exec()
    await expect(installTool.execute({}, installExec)).resolves.toEqual({
      state: 'prepared-not-connected',
      changed: true,
    })
    expect(install).toHaveBeenCalledWith(true, installExec.signal)
    expect(statusTool.output.render({}, { state: 'ok' })).toEqual([{
      type: 'text',
      text: '{"state":"ok"}',
    }])
  })
})
