/** Verify the installed ASAR against the isolated build's runtime descriptor. */
import { join } from 'node:path'
import { readDesktopRuntime, verifyDesktopRuntime } from '../../src/runtime-tree.ts'
import { smokePreparedRuntime } from '../smoke-prepared-runtime.ts'
import { resolveDesktopPackageTarget } from '../package-target.ts'

const [app, target] = process.argv.slice(2)
if (!app || !target) throw new Error('offline: missing installed application or prepared target')
const dsh = join(target, 'dsh')
const resources = join(app, 'Contents/Resources')
const descriptor = await verifyDesktopRuntime(dsh, readDesktopRuntime(dsh).release.version, resolveDesktopPackageTarget('mac-arm64'))
await smokePreparedRuntime(join(resources, 'app.asar/dsh'), join(app, 'Contents/MacOS/Lify Test'), join(resources, 'runtime'), descriptor)
