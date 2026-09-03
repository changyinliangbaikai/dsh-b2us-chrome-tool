import { describe, expect, it, vi } from 'vitest'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { Session, SessionId } from '@deepseek-ai/dsh-session'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { ArtifactDeliveryCoordinator } from '../../../src/services/artifact-delivery.js'
import { createArtifactDeliveryTool } from '../../../src/tools/artifact-delivery.js'

const ARTIFACT_ID = '77b35f6e-5e62-4a96-8e11-d067477838d3'
const delivered = {
  purpose: 'proof',
  artifactId: ARTIFACT_ID,
  required: true,
  status: 'delivered',
  relativePath: 'proof.png',
  path: '/work/proof.png',
} as const

function agent(depth = 0): Agent {
  const id = SessionId(`artifact-parent-${depth}`)
  return {
    id,
    options: depth === 0 ? {} : { subagentDepth: depth },
    session: Session.create(id, undefined, {
      version: 0,
      id,
      createdAt: Date.now(),
      isSeeded: false,
      cwd: '/work',
    }),
  } as unknown as Agent
}

function exec(value?: Agent): ToolRunContext {
  return {
    signal: new AbortController().signal,
    ...(value === undefined ? {} : { agent: value }),
  } as ToolRunContext
}

describe('browser_artifact_deliver', () => {
  it('forwards a parent-bound delivery retry with safe defaults and renders its result', async () => {
    const deliverGranted = vi.fn(async () => delivered)
    const tool = createArtifactDeliveryTool({
      deliverGranted,
    } as unknown as ArtifactDeliveryCoordinator)
    const parent = agent()
    await expect(tool.execute({
      artifactId: ARTIFACT_ID,
      purpose: ' proof ',
      destination: { scope: 'session-cwd' },
    }, exec(parent))).resolves.toEqual(delivered)
    expect(deliverGranted).toHaveBeenCalledWith(
      parent.id,
      '/work',
      ARTIFACT_ID,
      'proof',
      { scope: 'session-cwd' },
      'error',
    )
    expect(tool.output.render({}, delivered)).toEqual([{
      type: 'text',
      text: JSON.stringify(delivered),
    }])
  })

  it('forwards an explicit relative path and rename policy', async () => {
    const deliverGranted = vi.fn(async () => delivered)
    const tool = createArtifactDeliveryTool({
      deliverGranted,
    } as unknown as ArtifactDeliveryCoordinator)
    await tool.execute({
      artifactId: ARTIFACT_ID,
      purpose: 'proof',
      destination: { scope: 'session-cwd', relativePath: 'reports/proof.png' },
      collision: 'rename',
    }, exec(agent()))
    expect(deliverGranted).toHaveBeenCalledWith(
      expect.anything(),
      '/work',
      ARTIFACT_ID,
      'proof',
      { scope: 'session-cwd', relativePath: 'reports/proof.png' },
      'rename',
    )
  })

  it.each([
    [undefined, 'top-level'],
    [agent(1), 'top-level'],
  ] as const)('rejects a missing or delegated initiating Agent %#', async (value, message) => {
    const tool = createArtifactDeliveryTool({
      deliverGranted: vi.fn(),
    } as unknown as ArtifactDeliveryCoordinator)
    await expect(tool.execute({
      artifactId: ARTIFACT_ID,
      purpose: 'proof',
      destination: { scope: 'session-cwd' },
    }, exec(value))).rejects.toThrow(message)
  })

  it.each([
    [{ artifactId: 'invalid', purpose: 'proof', destination: { scope: 'session-cwd' } }, 'artifactId'],
    [{ artifactId: ARTIFACT_ID, purpose: ' ', destination: { scope: 'session-cwd' } }, 'purpose'],
    [{
      artifactId: ARTIFACT_ID,
      purpose: 'x'.repeat(121),
      destination: { scope: 'session-cwd' },
    }, 'purpose'],
  ] as const)('rejects invalid semantic input %#', async (args, message) => {
    const tool = createArtifactDeliveryTool({
      deliverGranted: vi.fn(),
    } as unknown as ArtifactDeliveryCoordinator)
    await expect(tool.execute(args, exec(agent()))).rejects.toThrow(message)
  })
})
