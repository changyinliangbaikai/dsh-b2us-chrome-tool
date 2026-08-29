import type { JsonValue } from '../../domain/json.js'

export class ExtensionError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly details?: JsonValue,
  ) {
    super(message)
    this.name = 'ExtensionError'
  }
}

export function serializeExtensionError(error: unknown): {
  code: string
  message: string
  details?: JsonValue
} {
  if (error instanceof ExtensionError) {
    return {
      code: error.code,
      message: error.message,
      ...(error.details === undefined ? {} : { details: error.details }),
    }
  }
  return {
    code: 'INTERNAL_ERROR',
    message: error instanceof Error ? error.message : 'Unexpected extension error.',
  }
}

export function invariant(
  condition: unknown,
  code: string,
  message: string,
): asserts condition {
  if (!condition) throw new ExtensionError(code, message)
}
