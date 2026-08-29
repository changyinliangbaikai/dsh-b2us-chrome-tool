import { createServer } from 'node:net'

/**
 * Reserves an unused loopback port long enough for a test to discover it.
 *
 * There is an unavoidable gap between closing this probe and starting the
 * WebSocket server. Keeping this helper in one place makes it easy to replace
 * with native port-0 support if the bridge later exposes its bound address.
 */
export async function getFreeLoopbackPort(): Promise<number> {
  const server = createServer()

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })

  const address = server.address()
  if (!address || typeof address === 'string') {
    server.close()
    throw new Error('Failed to allocate a TCP test port.')
  }

  await new Promise<void>((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve())
  })
  return address.port
}
