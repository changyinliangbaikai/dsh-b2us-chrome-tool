const SENSITIVE_KEY = /(?:authorization|cookie|set-cookie|password|passwd|pwd|secret|token|access.?token|refresh.?token|api.?key|credential|assertion|signature|sig|ticket|session|otp|cvv|cvc|code|jwt)/i
const SENSITIVE_PATH_SEGMENT = /(?:^|[\/_.-])(?:login|logon|sign-?in|oauth2?|auth(?:entication)?|authorize|authorization|token|sso|password|passwd|session)(?:$|[\/_.-])/i

export function isSensitiveNetworkUrl(value: string): boolean {
  try {
    const url = new URL(value)
    if (SENSITIVE_PATH_SEGMENT.test(`${url.hostname}${url.pathname}`)) return true
    return [...url.searchParams.keys()].some(key => SENSITIVE_KEY.test(key))
  } catch {
    return SENSITIVE_PATH_SEGMENT.test(value) || SENSITIVE_KEY.test(value)
  }
}

export function redactUrl(value: string): string {
  try {
    const url = new URL(value)
    if (url.username) url.username = '[REDACTED]'
    if (url.password) url.password = '[REDACTED]'
    for (const key of [...url.searchParams.keys()]) {
      if (SENSITIVE_KEY.test(key)) url.searchParams.set(key, '[REDACTED]')
    }
    const fragment = new URLSearchParams(url.hash.startsWith('#') ? url.hash.slice(1) : url.hash)
    let fragmentChanged = false
    for (const key of [...fragment.keys()]) {
      if (!SENSITIVE_KEY.test(key)) continue
      fragment.set(key, '[REDACTED]')
      fragmentChanged = true
    }
    if (fragmentChanged) url.hash = fragment.toString()
    return url.href
  } catch {
    return value.replace(/([?&](?:token|password|secret|code|session)[^=]*=)[^&#]*/gi, '$1[REDACTED]')
  }
}

export function redactHeaders(headers: Record<string, unknown>): Record<string, string> {
  const result: Record<string, string> = {}
  for (const [name, value] of Object.entries(headers)) {
    result[name] = SENSITIVE_KEY.test(name) ? '[REDACTED]' : String(value)
  }
  return result
}

export function redactBody(body: string): string {
  const trimmed = body.trim()
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      return JSON.stringify(redactJson(JSON.parse(body) as unknown))
    } catch {
      // Fall back to conservative text redaction.
    }
  }
  return body
    .replace(/(Bearer\s+)[A-Za-z0-9._~+\/-]+=*/gi, '$1[REDACTED]')
    .replace(/((?:password|passwd|pwd|secret|token|api[_-]?key|session|otp|cvv|cvc)\s*[=:]\s*)[^\s&;,]+/gi, '$1[REDACTED]')
}

function redactJson(value: unknown, key = ''): unknown {
  if (SENSITIVE_KEY.test(key)) return '[REDACTED]'
  if (Array.isArray(value)) return value.map(item => redactJson(item))
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([childKey, child]) => [childKey, redactJson(child, childKey)]),
    )
  }
  if (typeof value === 'string') {
    return value.replace(/Bearer\s+[A-Za-z0-9._~+\/-]+=*/gi, 'Bearer [REDACTED]')
  }
  return value
}
