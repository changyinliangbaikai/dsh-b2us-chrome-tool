// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ElementRegistry } from '../../../src/extension/content/element-registry.js'
import { clickElement, clickNamedElement } from '../../../src/extension/content/interactions.js'

beforeEach(() => {
  document.body.innerHTML = ''
  Object.defineProperty(document, 'elementFromPoint', {
    configurable: true,
    value: () => null,
  })
})

function visibleLink(name = '每日签到'): HTMLAnchorElement {
  const link = document.createElement('a')
  link.href = '/user/checkin'
  link.textContent = name
  link.style.opacity = '1'
  link.scrollIntoView = vi.fn()
  link.getBoundingClientRect = () => ({
    x: 10, y: 10, top: 10, left: 10, right: 110, bottom: 40,
    width: 100, height: 30, toJSON: () => ({}),
  })
  document.body.append(link)
  return link
}

function registered(link: Element): { registry: ElementRegistry; ref: string } {
  const registry = new ElementRegistry()
  registry.beginSnapshot()
  return { registry, ref: registry.register(link, 0) }
}

describe('target-scoped element references', () => {
  it('survives unrelated dynamic page mutations and still clicks the same element', () => {
    const link = visibleLink()
    const { registry, ref } = registered(link)
    const clock = document.createElement('span')
    document.body.append(clock)
    clock.textContent = '12:00:01'
    clock.className = 'updated'
    Object.defineProperty(document, 'elementFromPoint', {
      configurable: true,
      value: () => link,
    })
    const clicked = vi.fn()
    link.addEventListener('click', event => {
      event.preventDefault()
      clicked()
    })

    expect(clickElement(registry, { ref })).toEqual({ clicked: true, ref })
    expect(clicked).toHaveBeenCalledOnce()
  })

  it.each([
    ['name', (link: HTMLAnchorElement) => { link.textContent = '删除账号' }],
    ['href', (link: HTMLAnchorElement) => { link.setAttribute('href', '/user/delete') }],
    ['role', (link: HTMLAnchorElement) => { link.setAttribute('role', 'button') }],
  ])('rejects a connected target whose %s semantics changed', (_field, mutate) => {
    const link = visibleLink()
    const { registry, ref } = registered(link)
    mutate(link)
    expect(() => registry.resolve(ref)).toThrow('Element reference is stale')
  })

  it('rejects a removed or replaced target', () => {
    const link = visibleLink()
    const { registry, ref } = registered(link)
    link.replaceWith(visibleLink())
    expect(() => registry.resolve(ref)).toThrow('Element reference is stale')
  })

  it('invalidates refs from the previous explicit snapshot', () => {
    const link = visibleLink()
    const { registry, ref } = registered(link)
    registry.beginSnapshot()
    expect(() => registry.resolve(ref)).toThrow('Element reference is stale')
  })

  it('atomically clicks one exact accessible name without exporting a ref', () => {
    const link = visibleLink()
    Object.defineProperty(document, 'elementFromPoint', {
      configurable: true,
      value: () => link,
    })
    const clicked = vi.fn((event: Event) => event.preventDefault())
    link.addEventListener('click', clicked)

    expect(clickNamedElement(new ElementRegistry(), {
      name: '  每日签到  ', roles: ['link'],
    })).toEqual({ clicked: true, name: '每日签到', role: 'link', tag: 'a' })
    expect(clicked).toHaveBeenCalledOnce()
  })

  it('refuses absent, fuzzy, and ambiguous named clicks', () => {
    visibleLink('每日签到')
    expect(() => clickNamedElement(new ElementRegistry(), { name: '   ' }))
      .toThrow('name must contain')
    expect(() => clickNamedElement(new ElementRegistry(), { name: '签到' }))
      .toThrow('No interactable element has that exact accessible name')
    visibleLink('每日签到')
    expect(() => clickNamedElement(new ElementRegistry(), { name: '每日签到' }))
      .toThrow('More than one interactable element')
  })
})
