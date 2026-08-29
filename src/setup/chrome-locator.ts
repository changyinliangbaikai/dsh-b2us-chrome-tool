import { access, stat } from 'node:fs/promises'
import { constants } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { ChromeChannel, ChromeInstallation, ChromePlatform } from './types.js'

interface ChromeCandidate {
  channel: ChromeChannel
  executablePath: string
  source: ChromeInstallation['source']
}

export interface ChromeLocatorDependencies {
  platform: NodeJS.Platform
  env: NodeJS.ProcessEnv
  homeDir: string
  isExecutable(path: string): Promise<boolean>
}

const nodeDependencies: ChromeLocatorDependencies = {
  platform: process.platform,
  env: process.env,
  homeDir: homedir(),
  isExecutable: isExecutableFile,
}

export async function isExecutableFile(path: string): Promise<boolean> {
  try {
    const metadata = await stat(path)
    if (!metadata.isFile()) return false
    await access(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}

export async function locateChrome(
  preferredPath = '',
  dependencies: ChromeLocatorDependencies = nodeDependencies,
): Promise<ChromeInstallation | undefined> {
  if (!isChromePlatform(dependencies.platform)) return undefined
  const candidates = chromeCandidates(
    dependencies.platform,
    dependencies.env,
    dependencies.homeDir,
    preferredPath,
  )
  for (const candidate of candidates) {
    let available = false
    try {
      available = await dependencies.isExecutable(candidate.executablePath)
    } catch {
      available = false
    }
    if (available) return { platform: dependencies.platform, ...candidate }
  }
  return undefined
}

export function chromeCandidates(
  platform: ChromePlatform,
  env: NodeJS.ProcessEnv,
  homeDir: string,
  preferredPath = '',
): ChromeCandidate[] {
  const configured = preferredPath.trim()
  const candidates: ChromeCandidate[] = configured
    ? [{ channel: 'stable', executablePath: configured, source: 'configured' }]
    : []
  candidates.push(...knownCandidates(platform, env, homeDir))
  candidates.push(...pathCandidates(platform, env))
  return deduplicate(candidates)
}

function knownCandidates(
  platform: ChromePlatform,
  env: NodeJS.ProcessEnv,
  homeDir: string,
): ChromeCandidate[] {
  if (platform === 'darwin') {
    return [
      macCandidate('/Applications', 'Google Chrome.app', 'stable'),
      macCandidate(join(homeDir, 'Applications'), 'Google Chrome.app', 'stable'),
      macCandidate('/Applications', 'Google Chrome Beta.app', 'beta'),
      macCandidate('/Applications', 'Google Chrome Dev.app', 'dev'),
      macCandidate('/Applications', 'Google Chrome Canary.app', 'canary'),
    ]
  }
  if (platform === 'win32') return windowsCandidates(env)
  return [
    known('/opt/google/chrome/google-chrome', 'stable'),
    known('/usr/bin/google-chrome-stable', 'stable'),
    known('/usr/bin/google-chrome', 'stable'),
    known('/usr/bin/google-chrome-beta', 'beta'),
    known('/usr/bin/google-chrome-unstable', 'dev'),
    known('/snap/bin/google-chrome', 'stable'),
  ]
}

function windowsCandidates(env: NodeJS.ProcessEnv): ChromeCandidate[] {
  const roots = [env.LOCALAPPDATA, env.PROGRAMFILES, env['PROGRAMFILES(X86)']]
    .filter((value): value is string => Boolean(value))
  return roots.flatMap(root => [
    known(join(root, 'Google', 'Chrome', 'Application', 'chrome.exe'), 'stable'),
    known(join(root, 'Google', 'Chrome Beta', 'Application', 'chrome.exe'), 'beta'),
    known(join(root, 'Google', 'Chrome Dev', 'Application', 'chrome.exe'), 'dev'),
    known(join(root, 'Google', 'Chrome SxS', 'Application', 'chrome.exe'), 'canary'),
  ])
}

function pathCandidates(platform: ChromePlatform, env: NodeJS.ProcessEnv): ChromeCandidate[] {
  const pathEntries = (env.PATH ?? env.Path ?? '')
    .split(platform === 'win32' ? ';' : ':')
    .filter(Boolean)
  const names = platform === 'win32'
    ? [['chrome.exe', 'stable']] as const
    : [
        ['google-chrome-stable', 'stable'],
        ['google-chrome', 'stable'],
        ['google-chrome-beta', 'beta'],
        ['google-chrome-unstable', 'dev'],
      ] as const
  return pathEntries.flatMap(directory => names.map(([name, channel]) => ({
    channel,
    executablePath: join(directory, name),
    source: 'path' as const,
  })))
}

function macCandidate(root: string, app: string, channel: ChromeChannel): ChromeCandidate {
  return known(join(root, app, 'Contents', 'MacOS', app.replace(/\.app$/, '')), channel)
}

function known(executablePath: string, channel: ChromeChannel): ChromeCandidate {
  return { channel, executablePath, source: 'known-path' }
}

function deduplicate(candidates: ChromeCandidate[]): ChromeCandidate[] {
  const seen = new Set<string>()
  return candidates.filter(candidate => {
    if (seen.has(candidate.executablePath)) return false
    seen.add(candidate.executablePath)
    return true
  })
}

export function isChromePlatform(platform: NodeJS.Platform): platform is ChromePlatform {
  return platform === 'darwin' || platform === 'linux' || platform === 'win32'
}
