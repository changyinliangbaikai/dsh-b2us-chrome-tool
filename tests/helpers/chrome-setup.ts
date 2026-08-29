import type { ChromeSetupService } from '../../src/services/chrome-setup-service.js'

export function inertChromeSetup(): ChromeSetupService {
  const fail = () => {
    throw new Error('The Chrome setup service should not execute in this test.')
  }
  return {
    currentStatus: fail,
    install: fail,
    status: fail,
  } as unknown as ChromeSetupService
}
