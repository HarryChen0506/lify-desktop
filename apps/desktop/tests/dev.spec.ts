import { homedir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { afterEach, expect, it, vi } from 'vitest'
import { prepareDevelopmentApp } from '../scripts/development-app.ts'
import { nativeBuildEnvironment } from '../scripts/native-package-builds.mjs'

const watch = vi.hoisted(() => vi.fn())
const localDeployment = vi.hoisted(() => vi.fn())
vi.mock('../scripts/lify-development.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../scripts/lify-development.ts')>(),
  localEnterpriseDevelopment: localDeployment,
}))
vi.mock('../../../scripts/dev-web.ts', () => ({
  runClientWatch: watch,
  parseDevWebArguments: (args: string[]) => args,
}))

const state = vi.hoisted(() => ({ nativeStatus: 0, helperStatus: 0 }))

vi.mock('node:child_process', async (importOriginal) => {
  const { EventEmitter } = await import('node:events')
  return {
    ...await importOriginal<typeof import('node:child_process')>(),
    execFileSync: vi.fn(() => '24.17.0'),
    spawn: vi.fn((_command: string, args: readonly string[]) => {
      const child = new EventEmitter()
      let status = 0
      if (args.includes('build:native')) status = state.nativeStatus
      else if (args.some(arg => arg.endsWith('build.mjs'))) status = state.helperStatus
      queueMicrotask(() => child.emit('exit', status, null))
      return child
    }),
  }
})
vi.mock('node:fs', async importOriginal => ({
  ...await importOriginal<typeof import('node:fs')>(),
  lstatSync: vi.fn(() => undefined),
  existsSync: vi.fn(() => true),
  readFileSync: vi.fn(() => JSON.stringify({ version: '1.0.0' })),
}))
vi.mock('node:module', () => ({ createRequire: () => () => 'fixture-electron' }))
vi.mock('../scripts/development-app.ts', () => ({ prepareDevelopmentApp: vi.fn(() => 'fixture-macos-launcher') }))
vi.mock('../scripts/development-project.ts', () => ({ prepareDevelopmentProject: vi.fn() }))
vi.mock('../scripts/prepare-primary-runtime.ts', () => ({ preparePrimaryRuntime: vi.fn(async () => {}) }))
vi.mock('../scripts/native-package-builds.mjs', () => ({ nativeBuildEnvironment: vi.fn(() => ({ VSCMD_ARG_TGT_ARCH: 'x64' })) }))

const helperBuild = [expect.stringMatching(/packages[\\/]computer-use[\\/]app-cast[\\/]native[\\/]build\.mjs$/u), '--arch', 'x64']

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.clearAllMocks(); state.nativeStatus = 0; state.helperStatus = 0 })

async function develop(platform: 'darwin' | 'win32', skipBuild = false, target?: string, watching = false) {
  const host = process
  const argv = host.argv
  // Node's parseArgs reads the native process object, not the stubbed global.
  host.argv = ['node', 'dev.ts', ...(skipBuild ? ['--skip-build'] : []), ...(watching ? ['--watch'] : [])]
  vi.stubGlobal('process', {
    ...host, platform, arch: 'x64', exitCode: undefined,
    env: { ...process.env, LIFY_ENV: target, DSH_DESKTOP_MAIN_INSPECT_PORT: undefined,
      DSH_DESKTOP_RENDERER_DEBUG_PORT: undefined, DSH_DESKTOP_HOST_INSPECT_PORT: undefined, npm_execpath: 'fixture-pnpm.cjs' },
  })
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    vi.resetModules()
    await import('../scripts/dev.ts')
    expect(error).not.toHaveBeenCalled()
    expect(process.exitCode).toBeUndefined()
    return { calls: vi.mocked(spawn).mock.calls, warnings: [...warning.mock.calls] }
  } finally {
    vi.unstubAllGlobals()
    host.argv = argv
    log.mockRestore(); warning.mockRestore(); error.mockRestore()
  }
}

it.each(['darwin', 'win32'] as const)('builds the native addons before launching the %s development runtime', async (platform) => {
  const { calls } = await develop(platform)
  expect(calls.slice(0, -1).map(call => call[1])).toEqual([
    ['fixture-pnpm.cjs', 'run', 'build:artifacts'],
    ['fixture-pnpm.cjs', 'run', 'build'],
    ['fixture-pnpm.cjs', 'run', 'build:native'],
    // macOS takes the capture helper from the Computer Use helper application, which builds its own copy.
    ...(platform === 'win32' ? [helperBuild] : []),
  ])
  if (platform === 'win32') {
    expect(nativeBuildEnvironment).toHaveBeenCalledExactlyOnceWith('x64')
    expect(calls.at(-2)![2]).toMatchObject({ env: { VSCMD_ARG_TGT_ARCH: 'x64' } })
  } else {
    expect(nativeBuildEnvironment).not.toHaveBeenCalled()
  }
  expect(calls.at(-1)![0]).toBe(platform === 'darwin' ? 'fixture-macos-launcher' : 'fixture-electron')
  expect(prepareDevelopmentApp).toHaveBeenCalledTimes(platform === 'darwin' ? 1 : 0)
})

it.each(['darwin', 'win32'] as const)('keeps --skip-build from compiling native addons on %s', async (platform) => {
  const { calls } = await develop(platform, true)
  expect(calls).toHaveLength(1)
  expect(calls[0]![0]).toBe(platform === 'darwin' ? 'fixture-macos-launcher' : 'fixture-electron')
})

it.each(['darwin', 'win32'] as const)('reports a native build failure and still launches development on %s', async (platform) => {
  state.nativeStatus = 1
  const { calls, warnings } = await develop(platform)
  expect(warnings).toHaveLength(1)
  expect(warnings[0]![0]).toContain('build:native exited with 1')
  expect(calls.at(-1)![0]).toBe(platform === 'darwin' ? 'fixture-macos-launcher' : 'fixture-electron')
})

it.each([
  ['its build fails', () => { state.helperStatus = 2 }, 'build.mjs --arch x64 exited with 2'],
  ['the MSVC tools are missing', () => { vi.mocked(nativeBuildEnvironment).mockImplementationOnce(() => { throw new Error('needs Visual Studio C++ build tools') }) },
    'needs Visual Studio C++ build tools'],
] as const)('reports a capture helper that is not built when %s and still launches development on Windows', async (_name, arrange, reason) => {
  arrange()
  const { calls, warnings } = await develop('win32')
  expect(warnings).toHaveLength(1)
  expect(warnings[0]![0]).toContain('application capture helper not built')
  expect(warnings[0]![0]).toContain(reason)
  expect(calls.at(-1)![0]).toBe('fixture-electron')
})

it('passes the test profile and separate debugger ports to the macOS launcher', async () => {
  await develop('darwin', true, 'test')
  expect(prepareDevelopmentApp).toHaveBeenCalledWith(expect.objectContaining({
    target: 'test', mainPort: 9329, rendererPort: 9322, hostPort: 9330,
    home: join(homedir(), '.lify-test', 'harness-home'), agentsHome: join(homedir(), '.lify-test', 'agents-home'),
    userData: join(homedir(), '.lify-test', 'electron-user-data'),
  }))
})

it('launches the watched enterprise shell with local registration and the existing dev directory', async () => {
  const deployment = { LIFY_ENV: 'dev', LIFY_CONFIG: 'dev.json', LIFY_PORTALS: 'portals.json', LIFY_DEV_SHA256: 'reviewed' }
  localDeployment.mockReturnValueOnce(deployment)
  vi.stubEnv('DSH_DESKTOP_OPEN_DEVTOOLS', undefined)
  try {
    const { calls } = await develop('darwin', false, undefined, true)
    expect(calls[0]?.[2]).toMatchObject({ env: { COREPACK_ENABLE_NETWORK: '0', npm_config_offline: 'true' } })
    expect(prepareDevelopmentApp).toHaveBeenCalledWith(expect.objectContaining({ target: 'dev', openDevtools: '0' }))
    expect(watch.mock.calls[0]?.[1]).toMatchObject({ env: {
      ...deployment, LIFY_WATCH: '1', DSH_HOME: join(homedir(), '.lify-dev', 'harness-home'),
    } })
  } finally {
    vi.unstubAllEnvs()
  }
})

it('passes the test data paths and debugger ports directly on Windows', async () => {
  const { calls } = await develop('win32', true, 'test')
  expect(calls[0]![1]).toEqual(['--inspect=127.0.0.1:9329', '--remote-debugging-port=9322',
    expect.stringContaining('.lify-test'), expect.any(String)])
  expect(calls[0]![2]).toMatchObject({ env: {
    LIFY_ENV: 'test', DSH_DESKTOP_HOST_INSPECT_PORT: '9330',
    DSH_HOME: join(homedir(), '.lify-test', 'harness-home'), DSH_AGENTS_HOME: join(homedir(), '.lify-test', 'agents-home'),
  } })
})

it.each(['darwin', 'win32'] as const)('hands the %s test launch to the UI watchers after rebuilding the shell', async (platform) => {
  const { calls } = await develop(platform, false, 'test', true)
  expect(calls.map(call => call[1])).toEqual([['fixture-pnpm.cjs', 'run', 'build']])
  expect(watch).toHaveBeenCalledOnce()
  expect(watch.mock.calls[0]?.[0]).toEqual(['--no-serve', '--skip-build', '--poll'])
  expect(watch.mock.calls[0]?.[1]).toMatchObject({
    command: platform === 'darwin' ? 'fixture-macos-launcher' : 'fixture-electron',
    env: { LIFY_WATCH: '1', LIFY_ENV: 'test', DSH_HOME: join(homedir(), '.lify-test', 'harness-home') },
  })
})
