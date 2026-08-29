import { ExtensionError } from '../shared/errors.js'
import type { ElementDescriptor, FrameObservation } from '../types.js'

export interface ElementTarget {
  tabId: number
  frameId: number
  documentId: string
  documentUrl: string
  documentOrigin: string
  parentFrameId: number
  snapshotId: string
  ref: string
}

export class RefDirectory {
  private readonly targets = new Map<string, ElementTarget>()

  resetTab(tabId: number): void {
    for (const [ref, target] of this.targets) {
      if (target.tabId === tabId) this.targets.delete(ref)
    }
  }

  registerFrame(tabId: number, frame: Pick<
    FrameObservation,
    'frameId' | 'parentFrameId' | 'documentId' | 'url' | 'origin' | 'snapshotId'
  > & { elements: ElementDescriptor[] }): void {
    for (const element of frame.elements) {
      this.targets.set(element.ref, {
        tabId,
        frameId: frame.frameId,
        parentFrameId: frame.parentFrameId,
        documentId: frame.documentId,
        documentUrl: frame.url,
        documentOrigin: frame.origin,
        snapshotId: frame.snapshotId,
        ref: element.ref,
      })
    }
  }

  resolve(tabId: number, ref: string): ElementTarget {
    const target = this.targets.get(ref)
    if (!target || target.tabId !== tabId) {
      throw new ExtensionError('STALE_REF', 'Element reference is stale; observe the page again.')
    }
    return target
  }
}
