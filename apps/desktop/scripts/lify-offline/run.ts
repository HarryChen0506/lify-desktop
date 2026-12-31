/** Local macOS Test build driver. Each invocation owns its checkout, store and application profiles. */
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { existsSync, globSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync, copyFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { unpackedDesktopPaths } from '../desktop-build-paths.mjs'
import { loadLifyDeployment } from '../../src/lify-environment.ts'
import { inspect, exportMaterial, importMaterial } from './material.ts'
import { inspectApplication } from './application.ts'
import { DESKTOP_RUNTIME_FILE } from '../../src/runtime-tree.ts'
import { sha256, verifyArchives } from './inputs.ts'

const root = resolve(import.meta.dirname, '../../../..')
const lock = join(root, 'pnpm-lock.yaml')
const build = join(root, 'apps/desktop/.desktop-build')
const cache = join(homedir(), 'Library/Caches')
const metadata = join(cache, 'pnpm')
const require = createRequire(import.meta.url)
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    version: { type: 'string' }, config: { type: 'string' }, previous: { type: 'string' },
    dmg: { type: 'boolean' }, 'full-application': { type: 'boolean' }, application: { type: 'boolean' },
    retain: { type: 'boolean' }, left: { type: 'string' }, right: { type: 'string' },
    material: { type: 'string' }, candidate: { type: 'string' }, legacy: { type: 'boolean' },
  },
})
const [action] = positionals
if (!action || positionals.length !== 1 || !['audit', 'export', 'verify', 'prepare', 'package', 'accept', 'release', 'compare'].includes(action)) {
  throw new Error('offline: expected audit, export, verify, prepare, package, accept, release or compare')
}
if (process.platform !== 'darwin' || process.arch !== 'arm64') throw new Error('offline: macOS ARM64 required')
if (process.env.LIFY_ENV && process.env.LIFY_ENV !== 'test') throw new Error('offline: Test only')
const reports = join(build, 'local-acceptance/offline')
mkdirSync(reports, { recursive: true, mode: 0o700 })
const batch = mkdtempSync(join(reports, action + '-'))
const scratch = mkdtempSync(join(tmpdir(), 'lify-offline-'))
const source = join(scratch, 'source')
const home = join(scratch, 'home')
const target = join(source, 'apps/desktop/.desktop-build/targets/mac-arm64')
const offline = join(target, 'offline')
const proxy = 'http://127.0.0.1:9'
const env: NodeJS.ProcessEnv = {
  PATH: process.env.PATH, HOME: home, CFFIXED_USER_HOME: home, LANG: 'en_US.UTF-8',
  COREPACK_ENABLE_NETWORK: '0', CARGO_NET_OFFLINE: 'true', npm_config_offline: 'true',
  pnpm_config_offline: 'true', pnpm_config_verify_deps_before_run: 'false',
  NODE_USE_ENV_PROXY: '1', HTTP_PROXY: proxy, HTTPS_PROXY: proxy, http_proxy: proxy, https_proxy: proxy,
  NO_PROXY: 'localhost,127.0.0.1,::1', ELECTRON_BUILDER_CACHE: join(scratch, 'builder'),
  DSH_DESKTOP_NPM_REGISTRY: 'https://registry.npmmirror.com', LIFY_ENV: 'test', DSH_DESKTOP_UNSIGNED: '1',
}
function command(program: string, args: string[], cwd = root): string {
  return execFileSync(program, args, { cwd, env, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }).trim()
}
function cloneDirectory(from: string, to: string): void {
  command('/bin/cp', ['-cR', from, to])
}
function snapshot(directories: string[]): string {
  command('git', ['clone', '--quiet', '--local', '--no-hardlinks', root, source])
  const diff = execFileSync('git', ['diff', '--binary', 'HEAD', '--'], { cwd: root, env, maxBuffer: 32 * 1024 * 1024 })
  if (diff.length) execFileSync('git', ['apply', '--index', '-'], { input: diff, cwd: source, env })
  const tree = command('git', ['write-tree'], source)
  for (const dir of directories) {
    const modules = join(root, dir, 'node_modules')
    if (existsSync(modules)) cloneDirectory(modules, join(source, dir, 'node_modules'))
  }
  if (sha256(join(source, 'pnpm-lock.yaml')) !== sha256(lock)) throw new Error('offline: checkout lock mismatch')
  return tree
}
function report(file: string, value: object): void {
  writeFileSync(join(batch, file + '.json'), JSON.stringify(value, null, 2) + '\n')
}
async function run(): Promise<void> {
  console.log('Lify offline output', batch)
  mkdirSync(home)
  const full = values.dmg || values['full-application']
  if ((values.application || full) && action !== 'compare') throw new Error('offline: application checks require compare')
  if (action === 'compare') {
    if (!values.left || !values.right) throw new Error('offline: supply --left and --right')
    const { compareBuilds, lockedBytecode } = await import('./compare.ts')
    const comparison = compareBuilds(resolve(values.left), resolve(values.right),
      full ? lockedBytecode(join(build, 'downloads')) : values.application, values.dmg)
    report('comparison', comparison)
    if (!comparison.equal) throw new Error('offline: build differences recorded in comparison.json')
    return
  }
  const revision = command('git', ['rev-parse', 'HEAD'])
  const pnpm = command('pnpm', ['--version'])
  if (require('../../../../package.json').packageManager !== 'pnpm@' + pnpm) throw new Error('offline: pnpm version mismatch')
  if (action === 'verify') {
    if (!values.material) throw new Error('offline: supply --material')
    importMaterial(resolve(values.material), lock, join(scratch, 'verify'))
    report('verification', { revision, pnpm, verified: true })
    return
  }
  if (action === 'accept') {
    if (!values.previous || !values.candidate) throw new Error('offline: supply --previous and --candidate')
    const { accept } = await import('./accept.ts')
    report('installation', await accept(resolve(values.previous), resolve(values.candidate), values.legacy === true))
    return
  }
  if (action === 'export' && values.material) throw new Error('offline: export does not consume --material')
  const input = values.material ? join(scratch, 'import') : metadata
  if (values.material) importMaterial(resolve(values.material), lock, input)
  const { inventory, directories } = inspect(lock, input)
  if (sha256(join(root, 'node_modules/.pnpm/lock.yaml')) !== inventory.lock) throw new Error('offline: installed workspace lock mismatch')
  const version = require('electron/package.json').version
  const [electron] = globSync('*/electron-v' + version + '-darwin-arm64.zip', { cwd: join(cache, 'electron') })
  if (!electron) throw new Error('offline: missing Electron ' + version)
  const zip = verifyArchives(join(build, 'downloads'), join(cache, 'electron', electron))
  const store = join(homedir(), 'Library/pnpm/store')
  if (!existsSync(join(store, 'v11/index.db'))) throw new Error('offline: missing pnpm store v11')
  const dirty = command('git', ['status', '--porcelain']).length > 0
  report('audit', { revision, dirty, pnpm, electron: version, lock: inventory.lock, metadata: Object.keys(inventory.files).length })
  if (action === 'audit') return
  const material = values.material ? resolve(values.material) : join(batch, 'material')
  if (!values.material) exportMaterial(material, metadata, inventory, `Desktop ${revision}, dirty=${dirty}, pnpm ${pnpm}`)
  if (action === 'export') return
  if (!values.config || !values.version || values.version === 'auto') throw new Error('offline: supply --config and explicit --version')
  if (action === 'release' && !values.previous) throw new Error('offline: supply --previous')
  env.LIFY_PORTALS = resolve(values.config, 'portals.json')
  env.LIFY_CONFIG = resolve(values.config, 'test.json')
  env.LIFY_TEST_SHA256 = readFileSync(resolve(values.config, 'test.sha256'), 'utf8').trim()
  loadLifyDeployment(env)
  const sourceTree = snapshot(directories)
  const isolated = join(source, 'apps/desktop/.desktop-build')
  mkdirSync(offline, { recursive: true })
  if (values.material) renameSync(input, join(offline, 'cache'))
  else importMaterial(material, lock, join(offline, 'cache'))
  cloneDirectory(store, join(isolated, 'pnpm-store'))
  cloneDirectory(join(build, 'downloads'), join(isolated, 'downloads'))
  cloneDirectory(join(cache, 'electron-builder'), env.ELECTRON_BUILDER_CACHE!)
  copyFileSync(zip, join(offline, 'electron.zip'))
  const native = join(source, 'native/system/packages/darwin-arm64')
  command('pnpm', ['run', 'build:native-system'], source)
  command('pnpm', ['pack', '--pack-destination', offline], native)
  const archives = readdirSync(offline).filter(file => file.endsWith('.tgz'))
  if (archives.length !== 1) throw new Error('offline: expected one native archive')
  renameSync(join(offline, archives[0]!), join(offline, 'addon.tgz'))
  // venv invokes ensurepip in a new interpreter without the smoke command's -B flag.
  env.PYTHONDONTWRITEBYTECODE = '1'
  env.LIFY_OFFLINE_STAGE = action === 'prepare' ? 'prepare' : 'package'
  console.log('Lify offline stage', env.LIFY_OFFLINE_STAGE)
  execFileSync('pnpm', ['--dir', 'apps/desktop', 'run', 'package:mac:arm64:unsigned', '--build-version', values.version],
    { cwd: source, env, stdio: 'inherit' })
  const runtime = join(batch, 'runtime')
  mkdirSync(runtime)
  copyFileSync(join(offline, 'pnpm-lock.yaml'), join(runtime, 'pnpm-lock.yaml'))
  copyFileSync(join(target, 'package-set/desktop-packages.json'), join(runtime, 'desktop-packages.json'))
  if (values.retain) {
    cloneDirectory(join(target, 'package-set/desktop-packages'), join(runtime, 'desktop-packages'))
    copyFileSync(join(offline, 'addon.tgz'), join(runtime, 'addon.tgz'))
  }
  const evidence = {
    revision, dirty, sourceTree, node: process.version, pnpm, electron: version, version: values.version,
    runtimeLock: sha256(join(runtime, 'pnpm-lock.yaml')),
    packageSet: sha256(join(runtime, 'desktop-packages.json')), materials: sha256(join(material, 'SHA256SUMS')),
  }
  if (action === 'prepare') {
    report('prepare', evidence)
    return
  }
  const file = 'Lify-Test-' + values.version + '-mac-arm64-unsigned.dmg'
  const candidate = join(batch, file)
  const artifacts = join(target, 'lify/test/unsigned-artifacts')
  copyFileSync(join(artifacts, file), candidate)
  const { resources } = unpackedDesktopPaths(artifacts, 'mac-arm64', 'Lify Test')
  const digest = sha256(candidate)
  writeFileSync(candidate + '.sha256', digest + '  ' + basename(candidate) + '\n')
  let application: string | undefined
  if (values.retain) {
    const retained = join(batch, 'application')
    mkdirSync(retained)
    cloneDirectory(dirname(resources), join(retained, 'Contents'))
    copyFileSync(join(target, 'dsh', DESKTOP_RUNTIME_FILE), join(retained, DESKTOP_RUNTIME_FILE))
    application = inspectApplication(retained).fingerprint
  }
  report('build', { ...evidence, digest, asar: sha256(join(resources, 'app.asar')), application })
  if (action === 'release' && values.previous) {
    const { accept } = await import('./accept.ts')
    report('installation', await accept(resolve(values.previous), candidate, values.legacy === true, (app) => {
      command(process.execPath, ['--import', 'tsx/esm', 'apps/desktop/scripts/lify-offline/smoke.ts', app, target], source)
    }))
  }
}

try {
  await run()
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
