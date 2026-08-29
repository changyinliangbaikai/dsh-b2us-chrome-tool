import type {
  LocatorLimitation,
  LocatorStrategy,
  LocatorStability,
  VerifiedLocatorCandidate,
} from '../../domain/locators.js'
import { LOCATOR_FORMATS, type LocatorFormat } from '../../domain/locators.js'
import { ExtensionError } from '../shared/errors.js'
import { stringField } from '../shared/payload.js'
import { ElementRegistry } from './element-registry.js'

export interface ContentLocatorResult {
  scope: 'document' | 'shadow-root'
  recommended: VerifiedLocatorCandidate
  candidates: VerifiedLocatorCandidate[]
  shadowPath?: VerifiedLocatorCandidate[]
  limitations: LocatorLimitation[]
}

interface SelectorSource {
  value: string
  stability: LocatorStability
  strategy: LocatorStrategy
}

const TEST_ATTRIBUTES = ['data-testid', 'data-test', 'data-qa', 'data-cy'] as const

/** Generate selectors and prove each one resolves to exactly the observed live element. */
export function createElementLocator(
  registry: ElementRegistry,
  payload: Record<string, unknown>,
): ContentLocatorResult {
  const ref = stringField(payload, 'ref', { maxLength: 200 }) ?? ''
  const formats = locatorFormats(payload.formats)
  const element = registry.resolve(ref)
  const root = element.getRootNode()
  if (!(root instanceof Document) && !(root instanceof ShadowRoot)) {
    throw new ExtensionError('LOCATOR_UNAVAILABLE', 'Element does not belong to a supported DOM root.')
  }
  const shadowPath = root instanceof ShadowRoot ? shadowHostPath(root) : undefined
  const candidates: VerifiedLocatorCandidate[] = []
  if (formats.includes('css')) addCssCandidates(candidates, element, root)
  if (formats.includes('xpath') && root instanceof Document) {
    addXPathCandidates(candidates, element, root)
  }
  if (candidates.length === 0) {
    throw new ExtensionError(
      'LOCATOR_UNAVAILABLE',
      root instanceof ShadowRoot
        ? 'XPath cannot address an element inside an open Shadow Root; request CSS.'
        : 'No unique verified locator could be generated for this element.',
    )
  }
  const recommended = candidates[0]
  if (!recommended) throw new ExtensionError('LOCATOR_UNAVAILABLE', 'No locator is available.')
  const limitations: LocatorLimitation[] = root instanceof ShadowRoot && formats.includes('xpath')
    ? ['XPATH_UNAVAILABLE_IN_SHADOW_ROOT']
    : []
  return {
    scope: root instanceof ShadowRoot ? 'shadow-root' : 'document',
    recommended,
    candidates,
    ...(shadowPath === undefined ? {} : { shadowPath }),
    limitations,
  }
}

function locatorFormats(value: unknown): LocatorFormat[] {
  if (value === undefined) return [...LOCATOR_FORMATS]
  if (
    !Array.isArray(value)
    || value.length < 1
    || value.length > LOCATOR_FORMATS.length
    || !value.every(item => LOCATOR_FORMATS.includes(item as never))
    || new Set(value).size !== value.length
  ) {
    throw new ExtensionError('INVALID_PAYLOAD', 'formats must contain unique css and/or xpath values.')
  }
  return value as LocatorFormat[]
}

function addCssCandidates(
  candidates: VerifiedLocatorCandidate[],
  element: Element,
  root: Document | ShadowRoot,
): void {
  for (const source of cssSources(element)) {
    if (candidates.length >= 4) break
    const matches = queryCss(root, source.value)
    if (matches.length === 1 && matches[0] === element) {
      addCandidate(candidates, 'css', source)
    }
  }
}

function addXPathCandidates(
  candidates: VerifiedLocatorCandidate[],
  element: Element,
  root: Document,
): void {
  for (const source of xpathSources(element)) {
    if (candidates.filter(candidate => candidate.type === 'xpath').length >= 4) break
    const matches = queryXPath(root, source.value)
    if (matches.length === 1 && matches[0] === element) {
      addCandidate(candidates, 'xpath', source)
    }
  }
}

function cssSources(element: Element): SelectorSource[] {
  const tag = element.tagName.toLowerCase()
  const sources: SelectorSource[] = []
  addAttributeSources(sources, element, tag, 'css')
  const classes = [...element.classList].filter(value => stableValue(value, true)).slice(0, 3)
  if (classes.length > 0) {
    sources.push({
      value: `${tag}${classes.map(value => `[class~=${cssString(value)}]`).join('')}`,
      stability: 'medium',
      strategy: 'class',
    })
  }
  sources.push({ value: structuralCss(element), stability: 'low', strategy: 'structural' })
  return sources
}

function xpathSources(element: Element): SelectorSource[] {
  const tag = element.tagName.toLowerCase()
  const sources: SelectorSource[] = []
  addAttributeSources(sources, element, tag, 'xpath')
  sources.push({ value: structuralXPath(element), stability: 'low', strategy: 'structural' })
  return sources
}

function addAttributeSources(
  sources: SelectorSource[],
  element: Element,
  tag: string,
  format: LocatorFormat,
): void {
  const id = element.getAttribute('id')
  if (id && stableValue(id, true)) sources.push(attributeSource(tag, 'id', id, 'high', 'id', format))
  for (const name of TEST_ATTRIBUTES) {
    const value = element.getAttribute(name)
    if (value && stableValue(value, false)) {
      sources.push(attributeSource(tag, name, value, 'high', 'test-attribute', format))
    }
  }
  for (const [name, stability, strategy] of [
    ['name', 'medium', 'name'],
    ['aria-label', 'medium', 'aria-label'],
  ] as const) {
    const value = element.getAttribute(name)
    if (value && stableValue(value, false)) {
      sources.push(attributeSource(tag, name, value, stability, strategy, format))
    }
  }
}

function attributeSource(
  tag: string,
  name: string,
  value: string,
  stability: LocatorStability,
  strategy: LocatorStrategy,
  format: LocatorFormat,
): SelectorSource {
  return {
    value: format === 'css'
      ? `${tag}[${name}=${cssString(value)}]`
      : `//${tag}[@${name}=${xpathLiteral(value)}]`,
    stability,
    strategy,
  }
}

function shadowHostPath(initial: ShadowRoot): VerifiedLocatorCandidate[] {
  const path: VerifiedLocatorCandidate[] = []
  let root: Document | ShadowRoot = initial
  while (root instanceof ShadowRoot) {
    const host: Element = root.host
    const parentRoot: Node = host.getRootNode()
    if (!(parentRoot instanceof Document) && !(parentRoot instanceof ShadowRoot)) {
      throw new ExtensionError('LOCATOR_UNAVAILABLE', 'Shadow host has an unsupported root.')
    }
    const candidate = firstVerifiedCss(host, parentRoot)
    if (!candidate) throw new ExtensionError('LOCATOR_UNAVAILABLE', 'Shadow host is not uniquely addressable.')
    path.unshift(candidate)
    root = parentRoot
    if (path.length > 8) throw new ExtensionError('LOCATOR_UNAVAILABLE', 'Shadow Root nesting is too deep.')
  }
  return path
}

function firstVerifiedCss(
  element: Element,
  root: Document | ShadowRoot,
): VerifiedLocatorCandidate | undefined {
  for (const source of cssSources(element)) {
    const matches = queryCss(root, source.value)
    if (matches.length === 1 && matches[0] === element) {
      return candidate('css', source)
    }
  }
  return undefined
}

function structuralCss(element: Element): string {
  const root = element.getRootNode()
  const parts: string[] = []
  let current: Element | null = element
  while (current && current.getRootNode() === root) {
    const tag = current.tagName.toLowerCase()
    const siblings = current.parentElement
      ? [...current.parentElement.children].filter(item => item.tagName === current?.tagName)
      : [current]
    parts.unshift(`${tag}:nth-of-type(${siblings.indexOf(current) + 1})`)
    current = current.parentElement
  }
  return parts.join(' > ').slice(-2048)
}

function structuralXPath(element: Element): string {
  const parts: string[] = []
  let current: Element | null = element
  while (current) {
    const tag = current.tagName.toLowerCase()
    const siblings = current.parentElement
      ? [...current.parentElement.children].filter(item => item.tagName === current?.tagName)
      : [current]
    parts.unshift(`${tag}[${siblings.indexOf(current) + 1}]`)
    current = current.parentElement
  }
  return `/${parts.join('/')}`.slice(-2048)
}

function queryCss(root: Document | ShadowRoot, selector: string): Element[] {
  try {
    return [...root.querySelectorAll(selector)]
  } catch {
    return []
  }
}

function queryXPath(root: Document, selector: string): Node[] {
  try {
    const result = root.evaluate(selector, root, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE)
    return Array.from({ length: result.snapshotLength }, (_, index) => result.snapshotItem(index))
      .filter((node): node is Node => node !== null)
  } catch {
    return []
  }
}

function addCandidate(
  candidates: VerifiedLocatorCandidate[],
  type: LocatorFormat,
  source: SelectorSource,
): void {
  if (!candidates.some(item => item.type === type && item.value === source.value)) {
    candidates.push(candidate(type, source))
  }
}

function candidate(type: LocatorFormat, source: SelectorSource): VerifiedLocatorCandidate {
  return { type, matchCount: 1, verified: true, ...source }
}

function stableValue(value: string, strict: boolean): boolean {
  const normalized = value.trim()
  if (normalized !== value || value.length > 160 || /[\u0000-\u001f\u007f]/.test(value)) return false
  if (
    /\b(?:password|passwd|pwd|token|api[ _-]?key|secret)\b\s*[:=]/i.test(value)
    || /\bbearer\s+[A-Za-z0-9._~+\/-]+/i.test(value)
    || /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(value)
  ) return false
  if (!strict) return true
  return !(
    /[0-9a-f]{16,}/i.test(value)
    || /\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/i.test(value)
    || /\d{6,}/.test(value)
    || /^[A-Za-z0-9_-]{24,}$/.test(value)
  )
}

function cssString(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\a ')}"`
}

function xpathLiteral(value: string): string {
  if (!value.includes("'")) return `'${value}'`
  if (!value.includes('"')) return `"${value}"`
  return `concat(${value.split("'").map(part => `'${part}'`).join(', "\'", ')})`
}
