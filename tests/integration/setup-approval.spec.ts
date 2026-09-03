import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import SubagentRuntime from '@deepseek-ai/dsh-subagent'
import TokenMeter from '@deepseek-ai/dsh-token-meter'
import type { ToolExecutionInput } from '@deepseek-ai/dsh-tools'
import ApprovalService, { type ApprovalOutcome } from '@deepseek-ai/dsh-user-approval'
import type { Session } from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as BrowserPlugin from '../../src/index.js'
import { EXTENSION_INSTALL_TOOL, EXTENSION_STATUS_TOOL } from '../../src/tools/setup.js'
import { getFreeLoopbackPort } from '../helpers/network.js'

const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map(path => rm(path, { recursive: true, force: true })))
})

function execution(callId: string, name: string, agent?: Agent): ToolExecutionInput {
  return {
    callId: callId as ToolExecutionInput['callId'],
    name,
    arguments: {},
    signal: new AbortController().signal,
    ...(agent ? { agent } : {}),
  }
}

describe('native DSH one-shot setup approval', () => {
  it('fails closed, honors reject/allow outcomes, and prepares only the allowed call', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-setup-approval-'))
    roots.push(root)
    const installDir = join(root, 'extension')
    const ctx = new Context()
    await mountAgentLoopTestDependencies(ctx)
    await ctx.plugin(AgentLoop, { agents: [] })
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SubagentRuntime)
    await ctx.plugin(TokenMeter)
    const auditEvents: Array<{ type: string; data: unknown }> = [
      { type: 'turn/start', data: { turn: 1 } },
    ]
    const session = {
      get seq() {
        return auditEvents.length
      },
      eventAt(seq: number) {
        return auditEvents[seq]
      },
      append(type: string, data: unknown) {
        auditEvents.push({ type, data })
      },
    } as unknown as Session
    const outcomes: ApprovalOutcome[] = ['rejected', 'allowed-once']
    const answer = vi.fn(async () => outcomes.shift() ?? 'unavailable')
    const removeAnswerer = ctx.on('approval/request', answer)
    const approvalFiber = ctx.plugin(ApprovalService, { policy: 'ask' })
    await approvalFiber
    const pluginFiber = ctx.plugin({
      name: BrowserPlugin.name,
      inject: BrowserPlugin.inject,
      Config: BrowserPlugin.Config,
      apply: BrowserPlugin.apply,
    }, {
      host: '127.0.0.1',
      port: await getFreeLoopbackPort(),
      authToken: '0123456789abcdef0123456789abcdef',
      allowedExtensionIds: [],
      requestTimeoutMs: 1_000,
      heartbeatMs: 1_000,
      maxPendingRequests: 8,
      maxSessions: 1,
      maxMessageBytes: 1024 * 1024,
      artifactDir: join(root, 'artifacts'),
      artifactMaxBytes: 16 * 1024 * 1024,
      artifactTtlHours: 1,
      chromeExecutablePath: process.execPath,
      extensionInstallDir: installDir,
      openChromeOnInstall: false,
    })
    await pluginFiber
    try {
      const agent = { session } as Agent

      await expect(ctx.tools.execute(execution('status', EXTENSION_STATUS_TOOL)))
        .resolves.toMatchObject({ isError: false, value: { state: 'install-required' } })
      expect(answer).not.toHaveBeenCalled()

      await expect(ctx.tools.execute(execution('agentless', EXTENSION_INSTALL_TOOL)))
        .resolves.toMatchObject({ isError: true })
      expect(answer).not.toHaveBeenCalled()

      await expect(ctx.tools.execute(execution('rejected', EXTENSION_INSTALL_TOOL, agent)))
        .resolves.toMatchObject({ isError: true })
      await expect(readFile(join(installDir, 'manifest.json')))
        .rejects.toMatchObject({ code: 'ENOENT' })

      await expect(ctx.tools.execute(execution('allowed', EXTENSION_INSTALL_TOOL, agent)))
        .resolves.toMatchObject({
          isError: false,
          value: { state: 'prepared-not-connected', changed: true, openedChrome: false },
        })
      expect(JSON.parse(String(await readFile(join(installDir, 'manifest.json')))))
        .toMatchObject({ manifest_version: 3 })
      expect(answer).toHaveBeenCalledTimes(2)
      expect(answer).toHaveBeenLastCalledWith(expect.objectContaining({
        agent,
        toolName: EXTENSION_INSTALL_TOOL,
        callId: 'allowed',
        reason: expect.stringContaining('Load unpacked confirmation'),
      }), expect.any(Function))
      expect(auditEvents.map(event => event.type)).toEqual([
        'turn/start',
        'approval/asked',
        'approval/decided',
        'approval/asked',
        'approval/decided',
      ])
      expect(auditEvents.at(-1)).toMatchObject({
        type: 'approval/decided',
        data: { outcome: 'allowed-once' },
      })
    } finally {
      await removeAnswerer()
      await ctx.fiber.dispose()
    }
  })
})
