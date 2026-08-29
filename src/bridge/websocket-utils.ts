import { createHmac, timingSafeEqual } from 'node:crypto'
import type { RawData, WebSocket, WebSocketServer } from 'ws'

export function rawText(raw: RawData): string {
  return typeof raw === 'string' ? raw : raw.toString('utf8')
}

export function parseExtensionOrigin(origin?: string): string | undefined {
  const match = /^chrome-extension:\/\/([a-p]{32})$/.exec(origin ?? '')
  return match?.[1]
}

export function hmacProof(token: string, transcript: string): string {
  return createHmac('sha256', token).update(transcript, 'utf8').digest('hex')
}

export function proofsEqual(actual: string, expected: string): boolean {
  const actualBytes = Buffer.from(actual)
  const expectedBytes = Buffer.from(expected)
  return actualBytes.length === expectedBytes.length
    && timingSafeEqual(actualBytes, expectedBytes)
}

export function serverClients(server: WebSocketServer | undefined): WebSocket[] {
  return server ? [...server.clients] : []
}
