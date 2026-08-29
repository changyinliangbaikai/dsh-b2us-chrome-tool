import { describe, expect, it } from 'vitest'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { BrowserTaskId } from '../../src/browser-worker/state-store.js'
import { BROWSER_WORKER_TOOL_NAMES } from '../../src/browser-worker/tool-catalog.js'
import { createCordisHarness } from '../helpers/cordis-harness.js'
import { getFreeLoopbackPort } from '../helpers/network.js'

describe('keyless model-visible tool catalog', () => {
  it('matches the reviewed DSH schema snapshot', async () => {
    const harness = await createCordisHarness({
      host: '127.0.0.1',
      port: await getFreeLoopbackPort(),
      authToken: '0123456789abcdef0123456789abcdef',
      allowedExtensionIds: [],
      requestTimeoutMs: 30_000,
      heartbeatMs: 15_000,
      maxPendingRequests: 64,
      maxSessions: 4,
      maxMessageBytes: 8 * 1024 * 1024,
      artifactDir: '.test-artifacts',
      artifactMaxBytes: 256 * 1024 * 1024,
      artifactTtlHours: 24,
    })
    try {
      const parent = harness.ctx.agentLoop.create(SessionId('snapshot-parent'), {
        provider: 'snapshot', model: 'snapshot',
      })
      const browserWorker = harness.ctx.agentLoop.create(SessionId('snapshot-browser-worker'), {
        provider: 'snapshot',
        model: 'snapshot',
        subagentDepth: 1,
        browserWorkerTaskId: 'browser-task:snapshot' as BrowserTaskId,
      })
      browserWorker.ctx.tools.restrict({ allow: BROWSER_WORKER_TOOL_NAMES })
      expect({
        parent: harness.ctx.tools.schemas(parent),
        browserWorker: harness.ctx.tools.schemas(browserWorker),
      }).toMatchSnapshot()
    } finally {
      await harness.dispose()
    }
  })
})
