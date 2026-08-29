import { defineTool, type ToolDefinition, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { ArtifactDeliverableRequest } from '../domain/artifacts.js'
import { ARTIFACT_KINDS } from '../domain/artifacts.js'
import type { BrowserTaskInput } from '../browser-worker/state-store.js'
import {
  BROWSER_DELEGATE_OUTPUT_SPEC,
  type BrowserDelegateResult,
} from '../browser-worker/output.js'
import { BROWSER_DELEGATE_TOOL } from '../browser-worker/tool-catalog.js'
import { validatePortableRelativePath } from '../services/artifact-delivery.js'

export interface BrowserTaskRunner {
  run(input: BrowserTaskInput, exec: ToolRunContext): Promise<BrowserDelegateResult>
}

export function createDelegateTool(runner: BrowserTaskRunner): ToolDefinition {
  return defineTool({
    name: BROWSER_DELEGATE_TOOL,
    description: 'Delegate a complete browser goal to an isolated Browser Worker. Declare deliverables whenever the user asks to save, export, or download an artifact: the Worker creates an opaque artifact and the trusted host delivers it relative to the initiating session cwd. Never place plaintext credentials or host output paths in goal/constraints.',
    parameters: {
      goal: { type: 'string', required: true, description: 'Complete browser goal and success condition. Must not contain plaintext credentials or filesystem delivery instructions.' },
      constraints: { type: 'array', items: { type: 'string' }, description: 'Optional safety or scope constraints; never include secrets.' },
      deliverables: {
        type: 'array',
        description: 'Optional trusted artifact delivery requests. Use one unique purpose per required screenshot, download, trace, or captured body.',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            purpose: { type: 'string', required: true, description: 'Stable semantic purpose the Worker will attach to the created artifact.' },
            kind: {
              type: 'string',
              enum: ARTIFACT_KINDS,
              required: true,
            },
            destination: {
              type: 'object',
              additionalProperties: false,
              required: true,
              properties: {
                scope: { type: 'string', enum: ['session-cwd'], required: true },
                relativePath: { type: 'string', description: 'Portable relative path under the initiating session cwd. Omit to use a safe generated name.' },
              },
            },
            collision: {
              type: 'string',
              enum: ['error', 'rename'],
              description: 'Default error: never overwrite. rename appends a numeric suffix.',
            },
            required: { type: 'boolean', description: 'Default true. A failed required delivery makes the overall result partial.' },
          },
        },
      },
      tabId: { type: 'integer', description: 'Optional existing Chrome tab id to start from.' },
      sessionId: { type: 'string', description: 'Optional bridge session id from browser_status.' },
    },
    output: {
      schema: BROWSER_DELEGATE_OUTPUT_SPEC,
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(args, exec) {
      if (args.goal.trim().length === 0 || args.goal.length > 2000) {
        throw new TypeError('goal must contain between 1 and 2000 characters.')
      }
      const constraints = args.constraints ?? []
      if (constraints.length > 16
        || constraints.some(item => item.trim().length === 0 || item.length > 500)) {
        throw new TypeError('constraints must contain at most 16 non-empty strings of at most 500 characters.')
      }
      rejectPlaintextSecrets([args.goal, ...constraints])
      if (args.tabId !== undefined && (!Number.isSafeInteger(args.tabId) || args.tabId <= 0)) {
        throw new TypeError('tabId must be a positive safe integer.')
      }
      if (args.sessionId !== undefined && (args.sessionId.length === 0 || args.sessionId.length > 200)) {
        throw new TypeError('sessionId must contain between 1 and 200 characters.')
      }
      const deliverables = normalizeDeliverables(args.deliverables ?? [])
      return runner.run({
        goal: args.goal,
        constraints: [...constraints],
        deliverables,
        ...(args.tabId === undefined ? {} : { tabId: args.tabId }),
        ...(args.sessionId === undefined ? {} : { sessionId: args.sessionId }),
      }, exec)
    },
  })
}

function normalizeDeliverables(
  values: readonly {
    purpose: string
    kind: ArtifactDeliverableRequest['kind']
    destination: { scope: 'session-cwd'; relativePath?: string }
    collision?: ArtifactDeliverableRequest['collision']
    required?: boolean
  }[],
): ArtifactDeliverableRequest[] {
  if (values.length > 8) throw new TypeError('deliverables must contain at most 8 requests.')
  const purposes = new Set<string>()
  return values.map((value) => {
    const purpose = value.purpose.trim()
    if (purpose.length === 0 || purpose.length > 120) {
      throw new TypeError('deliverable purpose must contain between 1 and 120 characters.')
    }
    if (purposes.has(purpose)) throw new TypeError('deliverable purposes must be unique.')
    purposes.add(purpose)
    if (value.destination.relativePath !== undefined) {
      validatePortableRelativePath(value.destination.relativePath)
    }
    return {
      purpose,
      kind: value.kind,
      destination: {
        scope: 'session-cwd',
        ...(value.destination.relativePath === undefined
          ? {}
          : { relativePath: value.destination.relativePath }),
      },
      collision: value.collision ?? 'error',
      required: value.required ?? true,
    }
  })
}

function rejectPlaintextSecrets(values: readonly string[]): void {
  const assignment = /(?:\b(?:password|passwd|pwd|token|api[ _-]?key|secret)\b|密码|令牌|密钥)\s*[:：=]\s*\S+/i
  if (values.some(value => assignment.test(value))) {
    throw new TypeError('browser_delegate_task must not contain plaintext credentials; use Chrome autofill or a trusted credential capability.')
  }
}
