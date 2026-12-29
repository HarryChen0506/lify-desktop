/** Persistent state for source launches. Production is reserved for packaged builds. */
import { lstatSync } from 'node:fs'
import { join } from 'node:path'

function directoryExists(path: string): boolean {
  const entry = lstatSync(path, { throwIfNoEntry: false })
  if (entry === undefined) return false
  if (!entry.isDirectory()) throw new Error(`Lify: expected a local directory at ${path}. Check the path before starting.`)
  return true
}

/**
 * Select local state without moving, merging or creating any existing profiles.
 * @param value - Source launch LIFY_ENV, defaulting to dev only when absent.
 * @param home - Operating system user's home.
 * @returns Source environment, data root and whether the previous dev root is still active.
 */
export function resolveLifyDevelopment(value: string | undefined, home: string) {
  const environment = value ?? 'dev'
  if (environment !== 'dev' && environment !== 'test') {
    throw new Error('Lify: source launches require LIFY_ENV=dev or LIFY_ENV=test. Production requires a packaged build.')
  }
  const root = join(home, `.lify-${environment}`)
  const current = directoryExists(root)
  const previous = join(home, '.lify-desktop-dev')
  const legacy = environment === 'dev' && directoryExists(previous)
  if (current && legacy) {
    throw new Error(`Lify: both ${root} and ${previous} exist. Back up both and keep only the intended development directory in place.`)
  }
  return { environment, root: legacy ? previous : root, legacy } as const
}
