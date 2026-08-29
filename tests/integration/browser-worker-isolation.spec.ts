import { describe, expect, it } from 'vitest'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { ToolExecutionInput } from '@deepseek-ai/dsh-tools'
import type { BrowserTaskId } from '../../src/browser-worker/state-store.js'
import {
  BROWSER_WORKER_TOOL_NAMES,
  MAIN_BROWSER_TOOL_NAMES,
} from '../../src/browser-worker/tool-catalog.js'
import { createCordisHarness } from '../helpers/cordis-harness.js'
import { ExtensionSimulator } from '../helpers/extension-simulator.js'
import { getFreeLoopbackPort } from '../helpers/network.js'

const TOKEN = '0123456789abcdef0123456789abcdef'

describe('Browser Worker tool capability isolation', () => {
  it('hides low-level tools from parents and enforces the boundary in the executor', async () => {
    const port = await getFreeLoopbackPort()
    const harness = await createCordisHarness({
      host: '127.0.0.1', port, authToken: TOKEN, allowedExtensionIds: [],
      requestTimeoutMs: 1_000, heartbeatMs: 1_000, maxPendingRequests: 8,
      maxSessions: 1, maxMessageBytes: 1024 * 1024, artifactDir: '.test-artifacts',
      artifactMaxBytes: 16 * 1024 * 1024, artifactTtlHours: 1,
    })
    const simulator = new ExtensionSimulator({ url: `ws://127.0.0.1:${port}`, token: TOKEN })
    try {
      await simulator.connect()
      simulator.setCommandHandler(command => {
        expect(command.action).toBe('tabs.list')
        return { tabs: [{ id: 4, title: 'Worker only', url: 'https://example.test/' }] }
      })
      const parent = harness.ctx.agentLoop.create(SessionId('isolation-parent'), {
        provider: 'mock', model: 'mock',
      })
      const genericChild = harness.ctx.agentLoop.create(SessionId('isolation-generic-child'), {
        provider: 'mock', model: 'mock', subagentDepth: 1,
      })
      const worker = harness.ctx.agentLoop.create(SessionId('isolation-worker'), {
        provider: 'mock', model: 'mock', subagentDepth: 1,
        browserWorkerTaskId: 'browser-task:isolation' as BrowserTaskId,
      })
      worker.ctx.tools.restrict({ allow: BROWSER_WORKER_TOOL_NAMES })
      expect(harness.ctx.tools.schemas(parent).map(schema => schema.name))
        .toEqual(MAIN_BROWSER_TOOL_NAMES)
      expect(harness.ctx.tools.schemas(genericChild).map(schema => schema.name))
        .toEqual(MAIN_BROWSER_TOOL_NAMES.filter(
          name => name !== 'browser_delegate_task' && name !== 'browser_artifact_deliver',
        ))
      expect(harness.ctx.tools.schemas(worker).map(schema => schema.name))
        .toEqual(BROWSER_WORKER_TOOL_NAMES)

      const allow = harness.ctx.on('tools/pre-execute', async (_exec, next) => {
        await next()
        return { kind: 'allow' as const }
      }, { prepend: true })
      await expect(harness.ctx.tools.execute(call('parent-tabs', 'browser_tabs_list', parent)))
        .resolves.toMatchObject({ isError: true })
      await expect(harness.ctx.tools.execute(call('agentless-tabs', 'browser_tabs_list')))
        .resolves.toMatchObject({ isError: true })
      await expect(harness.ctx.tools.execute(call('child-delegate', 'browser_delegate_task', genericChild, {
        goal: 'Inspect',
      }))).resolves.toMatchObject({ isError: true })
      await expect(harness.ctx.tools.execute(call(
        'child-delivery',
        'browser_artifact_deliver',
        genericChild,
        {
          artifactId: '77b35f6e-5e62-4a96-8e11-d067477838d3',
          purpose: 'proof',
          destination: { scope: 'session-cwd' },
        },
      ))).resolves.toMatchObject({ isError: true })
      await expect(harness.ctx.tools.execute(call('worker-tabs', 'browser_tabs_list', worker)))
        .resolves.toMatchObject({ isError: false, value: { tabs: [{ title: 'Worker only' }] } })
      allow()
    } finally {
      await simulator.close().catch(() => undefined)
      await harness.dispose()
    }
  })
})

function call(
  callId: string,
  name: string,
  agent?: ToolExecutionInput['agent'],
  args: unknown = {},
): ToolExecutionInput {
  return {
    callId: callId as ToolExecutionInput['callId'],
    name,
    arguments: args,
    signal: new AbortController().signal,
    ...(agent === undefined ? {} : { agent }),
  }
}
