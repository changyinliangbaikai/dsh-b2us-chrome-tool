import { describe, expect, it } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
import { apply, type PluginConfig } from '../../../src/index.js'
import { getFreeLoopbackPort } from '../../helpers/network.js'

interface HarnessFixture {
  ctx: Context
  tools: ToolDefinition[]
  dispose(): Promise<void>
}

function fixture(): HarnessFixture {
  const tools: ToolDefinition[] = []
  const disposers: Array<() => void | Promise<void>> = []
  const logger = { info: () => undefined, warn: () => undefined }
  const ctx = {
    tools: {
      register(tool: ToolDefinition) {
        tools.push(tool)
        return () => undefined
      },
      guard() {
        return () => undefined
      },
    },
    agents: { list: () => [] },
    subagents: { start: () => Promise.reject(new Error('not used')) },
    tokenMeter: { measure: () => ({ totalTokens: 0 }) },
    plugin: async () => ({ dispose: async () => undefined }),
    inject() {
      return () => undefined
    },
    async effect(execute: () => unknown) {
      const disposer = await execute()
      if (typeof disposer === 'function') disposers.push(disposer as () => void | Promise<void>)
    },
    on() {
      return () => undefined
    },
    logger: () => logger,
  } as unknown as Context
  return {
    ctx,
    tools,
    async dispose() {
      for (const dispose of disposers.reverse()) await dispose()
    },
  }
}

function config(port: number): PluginConfig {
  return {
    host: '127.0.0.1',
    port,
    authToken: '0123456789abcdef0123456789abcdef',
    allowedExtensionIds: [],
    requestTimeoutMs: 1_000,
    heartbeatMs: 1_000,
    maxPendingRequests: 8,
    maxSessions: 1,
    maxMessageBytes: 1024 * 1024,
    artifactDir: '.test-artifacts',
    artifactMaxBytes: 16 * 1024 * 1024,
    artifactTtlHours: 1,
  }
}

describe('DSH plugin apply lifecycle', () => {
  it('starts the bridge, registers all tools, and stops on effect disposal', async () => {
    const harness = fixture()
    await apply(harness.ctx, config(await getFreeLoopbackPort()))
    expect(harness.tools).toHaveLength(24)
    const status = harness.tools.find(tool => tool.name === 'browser_status')
    expect(status).toBeDefined()
    const exec = { signal: new AbortController().signal } as ToolRunContext
    await expect(status?.execute({}, exec)).resolves.toMatchObject({ state: 'listening' })

    await harness.dispose()
    await expect(status?.execute({}, exec)).resolves.toMatchObject({ state: 'stopped' })
  })
})
