import { ExtensionError } from '../shared/errors.js'
import { accessibleName, elementType, isDisabled, roleFor } from './dom-utils.js'

interface RegisteredElement {
  element: Element
  fingerprint: string
}

export class ElementRegistry {
  private snapshotId = ''
  private readonly elements = new Map<string, RegisteredElement>()

  beginSnapshot(): string {
    this.elements.clear()
    this.snapshotId = crypto.randomUUID()
    return this.snapshotId
  }

  register(element: Element, index: number): string {
    const ref = `r_${this.snapshotId}_${index.toString(36)}`
    this.elements.set(ref, {
      element,
      fingerprint: fingerprintOf(element),
    })
    return ref
  }

  resolve(ref: string): Element {
    const registered = this.elements.get(ref)
    if (
      !registered
      || !ref.startsWith(`r_${this.snapshotId}_`)
      || !registered.element.isConnected
      || registered.element.ownerDocument !== document
      || registered.fingerprint !== fingerprintOf(registered.element)
    ) {
      throw new ExtensionError('STALE_REF', 'Element reference is stale; observe the page again.')
    }
    return registered.element
  }

  known(ref: string): Element | undefined {
    return this.elements.get(ref)?.element
  }
}

/**
 * Bind a ref to the semantics the Worker actually observed. Unrelated page
 * mutations must not invalidate it, while a reused node whose meaning or
 * navigation target changed must be observed again before interaction.
 */
function fingerprintOf(element: Element): string {
  return JSON.stringify([
    element.tagName.toLowerCase(),
    roleFor(element),
    accessibleName(element),
    elementType(element) ?? '',
    isDisabled(element),
    element.getAttribute('href') ?? '',
    element.getAttribute('target') ?? '',
    element.getAttribute('download') ?? '',
    element.getAttribute('formaction') ?? '',
    element.getAttribute('onclick') ?? '',
    element.getAttribute('aria-haspopup') ?? '',
    element.getAttribute('aria-controls') ?? '',
  ])
}
