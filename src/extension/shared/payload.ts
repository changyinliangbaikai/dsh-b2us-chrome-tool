import { ExtensionError } from './errors.js'

export function numberField(
  payload: Record<string, unknown>,
  key: string,
  options: { min?: number; max?: number; optional?: boolean } = {},
): number | undefined {
  const value = payload[key]
  if (value === undefined && options.optional) return undefined
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new ExtensionError('INVALID_PAYLOAD', `${key} must be a finite number.`)
  }
  if (options.min !== undefined && value < options.min) {
    throw new ExtensionError('INVALID_PAYLOAD', `${key} must be at least ${options.min}.`)
  }
  if (options.max !== undefined && value > options.max) {
    throw new ExtensionError('INVALID_PAYLOAD', `${key} must be at most ${options.max}.`)
  }
  return value
}

export function integerField(
  payload: Record<string, unknown>,
  key: string,
  options: { min?: number; max?: number; optional?: boolean } = {},
): number | undefined {
  const value = numberField(payload, key, options)
  if (value !== undefined && !Number.isInteger(value)) {
    throw new ExtensionError('INVALID_PAYLOAD', `${key} must be an integer.`)
  }
  return value
}

export function stringField(
  payload: Record<string, unknown>,
  key: string,
  options: { optional?: boolean; allowEmpty?: boolean; maxLength?: number } = {},
): string | undefined {
  const value = payload[key]
  if (value === undefined && options.optional) return undefined
  if (typeof value !== 'string') {
    throw new ExtensionError('INVALID_PAYLOAD', `${key} must be a string.`)
  }
  if (!options.allowEmpty && value.length === 0) {
    throw new ExtensionError('INVALID_PAYLOAD', `${key} must not be empty.`)
  }
  if (options.maxLength !== undefined && value.length > options.maxLength) {
    throw new ExtensionError('INVALID_PAYLOAD', `${key} is too long.`)
  }
  return value
}

export function booleanField(
  payload: Record<string, unknown>,
  key: string,
  fallback: boolean,
): boolean {
  const value = payload[key]
  if (value === undefined) return fallback
  if (typeof value !== 'boolean') {
    throw new ExtensionError('INVALID_PAYLOAD', `${key} must be a boolean.`)
  }
  return value
}

export function enumField<const T extends readonly string[]>(
  payload: Record<string, unknown>,
  key: string,
  allowed: T,
  fallback?: T[number],
): T[number] | undefined {
  const value = payload[key]
  if (value === undefined) return fallback
  if (typeof value !== 'string' || !allowed.includes(value)) {
    throw new ExtensionError(
      'INVALID_PAYLOAD',
      `${key} must be one of: ${allowed.join(', ')}.`,
    )
  }
  return value as T[number]
}
