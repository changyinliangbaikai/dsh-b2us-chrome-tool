import { describe, expect, it } from 'vitest'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { ToolExecutionInput } from '@deepseek-ai/dsh-tools'
import { WebSocketBridge } from '../../src/bridge/websocket-bridge.js'
import type { Config as PluginConfig, ResolvedConfig } from '../../src/config/schema.js'
import { createCordisHarness } from '../helpers/cordis-harness.js'
import { getFreeLoopbackPort } from '../helpers/network.js'

const TOKEN = '0123456789abcdef0123456789abcdef'

function pluginConfig(port: number): PluginConfig {
  return {
    host: '127.0.0.1',
    port,
    authToken: TOKEN,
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

describe('real Cordis plugin fiber lifecycle', () => {
  it('registers tools on activation, unregisters them on disposal, and releases the port', async () => {
    const port = await getFreeLoopbackPort()
    const config = pluginConfig(port)
    const harness = await createCordisHarness(config)

    expect(harness.ctx.tools.schemas().map(schema => schema.name)).toHaveLength(24)
    expect(harness.routes.map(route => route.path)).toEqual([
      '/dsh-auto-chrome-tool/status.json',
      '/dsh-auto-chrome-tool/extension.zip',
    ])
    for (const route of harness.routes) {
      let statusCode: number | undefined
      const req = {
        method: 'GET',
        headers: { host: '127.0.0.1:4173', origin: 'http://127.0.0.1:4173' },
      } as IncomingMessage
      const res = {
        writeHead(status: number) {
          statusCode = status
          return this
        },
        end() { return this },
      } as unknown as ServerResponse
      await route.handler(req, res)
      expect(statusCode).toBe(200)
    }
    expect(harness.pluginFiber.state).toBe(2)

    const execution = (
      callId: string,
      name: string,
      args: unknown,
    ): ToolExecutionInput => ({
      callId: callId as ToolExecutionInput['callId'],
      name,
      arguments: args,
      signal: new AbortController().signal,
    })
    await expect(harness.ctx.tools.execute(execution('status-1', 'browser_status', {})))
      .resolves.toMatchObject({
        isError: false,
        value: { state: 'listening', pendingRequests: 0, sessions: [] },
      })
    await expect(harness.ctx.tools.execute(execution('invalid-1', 'browser_tabs_open', {})))
      .resolves.toMatchObject({ isError: true })

    await harness.pluginFiber.dispose()
    expect(harness.ctx.tools.schemas()).toEqual([])
    expect(harness.routes).toEqual([])
    await expect(harness.ctx.tools.execute(execution('missing-1', 'browser_status', {})))
      .resolves.toMatchObject({ isError: true })

    const probe = new WebSocketBridge({ ...config, enabled: true } as ResolvedConfig)
    await expect(probe.start()).resolves.toBeUndefined()
    await probe.stop()
    await harness.dispose()
  })

  it('publishes a token-free disabled pairing snapshot when no bridge token is configured', async () => {
    const config = pluginConfig(await getFreeLoopbackPort())
    config.authToken = ''
    const harness = await createCordisHarness(config)
    let body: Uint8Array | undefined
    const req = {
      method: 'GET',
      headers: { host: '127.0.0.1:4173', origin: 'http://127.0.0.1:4173' },
    } as IncomingMessage
    const res = {
      writeHead() { return this },
      end(value?: Uint8Array) {
        body = value
        return this
      },
    } as unknown as ServerResponse
    await harness.routes[0]?.handler(req, res)
    expect(JSON.parse(new TextDecoder().decode(body))).toMatchObject({
      bridge: { state: 'disabled' },
      pairing: { enabled: false },
    })
    expect(JSON.parse(new TextDecoder().decode(body)).pairing).not.toHaveProperty('token')
    await harness.dispose()
  })
})
