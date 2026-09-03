import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { STRUCTURED_OUTPUT_TOOL } from '@deepseek-ai/dsh-subagent-in-process-driver'
import { afterEach, describe, expect, it } from 'vitest'
import { browserWorkerTaskIdOf } from '../../src/browser-worker/state-store.js'
import {
  BROWSER_WORKER_TOOL_NAMES,
  MAIN_BROWSER_TOOL_NAMES,
} from '../../src/browser-worker/tool-catalog.js'
import { createCordisHarness } from '../helpers/cordis-harness.js'
import { ExtensionSimulator } from '../helpers/extension-simulator.js'
import { getFreeLoopbackPort } from '../helpers/network.js'
import { ScriptedAdapter, textResponse, toolCallResponse } from '../helpers/scripted-adapter.js'

const TOKEN = '0123456789abcdef0123456789abcdef'
const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map(path => rm(path, { recursive: true, force: true })))
})

describe('real DSH Browser Worker composition', () => {
  it('keeps raw page observations in the fresh child and returns only compact structure', async () => {
    const marker = `RAW_PAGE_SOURCE_${'x'.repeat(60_000)}`
    const result = {
      status: 'completed',
      summary: 'Found the requested page and inspected its controls.',
      currentUrl: 'https://example.test/report',
      completedActions: ['Observed the current page'],
      needsUserDecision: false,
    }
    const adapter = new ScriptedAdapter([
      toolCallResponse('parent-delegate', 'browser_delegate_task', {
        goal: 'Inspect the report page', constraints: ['Do not submit'], tabId: 9,
      }),
      toolCallResponse('worker-observe', 'browser_page_observe', { tabId: 9 }),
      toolCallResponse('worker-finish', STRUCTURED_OUTPUT_TOOL, result),
      textResponse('Done.'),
    ])
    const root = await mkdtemp(join(tmpdir(), 'dsh-browser-worker-composition-'))
    roots.push(root)
    const port = await getFreeLoopbackPort()
    const harness = await createCordisHarness({
      host: '127.0.0.1', port, authToken: TOKEN, allowedExtensionIds: [],
      requestTimeoutMs: 1_000, heartbeatMs: 1_000, maxPendingRequests: 8,
      maxSessions: 1, maxMessageBytes: 1024 * 1024,
      artifactDir: join(root, 'artifacts'), artifactMaxBytes: 16 * 1024 * 1024,
      artifactTtlHours: 1, extensionInstallDir: join(root, 'extension'),
      openChromeOnInstall: false,
    })
    harness.ctx.llm.registerAdapter(['mock'], adapter)
    let child: Agent | undefined
    harness.ctx.on('agent/created', ({ agent }) => {
      if (browserWorkerTaskIdOf(agent) !== undefined) child = agent
    })
    const simulator = new ExtensionSimulator({ url: `ws://127.0.0.1:${port}`, token: TOKEN })
    try {
      await simulator.connect()
      simulator.setCommandHandler(command => {
        expect(command.action).toBe('page.observe')
        expect(command.payload).toMatchObject({ tabId: 9, maxElements: 200, maxTextChars: 24_000 })
        return {
          tabId: 9,
          url: 'https://example.test/report',
          title: 'Report',
          snapshotId: 'report-snapshot',
          elementCount: 0,
          frames: [{
            frameId: 0,
            documentId: 'report-document',
            url: 'https://example.test/report',
            origin: 'https://example.test',
            snapshotId: 'report-snapshot',
            text: marker,
            elements: [],
          }],
        }
      })
      const parent = harness.ctx.agentLoop.create(SessionId('composition-parent'), {
        provider: 'mock', model: 'mock',
      })
      parent.followup(createUserMessage({
        content: [{ type: 'text', text: 'Inspect the report.' }],
        source: { kind: 'user' },
      }))
      await parent.whenIdle()

      expect(child).toBeDefined()
      expect(JSON.stringify(child?.session.snapshotEvents())).toContain(marker)
      expect(JSON.stringify(parent.session.snapshotEvents())).not.toContain(marker)
      expect(JSON.stringify(parent.session.snapshotEvents())).toContain(result.summary)
      expect(harness.ctx.agents.list()).toEqual([parent])

      const parentTools = adapter.requests[0]?.tools?.map(tool => tool.name).sort()
      const workerTools = adapter.requests[1]?.tools?.map(tool => tool.name).sort()
      expect(parentTools).toEqual([...MAIN_BROWSER_TOOL_NAMES].sort())
      expect(workerTools).toEqual([...BROWSER_WORKER_TOOL_NAMES, STRUCTURED_OUTPUT_TOOL].sort())
    } finally {
      await simulator.close().catch(() => undefined)
      await harness.dispose()
    }
  })
})
