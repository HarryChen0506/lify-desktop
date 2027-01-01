/** Deployment validation and installed profiles use synthetic private addresses only. */
import { createHash, generateKeyPairSync, randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { lstatSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { preflight } from '../scripts/lify-preflight.ts'
import { localEnterpriseDevelopment } from '../scripts/lify-development.ts'
import { localProfiles } from '../scripts/lify-local.ts'
import { verifyLifyPackage } from '../scripts/verify-lify-package.ts'
import { createElectronBuilderConfig } from '../scripts/electron-builder-config.mjs'
import { deploymentPreflight, lifyIdentities, loadLifyDeployment, parseLifyManifest, type LifyEnvironment } from '../src/lify-environment.ts'
import { resolveLifyProfile } from '../src/lify-profile.ts'
import { lifyLocale } from '../src/lify-locale.ts'
import { resolveDesktopLocale } from '../src/locale.ts'

function pin(input: object) {
  return createHash('sha256').update(JSON.stringify(input)).digest('hex')
}

function fixture(environment: LifyEnvironment = 'test') {
  const home = mkdtempSync(join(tmpdir(), 'lify-config-'))
  onTestFinished(() => { rmSync(home, { recursive: true, force: true }) })
  const identity = lifyIdentities[environment]
  const registry = join(home, 'portals.json')
  const portals = { dev: 'http://localhost:5174/', test: 'http://10.1.2.3:8080/', prod: 'http://172.16.2.4:8080/' }
  writeFileSync(registry, JSON.stringify(portals))
  const portal = portals[environment]
  const manifest = { environment, appId: identity.appId, portal, api: `${portal}api`, issuer: portal,
    revision: '1', clientId: `desktop-${environment}`, audience: `lify-${environment}`,
    ...environment === 'prod' ? {
      allowPrivateHttp: true, clientId: 'lify-desktop', audience: 'lify-api',
      verificationKey: generateKeyPairSync('ed25519').publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
    } : {},
    ...environment === 'dev' ? {} : { downloadPath: '/downloads/lify/' } }
  const path = join(home, 'deployment.json')
  writeFileSync(path, JSON.stringify(manifest))
  const env: NodeJS.ProcessEnv = { LIFY_PORTALS: registry, LIFY_CONFIG: path, LIFY_ENV: environment, DSH_DESKTOP_APP_ID: identity.appId,
    [`LIFY_${environment.toUpperCase()}_SHA256`]: pin(manifest), CI: 'true', LIFY_PROTECTED_RELEASE: '1' }
  return { home, env, manifest, identity }
}

it.each(['dev', 'test', 'prod'] as const)('binds %s without reading installed environment overrides', (environment) => {
  const { home, env, identity } = fixture(environment)
  const { manifest, digest } = loadLifyDeployment(env)
  const metadata = { lifyManifest: manifest, lifyDigest: digest, dshDesktopAppId: identity.appId, productName: identity.productName }
  const profile = resolveLifyProfile(true, metadata, { LIFY_ENV: 'dev', LIFY_CONFIG: '/missing', DSH_HOME: '/other' }, home)
  expect(profile.root).toBe(join(home, identity.directory))
  expect(profile.host.LIFY_API).toBe(manifest.portal + 'api')
  expect(profile.host.DSH_HOME).toBe(join(profile.root, 'harness-home'))
  expect(profile.host.DSH_AGENTS_HOME).toBe(join(profile.root, 'agents-home'))
  expect(profile.userData).toBe(join(profile.root, 'electron-user-data'))
  expect(JSON.parse(profile.host.LIFY_MANIFEST)).toEqual(manifest)
  expect(profile.download).toBe(environment === 'dev' ? undefined : manifest.portal + 'downloads/lify/')
  expect(() => resolveLifyProfile(true, { ...metadata, lifyDigest: '' }, env, home)).toThrow('digest')
  expect(() => resolveLifyProfile(true, {}, env, home)).toThrow('manifest')
})

it.each(['test', 'prod'] as const)('omits the download action in %s without a distribution decision', (environment) => {
  const { env, home, manifest, identity } = fixture(environment)
  const { downloadPath: _path, ...offline } = manifest
  writeFileSync(env.LIFY_CONFIG!, JSON.stringify(offline))
  const { digest } = loadLifyDeployment({ ...env, [`LIFY_${environment.toUpperCase()}_SHA256`]: pin(offline) })
  const metadata = { lifyManifest: offline, lifyDigest: digest, dshDesktopAppId: identity.appId, productName: identity.productName }
  expect(resolveLifyProfile(true, metadata, { LIFY_CONFIG: '/other' }, home).download).toBeUndefined()
})

it('rejects a download path in a local development build', () => {
  const { manifest } = fixture('dev')
  const input = { ...manifest, downloadPath: '/downloads/lify/' }
  expect(() => parseLifyManifest(input, manifest.appId, pin(input))).toThrow('download path')
})

it.each(['darwin', 'win32'] as const)('packages distinct manual-only %s installers', (platform) => {
  for (const environment of ['dev', 'test'] as const) {
    const { env, home, identity } = fixture(environment)
    const config = createElectronBuilderConfig({ ...env, DSH_DESKTOP_UNSIGNED: '1' }, platform, 'x64')
    expect(config.appId).toBe(identity.appId)
    expect(config.mac.extendInfo.CFBundleDisplayName).toBe(identity.productName)
    expect(config.artifactName).toBe(identity.productName.replaceAll(' ', '-') + '-${version}-${os}-${arch}-unsigned.${ext}')
    expect(config.protocols).toEqual([])
    expect(config.publish).toBeNull()
    expect(config.extraMetadata).not.toHaveProperty('dshMandatoryUpdatePolicy')
    expect(config.extraMetadata).not.toHaveProperty('dshDesktopUpdateChannel')
    expect(config.directories.output).toContain(join('lify', environment, 'unsigned-artifacts'))
    expect(resolveLifyProfile(true, config.extraMetadata, {}, home).environment).toBe(environment)
  }
})

it('rejects missing configuration, swapped identities and unreviewed addresses', () => {
  const { env, manifest, home } = fixture()
  expect(() => loadLifyDeployment({})).toThrow('LIFY_ENV')
  expect(() => loadLifyDeployment({ ...env, LIFY_ENV: 'unknown' })).toThrow('LIFY_ENV')
  expect(() => loadLifyDeployment({ LIFY_ENV: 'test' })).toThrow('LIFY_CONFIG')
  expect(() => loadLifyDeployment({ ...env, LIFY_ENV: 'dev' })).toThrow('identity')
  expect(() => resolveLifyProfile(false, {}, { ...env, LIFY_ENV: 'prod' }, home)).toThrow('LIFY_ENV')
  expect(resolveLifyProfile(false, {}, {}, home).manifest).toBeUndefined()
  const source = resolveLifyProfile(false, {}, { LIFY_ENV: 'test', LIFY_PORTALS: env.LIFY_PORTALS }, home)
  expect(source.host.LIFY_API).toBe('http://10.1.2.3:8080/api')
  expect(source.manifest).toBeUndefined()
  expect(source.download).toBeUndefined()
  expect(resolveLifyProfile(false, {}, env, home).manifest).toEqual(manifest)
  expect(() => parseLifyManifest({ ...manifest, revision: '2' }, manifest.appId, pin(manifest))).toThrow('digest')
})

it.each([{ api: 'http://10.1.2.3:3101/api' }, { api: 'http://10.1.2.3:8080/launch' },
  { api: 'http://example.com:80' }, { portal: 'http://8.8.8.8:80' }, { api: 'http://127.0.0.1:8080' },
  { api: 'http://10.1.2.3:8080/../admin' }, { issuer: 'http://10.2.3.4:8080' }, { clientId: '' }, { audience: null },
  { downloadPath: null }, { downloadPath: '' }, { downloadPath: '//other/' }, { downloadPath: '/downloads/?token=value' }, { secret: 'forbidden' },
])('rejects invalid public deployment fields %j', (change) => {
  const { manifest } = fixture()
  const mixed = { ...manifest, ...change }
  expect(() => parseLifyManifest(mixed, manifest.appId, pin(mixed))).toThrow('Lify')
})

it('rejects a reviewed file if Portal or API belongs to another environment', () => {
  const { env, manifest } = fixture()
  const prod = 'http://172.16.2.4:8080/'
  for (const changed of [{ ...manifest, api: prod }, { ...manifest, portal: prod, issuer: prod, api: prod + 'api' }]) {
    writeFileSync(env.LIFY_CONFIG!, JSON.stringify(changed))
    expect(() => loadLifyDeployment({ ...env, LIFY_TEST_SHA256: pin(changed) })).toThrow(/Portal|API/u)
  }
})

function macProductionFixture() {
  const { env, home } = fixture('prod')
  const config = createElectronBuilderConfig({
    ...env, DSH_DESKTOP_MACOS_SIGNING_IDENTITY: 'Example (TEAMID1234)', DSH_DESKTOP_MACOS_TEAM_ID: 'TEAMID1234',
    APPLE_API_KEY: '/private/credentials/AuthKey_TEST123456.p8', APPLE_API_KEY_ID: 'TEST123456',
    APPLE_API_ISSUER: '11111111-2222-3333-4444-555555555555',
  }, 'darwin', 'arm64')
  return { config, home }
}

it('configures a production DMG without an upstream feed or forced update policy', () => {
  const { config, home } = macProductionFixture()
  expect(config.productName).toBe('Lify')
  expect(config.artifactName).toBe('Lify-${version}-${os}-${arch}.${ext}')
  expect(config.publish).toBeNull()
  expect(config.extraMetadata).not.toHaveProperty('dshMandatoryUpdatePolicy')
  expect(config.mac).toMatchObject({ notarize: true, forceCodeSigning: true, target: ['dmg'] })
  expect(resolveLifyProfile(true, config.extraMetadata, { LIFY_ENV: 'test' }, home).root).toBe(join(home, '.lify'))
})

it('keeps macOS test and production installations separate under one home in either launch order', () => {
  const { config: prod, home } = macProductionFixture()
  const { env } = fixture('test')
  const test = createElectronBuilderConfig({ ...env, DSH_DESKTOP_UNSIGNED: '1' }, 'darwin', 'arm64')
  expect([prod.appId, test.appId]).toEqual(['com.lify.desktop', 'com.lify.desktop.test'])
  expect([prod.mac.extendInfo.CFBundleDisplayName, test.mac.extendInfo.CFBundleDisplayName]).toEqual(['Lify', 'Lify Test'])
  expect(prod.directories.output).not.toBe(test.directories.output)
  for (const config of [test, prod]) {
    expect(config.mac.icon).toContain(join('resources', 'icon-macos.png'))
    expect(config.extraResources).toContainEqual({ from: config.mac.icon, to: 'icon.png' })
  }
  for (const [first, second] of [[test, prod], [prod, test]] as const) {
    const owner = resolveLifyProfile(true, first.extraMetadata, {}, home)
    mkdirSync(owner.userData, { recursive: true })
    const peer = resolveLifyProfile(true, second.extraMetadata, owner.host, home)
    expect(peer.userData).not.toBe(owner.userData)
    expect(peer.host.DSH_HOME).not.toBe(owner.host.DSH_HOME)
    expect(peer.host.DSH_AGENTS_HOME).not.toBe(owner.host.DSH_AGENTS_HOME)
    expect(peer.host.LIFY_API).not.toBe(owner.host.LIFY_API)
    expect(() => resolveLifyProfile(true, { ...first.extraMetadata, lifyManifest: peer.manifest }, {}, home)).toThrow('identity')
  }
})

it('requires a protected signed production job', () => {
  const { env } = fixture('prod')
  for (const change of [{ CI: '' }, { LIFY_PROTECTED_RELEASE: '' }, { DSH_DESKTOP_UNSIGNED: '1' }, { DSH_DESKTOP_MACOS_SKIP_NOTARIZATION: '1' }]) {
    expect(() => loadLifyDeployment({ ...env, ...change })).toThrow('protected')
  }
})

it('refuses linked subdirectories and labels the test window in the selected language', () => {
  const { home, env } = fixture()
  mkdirSync(join(home, '.lify-test'))
  symlinkSync(home, join(home, '.lify-test', 'agents-home'), 'junction')
  expect(() => resolveLifyProfile(false, {}, env, home)).toThrow('local directory')
  expect(lifyLocale(resolveDesktopLocale('zh-CN'), 'Lify Test').messages.welcomeTitle).toBe('Lify Test · 测试环境')
  expect(lifyLocale(resolveDesktopLocale('en'), 'Lify').messages.aboutMenu).toBe('About Lify')
})

it.each(['valid', 'wrong-environment', 'feed', 'policy', 'changed-api'])('checks the assembled ASAR and resources for %s', async (scenario) => {
  const { env, home } = fixture()
  const deployment = loadLifyDeployment(env)
  const config = createElectronBuilderConfig({ ...env, DSH_DESKTOP_UNSIGNED: '1' }, 'darwin', 'arm64')
  const metadata = {
    ...config.extraMetadata,
    ...scenario === 'policy' ? { dshMandatoryUpdatePolicy: {} } : {},
    ...scenario === 'changed-api' ? { lifyManifest: { ...deployment.manifest, api: 'http://10.1.2.3:8080/launch' } } : {},
  }
  const file = join(home, 'package.json')
  writeFileSync(file, JSON.stringify(metadata))
  const destination = join(home, 'app')
  const { AsarPackager } = createRequire(import.meta.url)('app-builder-lib/out/asar/asarUtil.js') as {
    AsarPackager: new (packager: object, configuration: object) => { pack(files: object[]): Promise<void> }
  }
  const log = console.log
  try {
    await new AsarPackager({ info: { getWorkspaceRoot: async () => home } }, {
      defaultDestination: destination, resourcePath: home, options: { smartUnpack: false },
    }).pack([{ src: home, destination, files: [file], metadata: new Map([[file, lstatSync(file)]]) }])
  } finally { console.log = log }
  if (scenario === 'feed') writeFileSync(join(home, 'app-update.yml'), 'provider: generic')
  const expected = scenario === 'wrong-environment' ? loadLifyDeployment(fixture('dev').env) : deployment
  if (scenario === 'valid') await verifyLifyPackage(home, expected)
  else await expect(verifyLifyPackage(home, expected)).rejects.toThrow('Lify:')
})

it('discovers reviewed enterprise settings only for an unqualified dev launch', () => {
  const { home, env, manifest } = fixture('dev')
  const directory = join(home, '.lify', 'dev')
  expect(localEnterpriseDevelopment(home, {})).toBeUndefined()
  mkdirSync(directory, { recursive: true })
  for (const explicit of [{ LIFY_ENV: 'test' }, { LIFY_MOCK_AUTH: '1' }, { LIFY_CONFIG: env.LIFY_CONFIG }]) {
    expect(localEnterpriseDevelopment(home, explicit)).toBeUndefined()
  }
  expect(() => localEnterpriseDevelopment(home, {})).toThrow('review.sha256')
  expect(() => localEnterpriseDevelopment(home, { LIFY_PORTALS: env.LIFY_PORTALS })).toThrow('LIFY_CONFIG')
  const verificationKey = generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'der' }).toString('base64')
  const registration = { ...manifest, verificationKey, clientId: 'lify-desktop-dev', audience: 'lify-api-dev' }
  const registry = join(directory, 'portals.json')
  const review = join(directory, 'review.sha256')
  function writeRegistration(portal: string) {
    const input = { ...registration, portal, issuer: portal, api: portal + 'api' }
    writeFileSync(join(directory, 'dev.json'), JSON.stringify(input))
    writeFileSync(review, pin(input) + '\n')
    writeFileSync(registry, JSON.stringify({ dev: portal, test: 'http://10.1.2.3:8080/', prod: 'http://172.16.2.4:8080/' }))
  }
  writeRegistration(manifest.portal)
  const local = localEnterpriseDevelopment(home, {})!
  expect(localEnterpriseDevelopment(home, { LIFY_ENV: 'dev' })).toEqual(local)
  expect(resolveLifyProfile(false, {}, local, home).manifest).toEqual(registration)
  writeFileSync(review, 'invalid')
  expect(() => localEnterpriseDevelopment(home, {})).toThrow('digest')
  writeRegistration('http://192.168.1.2:5174/')
  expect(() => localEnterpriseDevelopment(home, {})).toThrow('loopback')
})

it('requires a pinned dev registration and verification key before joint acceptance', () => {
  const { env, home, manifest } = fixture('dev')
  const registration = { ...manifest, clientId: 'lify-desktop-dev', audience: 'lify-api-dev' }
  function check(input: object) {
    writeFileSync(env.LIFY_CONFIG!, JSON.stringify(input))
    env.LIFY_DEV_SHA256 = pin(input)
    return preflight(env, home)
  }
  expect(preflight({ LIFY_ENV: 'dev' }, home)).toBe('missing:deployment')
  expect(check({ ...registration, issuer: registration.portal + 'other' })).toBe('failed:portal-root')
  expect(check(manifest)).toBe('failed:registration')
  expect(check(registration)).toBe('missing:verification-key')
  const verificationKey = generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'der' }).toString('base64')
  expect(check({ ...registration, verificationKey })).toBe('ok:desktop-dev')
  expect(preflight({ ...env, LIFY_MOCK_AUTH: '1' }, home)).toBe('failed:dev')
  expect(preflight({ ...env, LIFY_ENV: 'test' }, home)).toBe('failed:dev')
  expect(preflight({ ...env, LIFY_DEV_SHA256: 'invalid' }, home)).toBe('failed:deployment-or-directory')
  mkdirSync(join(home, '.lify-desktop-dev'))
  expect(preflight(env, home)).toBe('failed:legacy-directory')
})

it('checks the rehearsal registry offline and keeps Portal credentials out of Desktop', () => {
  const { env, home, manifest } = fixture('dev')
  env.LIFY_PORTALS = join(import.meta.dirname, '../scripts/lify-rehearsal-portals.example.json')
  const portal = 'http://127.0.0.1:5174'
  const verificationKey = generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'der' }).toString('base64')
  const value = { ...manifest, portal, issuer: portal, api: portal + '/api', verificationKey,
    revision: 'rehearsal-' + randomUUID(), clientId: 'lify-desktop-dev', audience: 'lify-api-dev' }
  function check(input: object) {
    writeFileSync(env.LIFY_CONFIG!, JSON.stringify(input))
    env.LIFY_DEV_SHA256 = pin(input)
    return preflight(env, home, true)
  }
  expect(check({ ...value, revision: 'joint' })).toBe('failed:rehearsal-manifest')
  expect(check(value)).toBe('ok:desktop-rehearsal')
  expect(preflight({ ...env, LIFY_PORTALS: undefined }, home, true)).toBe('missing:rehearsal-registry')
  for (const key of ['LIFY_SIGNING_KEY', 'LIFY_MODEL_KEY_TEST', 'API_DATABASE_URL', 'LIFY_JOINT_DATABASE_URL', 'LIFY_TEST_DATABASE_URL', 'LIFY_MODEL_GATEWAY']) {
    expect(preflight({ ...env, [key]: 'private' }, home, true)).toBe('failed:server-credentials')
  }
  env.LIFY_PORTALS = join(home, 'portals.json')
  expect(check({ ...manifest, verificationKey, revision: value.revision, clientId: value.clientId, audience: value.audience }))
    .toBe('failed:rehearsal-manifest')
})

it('reserves private Desktop and Chrome profiles for the approved local proxy only', () => {
  const { env, home, manifest } = fixture('dev')
  const portal = 'http://127.0.0.1:39160'
  const verificationKey = generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'der' }).toString('base64')
  const value = { ...manifest, portal, issuer: portal, api: portal + '/api', verificationKey,
    revision: 'rehearsal-' + randomUUID(), clientId: 'lify-desktop-dev', audience: 'lify-api-dev' }
  const path = join(home, 'desktop')
  const source = env.LIFY_CONFIG!
  writeFileSync(source, JSON.stringify(value))
  const result = localProfiles(path, pin(value), source)
  expect(result.browser).toBe(join(path, 'chrome'))
  expect(result.env.HOME).toBe(join(path, 'home'))
  expect(localProfiles(path, pin(value))).toEqual(result)
  expect(() => localProfiles(path, pin(value), source)).toThrow()
  expect(() => localProfiles(path, pin(manifest))).toThrow()
  const daily = { ...value, portal: manifest.portal, issuer: manifest.portal, api: manifest.api }
  writeFileSync(source, JSON.stringify(daily))
  expect(() => localProfiles(join(home, 'other'), pin(daily), source)).toThrow()
})

it('pins private HTTP approval to a registered production manifest independently of release permission', () => {
  const { env, manifest } = fixture('prod')
  delete env.CI
  expect(deploymentPreflight(env)).toBe('ok:desktop-deployment')
  expect(() => loadLifyDeployment(env)).toThrow('protected')
  expect(deploymentPreflight({ ...env, LIFY_SIGNING_KEY: 'secret' })).toMatch(/^failed/)
  const { allowPrivateHttp: _approval, ...plain } = manifest
  const defaultPort = 'http://172.16.2.4:80/'
  for (const input of [plain, { ...manifest, portal: defaultPort, issuer: defaultPort, api: 'http://172.16.2.4/api' },
    { ...manifest, allowPrivateHttp: 'true' }, { ...manifest, audience: 'lify-api-test' },
    { ...manifest, issuer: manifest.portal + 'path' }, { ...fixture().manifest, allowPrivateHttp: true }]) {
    expect(() => parseLifyManifest(input, input.appId, pin(input))).toThrow('Lify')
  }
  const portal = 'https://172.16.2.4:8443/'
  const secure = { ...plain, portal, issuer: portal, api: portal + 'api' }
  expect(parseLifyManifest(secure, secure.appId, pin(secure))).toEqual(secure)
  const stale = { ...secure, allowPrivateHttp: true }
  expect(() => parseLifyManifest(stale, stale.appId, pin(stale))).toThrow('approval')
})

it('refuses to share a verification key between reviewed deployments', () => {
  const env: NodeJS.ProcessEnv = {}
  let devKey = ''
  let shared = {}
  for (const target of ['dev', 'test', 'prod'] as const) {
    const item = fixture(target)
    const suffix = target === 'prod' ? '' : '-' + target
    const input = { ...item.manifest, clientId: 'lify-desktop' + suffix, audience: 'lify-api' + suffix,
      verificationKey: generateKeyPairSync('ed25519').publicKey.export({ format: 'der', type: 'spki' }).toString('base64') }
    if (target === 'dev') devKey = input.verificationKey
    if (target === 'test') shared = { ...input, verificationKey: devKey }
    const prefix = 'LIFY_' + target.toUpperCase()
    env.LIFY_PORTALS = item.env.LIFY_PORTALS
    env[prefix + '_CONFIG'] = item.env.LIFY_CONFIG
    env[prefix + '_SHA256'] = pin(input)
    writeFileSync(item.env.LIFY_CONFIG!, JSON.stringify(input))
  }
  expect(deploymentPreflight(env, true)).toBe('ok:desktop-deployment')
  writeFileSync(env.LIFY_TEST_CONFIG!, JSON.stringify(shared))
  env.LIFY_TEST_SHA256 = pin(shared)
  expect(deploymentPreflight(env, true)).toBe('failed:verification-key')
})
