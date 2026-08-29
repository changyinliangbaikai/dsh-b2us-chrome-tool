const INTERACTIVE_SELECTOR = [
  'a[href]',
  'button',
  'input:not([type="hidden"])',
  'textarea',
  'select',
  'summary',
  '[contenteditable="true"]',
  '[role]',
  '[tabindex]:not([tabindex="-1"])',
].join(',')

export function collectInteractiveElements(limit: number): Element[] {
  const roots = collectOpenRoots(document)
  const elements: Element[] = []
  const seen = new Set<Element>()
  for (const root of roots) {
    for (const element of root.querySelectorAll(INTERACTIVE_SELECTOR)) {
      if (seen.has(element) || !isVisible(element)) continue
      seen.add(element)
      elements.push(element)
      if (elements.length >= limit) return elements
    }
  }
  return elements
}

export function isVisible(element: Element): boolean {
  if (!element.isConnected) return false
  const style = getComputedStyle(element)
  if (
    style.display === 'none'
    || style.visibility === 'hidden'
    || style.visibility === 'collapse'
    || Number(style.opacity) === 0
  ) return false
  const rect = element.getBoundingClientRect()
  return rect.width > 0 && rect.height > 0
}

export function isDisabled(element: Element): boolean {
  if (
    element instanceof HTMLButtonElement
    || element instanceof HTMLInputElement
    || element instanceof HTMLTextAreaElement
    || element instanceof HTMLSelectElement
    || element instanceof HTMLOptionElement
  ) return element.disabled
  return element.getAttribute('aria-disabled') === 'true'
}

export function accessibleName(element: Element): string {
  const root = element.getRootNode() as Document | ShadowRoot
  const labelledBy = element.getAttribute('aria-labelledby')
  if (labelledBy) {
    const label = labelledBy
      .split(/\s+/)
      .map(id => root.querySelector(`#${cssEscape(id)}`)?.textContent?.trim() ?? '')
      .filter(Boolean)
      .join(' ')
    if (label) return compact(label)
  }
  const ariaLabel = element.getAttribute('aria-label')?.trim()
  if (ariaLabel) return compact(ariaLabel)
  if (isLabelledControl(element)) {
    const explicit = element.id
      ? root.querySelector<HTMLLabelElement>(`label[for="${cssEscape(element.id)}"]`)
      : null
    const wrapping = element.closest('label')
    const label = explicit?.innerText || wrapping?.innerText
    if (label) return compact(label)
  }
  const title = element.getAttribute('title')?.trim()
  const placeholder = element.getAttribute('placeholder')?.trim()
  const alt = element.getAttribute('alt')?.trim()
  const text = (element as HTMLElement).innerText?.trim() || element.textContent?.trim()
  return compact(title || placeholder || alt || text || roleFor(element))
}

export function roleFor(element: Element): string {
  const explicit = element.getAttribute('role')?.trim()
  if (explicit) return explicit
  if (element instanceof HTMLAnchorElement) return 'link'
  if (element instanceof HTMLButtonElement) return 'button'
  if (element instanceof HTMLTextAreaElement) return 'textbox'
  if (element instanceof HTMLSelectElement) return 'combobox'
  if (element instanceof HTMLInputElement) {
    const roles: Record<string, string> = {
      button: 'button',
      checkbox: 'checkbox',
      email: 'textbox',
      number: 'spinbutton',
      radio: 'radio',
      range: 'slider',
      search: 'searchbox',
      submit: 'button',
      tel: 'textbox',
      text: 'textbox',
      url: 'textbox',
    }
    return roles[element.type] ?? 'textbox'
  }
  if (element instanceof HTMLElement && element.isContentEditable) return 'textbox'
  return element.tagName.toLowerCase()
}

export function elementType(element: Element): string | undefined {
  if (element instanceof HTMLInputElement) return element.type
  if (element instanceof HTMLButtonElement) return element.type
  if (element instanceof HTMLSelectElement) return element.multiple ? 'select-multiple' : 'select-one'
  return undefined
}

export function hitTest(element: Element): boolean {
  const rect = element.getBoundingClientRect()
  const x = Math.max(0, Math.min(innerWidth - 1, rect.left + rect.width / 2))
  const y = Math.max(0, Math.min(innerHeight - 1, rect.top + rect.height / 2))
  let hit = document.elementFromPoint(x, y)
  while (hit?.shadowRoot) {
    const nested = hit.shadowRoot.elementFromPoint(x, y)
    if (!nested || nested === hit) break
    hit = nested
  }
  return hit !== null && (hit === element || element.contains(hit))
}

/**
 * Keep meaningful text beyond noisy prefixes without letting one rendered
 * token consume the complete observation/extraction budget.
 */
export function boundedVisiblePageText(maxChars: number): string {
  if (maxChars <= 0) return ''
  const tokens = (document.body?.innerText ?? '').split(/\s+/).filter(Boolean)
  const occurrences = new Map<string, number>()
  const accepted: string[] = []
  let length = 0
  let previous = ''
  let run = 0
  for (const token of tokens) {
    run = token === previous ? run + 1 : 1
    previous = token
    const seen = (occurrences.get(token) ?? 0) + 1
    occurrences.set(token, seen)
    if (run > 3 || (token.length >= 4 && seen > 8)) continue
    const separator = accepted.length === 0 ? 0 : 1
    const remaining = maxChars - length - separator
    if (remaining <= 0) break
    accepted.push(token.slice(0, remaining))
    length += separator + Math.min(token.length, remaining)
    if (token.length > remaining) break
  }
  return accepted.join(' ')
}

function collectOpenRoots(initial: Document | ShadowRoot): Array<Document | ShadowRoot> {
  const roots: Array<Document | ShadowRoot> = [initial]
  for (let index = 0; index < roots.length; index += 1) {
    const root = roots[index]
    if (!root) continue
    for (const element of root.querySelectorAll('*')) {
      if (element.shadowRoot) roots.push(element.shadowRoot)
    }
  }
  return roots
}

function isLabelledControl(element: Element): element is HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement {
  return element instanceof HTMLInputElement
    || element instanceof HTMLTextAreaElement
    || element instanceof HTMLSelectElement
}

function compact(value: string): string {
  return value.replace(/\s+/g, ' ').trim().slice(0, 300)
}

function cssEscape(value: string): string {
  return CSS.escape(value)
}
