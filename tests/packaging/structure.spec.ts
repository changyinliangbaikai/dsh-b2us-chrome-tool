import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { pathToFileURL } from 'node:url'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

const projectRoot = fileURLToPath(new URL('../../', import.meta.url))

function readJson(path: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>
}

function filesBelow(directory: string): string[] {
  if (!existsSync(directory)) return []
  return readdirSync(directory).flatMap(entry => {
    const path = join(directory, entry)
    return statSync(path).isDirectory() ? filesBelow(path) : [path]
  })
}

describe('DSH package structure', () => {
  const packageJson = readJson(join(projectRoot, 'package.json'))

  it('declares a loadable DSH bundle patch and publish files', () => {
    expect(packageJson).toMatchObject({
      name: 'dsh-auto-chrome-tool',
      type: 'module',
      main: './lib/index.mjs',
      types: './lib/types/index.d.ts',
      dsh: {
        bundle: { patch: './cordis.patch.yml' },
        client: {
          inject: [
            '@deepseek-ai/dsh-client-ui-renderer',
            '@deepseek-ai/dsh-client-ui-settings',
            '@deepseek-ai/dsh-client-locale',
          ],
          platform: 'web',
        },
      },
    })
    expect(packageJson.files).toEqual(expect.arrayContaining([
      'lib/index.mjs', 'lib/client.js', 'lib/types/**/*.d.ts',
      'extension', 'cordis.patch.yml', 'README.md', 'LICENSE',
    ]))
    const patch = readFileSync(join(projectRoot, 'cordis.patch.yml'), 'utf8')
    expect(patch).toContain('id: dsh-auto-chrome-tool')
    expect(patch).toContain('name: dsh-auto-chrome-tool')
    expect(existsSync(join(projectRoot, 'extension', 'manifest.json'))).toBe(true)
    expect(existsSync(join(projectRoot, 'scripts', 'build-extension.mjs'))).toBe(true)
    expect(existsSync(join(projectRoot, 'lib', 'client.js'))).toBe(true)
    expect(existsSync(join(projectRoot, 'lib', 'types', 'client', 'index.d.ts'))).toBe(true)
  })

  it('keeps singleton DSH runtime packages out of production dependencies and bundles', () => {
    const dependencies = packageJson.dependencies as Record<string, string>
    const peers = packageJson.peerDependencies as Record<string, string>
    const externalConfig = readFileSync(join(projectRoot, 'tsdown.config.ts'), 'utf8')
    const singletonPackages = [
      '@deepseek-ai/cordis',
      '@deepseek-ai/dsh-agent',
      '@deepseek-ai/dsh-host-webserver',
      '@deepseek-ai/dsh-llm',
      '@deepseek-ai/dsh-tools',
      '@deepseek-ai/schemastery',
    ]

    for (const packageName of singletonPackages) {
      expect(dependencies[packageName]).toBeUndefined()
      expect(peers[packageName]).toBeTypeOf('string')
      expect(externalConfig).toContain(`'${packageName}'`)
    }
    expect(dependencies['@deepseek-ai/dsh-user-approval']).toBeUndefined()
    expect(peers['@deepseek-ai/dsh-user-approval']).toBe('0.1.2-rc.1')
    expect(dependencies.fflate).toBe('^0.8.2')
    expect(externalConfig).toContain("'fflate'")
    expect(packageJson.bundledDependencies).toEqual(['fflate', 'ws'])
  })

  it('keeps production TypeScript and build scripts below 300 lines per file', () => {
    const candidates = [
      ...filesBelow(join(projectRoot, 'src')).filter(path => /\.tsx?$/.test(path)),
      ...filesBelow(join(projectRoot, 'scripts')).filter(path => path.endsWith('.mjs')),
    ]
    const oversized = candidates.flatMap(path => {
      const source = readFileSync(path, 'utf8').trimEnd()
      const lineCount = source.length === 0 ? 0 : source.split(/\r?\n/).length
      return lineCount > 300
        ? [`${relative(projectRoot, path)}: ${lineCount} lines`]
        : []
    })

    expect(oversized, `Files over the 300-line limit:\n${oversized.join('\n')}`).toEqual([])
  })

  it('resolves and imports the built package entry declared by exports', async () => {
    const main = String(packageJson.main)
    const types = String(packageJson.types)
    const mainPath = join(projectRoot, main)
    expect(existsSync(mainPath)).toBe(true)
    expect(existsSync(join(projectRoot, types))).toBe(true)
    const loaded = await import(pathToFileURL(mainPath).href)
    expect(loaded).toMatchObject({ name: 'dsh-auto-chrome-tool' })
    expect(loaded.apply).toBeTypeOf('function')
    expect('default' in loaded).toBe(false)
  })

  it('loads the published self-reference through plain Node without a TypeScript loader', () => {
    const script = [
      "import('dsh-auto-chrome-tool').then((mod) => {",
      "  if (mod.name !== 'dsh-auto-chrome-tool') process.exit(2)",
      "  if (typeof mod.apply !== 'function') process.exit(3)",
      "  if ('default' in mod) process.exit(4)",
      "})",
    ].join('\n')
    const result = spawnSync(process.execPath, ['--input-type=module', '--eval', script], {
      cwd: projectRoot,
      encoding: 'utf8',
    })
    expect(result.status, result.stderr || result.stdout).toBe(0)
  })

  it('emits a loader-safe browser bundle with only React runtime requires', () => {
    const client = readFileSync(join(projectRoot, 'lib', 'client.js'), 'utf8')
    expect(client).toContain('window.__ModuleLoader__.load({')
    expect(client).toContain('id: "dsh-auto-chrome-tool"')
    expect(client).toContain('data-plugin-css')
    expect(client).toContain('.dact-page')
    expect(client).toContain('return module.exports;')
    const requires = [...client.matchAll(/require\((['"])(.*?)\1\)/g)]
      .map(match => match[2]).sort()
    expect(requires).toEqual(['react', 'react/jsx-runtime'])
  })

  it('pairs solid-control fill and foreground tokens for both color themes', () => {
    const styles = readFileSync(join(projectRoot, 'src', 'client', 'styles.css'), 'utf8')
    for (const selector of ['.dact-button-primary', '.dact-step-mark']) {
      const start = styles.indexOf(`${selector} {`)
      const block = styles.slice(start, styles.indexOf('}', start))
      expect(start, selector).toBeGreaterThanOrEqual(0)
      expect(block, selector).toContain('background: var(--dsw-alias-button-primary-fill')
      expect(block, selector).toContain('color: var(--dsw-alias-label-primary-foreground')
    }
    expect(styles).toContain('.dact-button-primary:hover:not(:disabled)')
    expect(styles).toContain('background: var(--dsw-alias-button-primary-hover')
  })

  it('declares every locally executable DSH quality gate', () => {
    expect(packageJson.scripts).toMatchObject({
      test: 'vitest run',
      'test:built': expect.stringContaining('tests/packaging'),
      'test:coverage': 'vitest run --coverage',
      'test:snapshot': 'vitest run tests/snapshots',
    })
    const config = readFileSync(join(projectRoot, 'vitest.config.ts'), 'utf8')
    expect(config).toContain('perFile: true')
    for (const metric of ['statements', 'branches', 'functions', 'lines']) {
      expect(config).toContain(`${metric}: 100`)
    }
  })
})

const sourceManifestPath = join(projectRoot, 'extension', 'manifest.json')

describe('MV3 source manifest', () => {
  it('declares an MV3 module service worker and a supported Chrome floor', () => {
    const manifest = readJson(sourceManifestPath)
    expect(manifest.manifest_version).toBe(3)
    expect(manifest.name).toBeTypeOf('string')
    expect(manifest.version).toBe(readJson(join(projectRoot, 'package.json')).version)
    expect(manifest.background).toMatchObject({ type: 'module' })
    expect((manifest.background as Record<string, unknown>).service_worker).toBeTypeOf('string')
    expect(Number.parseInt(String(manifest.minimum_chrome_version), 10)).toBeGreaterThanOrEqual(116)
    expect(manifest.permissions).toEqual(expect.arrayContaining(['debugger', 'webNavigation']))
    expect(manifest.host_permissions).toEqual(['http://*/*', 'https://*/*'])
  })

  it('contains only local extension code and no inline script CSP escape hatches', () => {
    const manifest = readJson(sourceManifestPath)
    const csp = (manifest.content_security_policy as Record<string, unknown> | undefined)
      ?.extension_pages
    if (csp !== undefined) {
      expect(csp).not.toContain('unsafe-eval')
      expect(csp).not.toMatch(/https?:\/\//)
    }
  })
})

const builtExtensionPath = join(projectRoot, 'extension', 'dist')

describe('built extension structure', () => {
  it('contains every script referenced by its manifest', () => {
    const manifestPath = join(builtExtensionPath, 'manifest.json')
    expect(existsSync(manifestPath)).toBe(true)
    const manifest = readJson(manifestPath)
    const background = manifest.background as Record<string, unknown>
    const referencedScripts = [String(background.service_worker)]
    for (const contentScript of (manifest.content_scripts as Array<Record<string, unknown>> | undefined) ?? []) {
      referencedScripts.push(...((contentScript.js as string[] | undefined) ?? []))
    }
    for (const script of referencedScripts) {
      expect(existsSync(join(builtExtensionPath, script)), `missing ${script}`).toBe(true)
    }
  })

  it('does not contain remote or dynamically evaluated JavaScript', () => {
    const javaScriptFiles = filesBelow(builtExtensionPath).filter(path => path.endsWith('.js'))
    expect(javaScriptFiles.length).toBeGreaterThan(0)
    for (const path of javaScriptFiles) {
      const source = readFileSync(path, 'utf8')
      const label = relative(projectRoot, path)
      expect(source, label).not.toMatch(/\beval\s*\(/)
      expect(source, label).not.toMatch(/\bnew\s+Function\s*\(/)
      expect(source, label).not.toMatch(/from\s+["']node:/)
    }
  })
})
