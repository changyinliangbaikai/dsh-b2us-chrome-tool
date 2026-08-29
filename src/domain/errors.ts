export class BridgeError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly details?: unknown,
  ) {
    super(message)
    this.name = 'BridgeError'
  }
}

export class ProtocolError extends BridgeError {
  constructor(message: string, details?: unknown) {
    super(message, 'PROTOCOL_ERROR', details)
    this.name = 'ProtocolError'
  }
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
