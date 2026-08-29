import { delegationDepthOf } from '@deepseek-ai/dsh-subagent'
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import { BROWSER_ARTIFACT_DELIVER_TOOL } from '../browser-worker/tool-catalog.js'
import type { ArtifactDeliveryCoordinator } from '../services/artifact-delivery.js'

const DELIVERY_OUTPUT_SPEC = {
  type: 'object',
  additionalProperties: false,
  properties: {
    purpose: { type: 'string', required: true },
    artifactId: { type: 'string' },
    required: { type: 'boolean', required: true },
    status: { type: 'string', enum: ['delivered', 'failed'], required: true },
    relativePath: { type: 'string' },
    path: { type: 'string' },
    errorCode: { type: 'string' },
    message: { type: 'string' },
  },
} as const

/** Trusted delivery-only retry; it never starts a Browser Worker or repeats page actions. */
export function createArtifactDeliveryTool(
  delivery: ArtifactDeliveryCoordinator,
): ToolDefinition {
  return defineTool({
    name: BROWSER_ARTIFACT_DELIVER_TOOL,
    description: 'Retry trusted host delivery for a verified artifact returned by an earlier browser_delegate_task result. Use this after status=partial; it never repeats browser actions and never overwrites an existing file by default.',
    parameters: {
      artifactId: { type: 'string', required: true, description: 'Opaque verified artifact id from the earlier browser_delegate_task result.' },
      purpose: { type: 'string', required: true, description: 'Short semantic purpose for this delivery result.' },
      destination: {
        type: 'object',
        additionalProperties: false,
        required: true,
        properties: {
          scope: { type: 'string', enum: ['session-cwd'], required: true },
          relativePath: { type: 'string', description: 'Portable relative path under this initiating session cwd. Omit for the safe suggested name.' },
        },
      },
      collision: {
        type: 'string',
        enum: ['error', 'rename'],
        description: 'Default error: never overwrite. rename appends a numeric suffix.',
      },
    },
    output: {
      schema: DELIVERY_OUTPUT_SPEC,
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(args, exec) {
      const agent = exec.agent
      if (agent === undefined || delegationDepthOf(agent) !== 0) {
        throw new Error('browser_artifact_deliver requires a top-level initiating Agent.')
      }
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(args.artifactId)) {
        throw new TypeError('artifactId must be a valid opaque artifact id.')
      }
      const purpose = args.purpose.trim()
      if (purpose.length === 0 || purpose.length > 120) {
        throw new TypeError('purpose must contain between 1 and 120 characters.')
      }
      return delivery.deliverGranted(
        agent.id,
        agent.session.header.cwd,
        args.artifactId,
        purpose,
        {
          scope: 'session-cwd',
          ...(args.destination.relativePath === undefined
            ? {}
            : { relativePath: args.destination.relativePath }),
        },
        args.collision ?? 'error',
      )
    },
  })
}
