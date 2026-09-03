import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { STRUCTURED_OUTPUT_TOOL } from '@deepseek-ai/dsh-subagent-in-process-driver'
import { afterEach, describe, expect, it } from 'vitest'
import { browserWorkerTaskIdOf } from '../../src/browser-worker/state-store.js'
import { createCordisHarness } from '../helpers/cordis-harness.js'
import { ExtensionSimulator } from '../helpers/extension-simulator.js'
import { getFreeLoopbackPort } from '../helpers/network.js'
import { ScriptedAdapter, textResponse, toolCallResponse } from '../helpers/scripted-adapter.js'

const TOKEN = '0123456789abcdef0123456789abcdef'
const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map(path => rm(path, { recursive: true, force: true })))
})

describe('Browser Worker pressure rollover', () => {
  it('starts a fresh child from a content-free checkpoint after the independent hard limit', async () => {
    const marker = 'OVERSIZED_PAGE_MUST_NOT_ENTER_ROLLOVER_CHECKPOINT'
    const result = {
      status: 'completed',
      summary: 'Inspection completed after a fresh Worker generation.',
      needsUserDecision: false,
    }
    const adapter = new ScriptedAdapter([
      toolCallResponse('parent-delegate', 'browser_delegate_task', { goal: 'Inspect', tabId: 9 }),
      toolCallResponse('generation-one-observe', 'browser_page_observe', { tabId: 9 }),
      toolCallResponse('generation-two-finish', STRUCTURED_OUTPUT_TOOL, result),
      textResponse('Done.'),
    ])
    const root = await mkdtemp(join(tmpdir(), 'dsh-browser-worker-rollover-'))
    roots.push(root)
    const port = await getFreeLoopbackPort()
    const harness = await createCordisHarness({
      host: '127.0.0.1', port, authToken: TOKEN, allowedExtensionIds: [],
      requestTimeoutMs: 1_000, heartbeatMs: 1_000, maxPendingRequests: 8,
      maxSessions: 1, maxMessageBytes: 1024 * 1024,
      artifactDir: join(root, 'artifacts'), artifactMaxBytes: 16 * 1024 * 1024,
      artifactTtlHours: 1, extensionInstallDir: join(root, 'extension'),
      openChromeOnInstall: false, browserWorkerSoftTokenLimit: 4096,
      browserWorkerHardTokenLimit: 8192, browserWorkerMaxRollovers: 1,
    })
    harness.ctx.llm.registerAdapter(['mock'], adapter)
    const children: Agent[] = []
    harness.ctx.on('agent/created', ({ agent }) => {
      if (browserWorkerTaskIdOf(agent) !== undefined) children.push(agent)
    })
    const simulator = new ExtensionSimulator({ url: `ws://127.0.0.1:${port}`, token: TOKEN })
    try {
      await simulator.connect()
      simulator.setCommandHandler(() => ({
        tabId: 9,
        url: 'https://example.test/large',
        title: 'Large page',
        snapshotId: 'large-snapshot',
        elementCount: 0,
        frames: [{
          frameId: 0,
          documentId: 'large-document',
          url: 'https://example.test/large',
          origin: 'https://example.test',
          snapshotId: 'large-snapshot',
          text: `${marker}${'z'.repeat(100_000)}`,
          elements: [],
        }],
      }))
      const parent = harness.ctx.agentLoop.create(SessionId('rollover-parent'), {
        provider: 'mock', model: 'mock',
      })
      parent.followup(createUserMessage({
        content: [{ type: 'text', text: 'Inspect the large page.' }],
        source: { kind: 'user' },
      }))
      await parent.whenIdle()

      expect(children).toHaveLength(2)
      expect(JSON.stringify(children[0]?.session.snapshotEvents())).toContain(marker)
      expect(JSON.stringify(children[1]?.session.snapshotEvents())).not.toContain(marker)
      expect(JSON.stringify(parent.session.snapshotEvents())).not.toContain(marker)
      expect(JSON.stringify(parent.session.snapshotEvents())).toContain(result.summary)
      expect(harness.ctx.agents.list()).toEqual([parent])
      const checkpointBlock = adapter.requests[2]?.messages[0]?.content[0]
      expect(checkpointBlock?.type).toBe('text')
      if (checkpointBlock?.type !== 'text') throw new Error('Missing generation checkpoint.')
      expect(checkpointBlock.text).toContain('"generation":2')
      expect(checkpointBlock.text).toContain('"previousRollover":"hard-token-limit"')
      expect(checkpointBlock.text).toContain('Observed bounded page semantics.')
      expect(checkpointBlock.text).not.toContain(marker)
      expect(checkpointBlock.text).not.toContain('large-snapshot')
    } finally {
      await simulator.close().catch(() => undefined)
      await harness.dispose()
    }
  })
})
