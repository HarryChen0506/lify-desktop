/** Per-employee paths. Only the authenticated main process selects or removes a workspace. */
import { HarnessError } from '@deepseek-ai/dsh-error'
import { createHash, randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import type { resolveLifyProfile } from './lify-profile.ts'

type Profile = ReturnType<typeof resolveLifyProfile>

function checkDirectory(path: string) {
  if (!lstatSync(path).isDirectory()) throw new HarnessError('Unsafe workspace path', 'LIFY_WORKSPACE_PATH')
}

function directory(parent: string, name: string) {
  const path = join(parent, name)
  if (!lstatSync(path, { throwIfNoEntry: false })) mkdirSync(path, { mode: 0o700 })
  checkDirectory(path)
  return path
}

/**
 * Select an existing owned directory or initialize a new one without adopting legacy data.
 * @param profile - Verified installation.
 * @param userId - Stable employee identifier from the validated session.
 * @returns Private Host environment, browser partition and scoped removal operation.
 */
export function lifyWorkspace(profile: Profile, userId: string) {
  if (!profile.portal || !userId) throw new HarnessError('Missing workspace identity', 'LIFY_WORKSPACE_IDENTITY')
  const identity = [profile.mock, profile.environment, new URL(profile.portal).origin, userId]
  const key = createHash('sha256').update(JSON.stringify(identity)).digest('hex')
  checkDirectory(profile.root)
  const parent = directory(profile.root, 'workspaces')
  const root = directory(parent, key)
  const marker = join(root, 'owner.json')
  if (!readdirSync(root).length) {
    writeFileSync(marker, JSON.stringify({ key, generation: randomUUID() }), { flag: 'wx', mode: 0o600 })
  }
  function owner() {
    for (const path of [profile.root, parent, root]) checkDirectory(path)
    const info = lstatSync(marker)
    if (!info.isFile() || info.size > 256) throw new HarnessError('Invalid workspace owner', 'LIFY_WORKSPACE_OWNER')
    return z.strictObject({ key: z.literal(key), generation: z.uuid() }).parse(JSON.parse(readFileSync(marker, 'utf8')))
  }
  const { generation } = owner()
  const home = directory(root, 'harness-home')
  directory(home, 'sessions')
  const agents = directory(root, 'agents-home')
  const desktop = directory(root, 'desktop')
  const system = directory(root, 'system')
  const project = directory(directory(home, 'profiles'), 'desktop')
  // Employee files stay outside the removable app data, including the first-use project.
  const documents = directory(directory(profile.root, 'projects'), key)
  const patch = join(project, 'cordis.patch.yml')
  if (!lstatSync(patch, { throwIfNoEntry: false })) {
    writeFileSync(patch, JSON.stringify([
      { id: 'workspace-controller', config: { documentsDirectory: documents } },
      { id: 'desktop-product-telemetry', disabled: true },
      { id: 'product-analytics', disabled: true },
      { id: 'session-telemetry-otel', disabled: true },
    ], null, 2) + '\n', { flag: 'wx', mode: 0o600 })
  } else if (!lstatSync(patch).isFile()) {
    throw new HarnessError('Invalid profile patch', 'LIFY_PROFILE_PATCH')
  }
  const environment: NodeJS.ProcessEnv = {
    ...profile.host,
    HOME: system, USERPROFILE: system, DSH_HOME: home, DSH_AGENTS_HOME: agents, DSH_DESKTOP_USER_DATA_DIR: desktop,
    XDG_CONFIG_HOME: join(system, '.config'), XDG_CACHE_HOME: join(system, '.cache'),
    APPDATA: join(system, 'AppData', 'Roaming'), LOCALAPPDATA: join(system, 'AppData', 'Local'),
  }
  for (const name of ['PATH', 'LANG', 'LC_ALL', 'TMPDIR', 'TEMP', 'TMP', 'SystemRoot', 'ComSpec', 'PATHEXT', 'SHELL']) {
    if (process.env[name]) environment[name] = process.env[name]
  }
  return {
    root, home, desktop, documents, environment, partition: 'persist:lify-' + key + '-' + generation,
    async remove() {
      if (owner().generation !== generation) throw new HarnessError('Workspace replaced', 'LIFY_WORKSPACE_REPLACED')
      await rm(root, { recursive: true })
    },
  }
}

/** Workspace selected by the account owner, never by a renderer. */
export type LifyWorkspace = ReturnType<typeof lifyWorkspace>
