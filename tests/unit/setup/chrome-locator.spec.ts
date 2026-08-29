import { chmod, mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it } from 'vitest'
import {
  chromeCandidates,
  isChromePlatform,
  isExecutableFile,
  locateChrome,
  type ChromeLocatorDependencies,
} from '../../../src/setup/chrome-locator.js'

const temporaryDirectories: string[] = []

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map(path => rm(path, { recursive: true, force: true })))
})

function dependencies(
  overrides: Partial<ChromeLocatorDependencies> = {},
): ChromeLocatorDependencies {
  return {
    platform: 'linux',
    env: { PATH: '' },
    homeDir: '/home/tester',
    isExecutable: async () => false,
    ...overrides,
  }
}

describe('Google Chrome locator', () => {
  it('accepts only the three supported desktop platforms', () => {
    expect(isChromePlatform('darwin')).toBe(true)
    expect(isChromePlatform('linux')).toBe(true)
    expect(isChromePlatform('win32')).toBe(true)
    expect(isChromePlatform('freebsd')).toBe(false)
  })

  it('builds ordered macOS, Windows, and Linux candidates without duplicates', () => {
    const mac = chromeCandidates('darwin', { PATH: '/custom/bin' }, '/Users/a')
    expect(mac).toEqual(expect.arrayContaining([
      expect.objectContaining({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' }),
      expect.objectContaining({ executablePath: '/Users/a/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' }),
      expect.objectContaining({ channel: 'canary' }),
      expect.objectContaining({ executablePath: '/custom/bin/google-chrome' }),
    ]))

    const windows = chromeCandidates('win32', {
      LOCALAPPDATA: 'C:\\Users\\a\\AppData\\Local',
      PROGRAMFILES: 'C:\\Program Files',
      'PROGRAMFILES(X86)': '',
      PATH: 'C:\\bin;;D:\\tools',
    }, 'C:\\Users\\a')
    expect(windows).toEqual(expect.arrayContaining([
      expect.objectContaining({ channel: 'stable', source: 'known-path' }),
      expect.objectContaining({ executablePath: expect.stringContaining('Chrome SxS') }),
      expect.objectContaining({ executablePath: expect.stringContaining('C:\\bin/chrome.exe'), source: 'path' }),
    ]))
    expect(chromeCandidates('win32', { Path: 'E:\\portable' }, 'C:\\Users\\a'))
      .toContainEqual(expect.objectContaining({ executablePath: expect.stringContaining('portable/chrome.exe') }))

    const linux = chromeCandidates('linux', {}, '/home/a', ' /usr/bin/google-chrome ')
    expect(linux[0]).toMatchObject({ source: 'configured', executablePath: '/usr/bin/google-chrome' })
    expect(linux.filter(candidate => candidate.executablePath === '/usr/bin/google-chrome')).toHaveLength(1)
    expect(linux).toEqual(expect.arrayContaining([
      expect.objectContaining({ channel: 'beta' }),
      expect.objectContaining({ channel: 'dev' }),
    ]))
  })

  it('returns the first executable candidate and contains probe failures', async () => {
    const attempts: string[] = []
    const found = await locateChrome('/configured/chrome', dependencies({
      env: { PATH: '/path-one:/path-two' },
      async isExecutable(path) {
        attempts.push(path)
        if (path === '/configured/chrome') throw new Error('probe failed')
        return path === '/opt/google/chrome/google-chrome'
      },
    }))

    expect(attempts.slice(0, 2)).toEqual([
      '/configured/chrome',
      '/opt/google/chrome/google-chrome',
    ])
    expect(found).toEqual({
      platform: 'linux',
      channel: 'stable',
      executablePath: '/opt/google/chrome/google-chrome',
      source: 'known-path',
    })
  })

  it('returns undefined for unsupported platforms and exhausted candidates', async () => {
    await expect(locateChrome('', dependencies({ platform: 'aix' }))).resolves.toBeUndefined()
    await expect(locateChrome('', dependencies())).resolves.toBeUndefined()
  })

  it('uses the real filesystem probe for executable files and rejects directories', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'dsh-chrome-locator-'))
    temporaryDirectories.push(directory)
    const executable = join(directory, 'chrome')
    await writeFile(executable, '#!/bin/sh\n')
    await chmod(executable, 0o755)
    const probe = dependencies({
      async isExecutable(path) {
        return path.startsWith(`${directory}/`) && isExecutableFile(path)
      },
    })

    await expect(locateChrome(executable, probe)).resolves.toMatchObject({
      executablePath: executable,
      source: 'configured',
    })
    const nestedDirectory = join(directory, 'not-a-file')
    await mkdir(nestedDirectory)
    await expect(locateChrome(nestedDirectory, probe)).resolves.toBeUndefined()
    await expect(isExecutableFile(join(directory, 'missing'))).resolves.toBe(false)
    await expect(locateChrome()).resolves.toSatisfy(value => value === undefined || value.platform === process.platform)
  })
})
