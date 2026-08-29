import type { JsonValue } from '../domain/json.js'

export const sessionParameter = {
  sessionId: {
    type: 'string',
    description: 'Optional bridge session id from browser_status; omit to use the active Chrome extension session.',
  },
} as const

export const tabIdParameter = {
  tabId: {
    type: 'integer',
    required: true,
    description: 'Chrome tab id returned by browser_tabs_list or browser_tabs_open.',
  },
} as const

export const jsonOutput = {
  schema: { type: 'json' } as const,
  render: (_args: unknown, value: JsonValue) => [{
    type: 'text' as const,
    text: JSON.stringify(value),
  }],
}

export const screenshotOutput = {
  schema: { type: 'json' } as const,
  render: (_args: unknown, value: JsonValue) => [{
    type: 'text' as const,
    text: artifactSummary('Screenshot', value),
  }],
}

export const networkBodyOutput = {
  schema: { type: 'json' } as const,
  render: (_args: unknown, value: JsonValue) => [{
    type: 'text' as const,
    text: networkBodySummary(value),
  }],
}

export function callOptions(sessionId?: string, timeoutMs?: number): {
  sessionId?: string
  timeoutMs?: number
} {
  return {
    ...(sessionId === undefined ? {} : { sessionId }),
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  }
}

export function assertRange(value: number | undefined, name: string, min: number, max: number): void {
  if (value !== undefined && (!Number.isFinite(value) || value < min || value > max)) {
    throw new TypeError(`${name} must be between ${min} and ${max}.`)
  }
}

function artifactSummary(label: string, value: JsonValue): string {
  const artifact = artifactFrom(value)
  if (!artifact) return JSON.stringify(value)
  return `${label} artifact ${artifact.id} created (${artifact.mimeType}, ${artifact.byteLength} bytes; suggested name ${artifact.suggestedName}).`
}

function networkBodySummary(value: JsonValue): string {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return JSON.stringify(value)
  const body = typeof value.bodyPreview === 'string' ? value.bodyPreview : undefined
  const artifact = artifactFrom(value)
  const lines: string[] = []
  if (artifact) lines.push(`Response body artifact ${artifact.id} created (${artifact.mimeType}, ${artifact.byteLength} bytes; suggested name ${artifact.suggestedName}).`)
  if (body !== undefined && value.base64Encoded !== true) lines.push(body)
  return lines.length > 0 ? lines.join('\n') : JSON.stringify(value)
}

function artifactFrom(value: JsonValue): {
  id: string
  mimeType: string
  byteLength: number
  suggestedName: string
} | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const artifact = value.artifact
  if (typeof artifact !== 'object' || artifact === null || Array.isArray(artifact)) return undefined
  if (
    typeof artifact.id !== 'string'
    || typeof artifact.mimeType !== 'string'
    || typeof artifact.byteLength !== 'number'
    || typeof artifact.suggestedName !== 'string'
  ) return undefined
  return {
    id: artifact.id,
    mimeType: artifact.mimeType,
    byteLength: artifact.byteLength,
    suggestedName: artifact.suggestedName,
  }
}
