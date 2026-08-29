const SENSITIVE_AUTOCOMPLETE = new Set([
  'current-password',
  'new-password',
  'one-time-code',
  'cc-number',
  'cc-csc',
  'cc-exp',
  'cc-exp-month',
  'cc-exp-year',
])

const SENSITIVE_NAME = /(?:pass(?:word)?|passwd|pwd|secret|token|otp|totp|cvv|cvc|security.?code|auth.?code)/i
const SENSITIVE_ATTRIBUTE = /(?:value|cookie|authorization|password|passwd|pwd|secret|token|otp|cvv|cvc)/i

export function isSensitiveElement(element: Element): boolean {
  if (!(element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement)) {
    return false
  }
  if (element instanceof HTMLInputElement && element.type.toLowerCase() === 'password') {
    return true
  }
  const autocomplete = element.autocomplete.trim().toLowerCase()
  if (autocomplete.split(/\s+/).some(token => SENSITIVE_AUTOCOMPLETE.has(token))) return true
  return [element.name, element.id, element.getAttribute('aria-label') ?? '']
    .some(value => SENSITIVE_NAME.test(value))
}

export function isSensitiveAttribute(name: string): boolean {
  return SENSITIVE_ATTRIBUTE.test(name)
}
