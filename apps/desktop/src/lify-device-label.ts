/** Local display metadata for the current employee device. */
import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { version } from 'node:os'
import { promisify } from 'node:util'
import { z } from 'zod'

const run = promisify(execFile)
const options = { timeout: 2500, windowsHide: true }
const hardware = z.object({ SPHardwareDataType: z.array(z.object({
  machine_name: z.string().trim().min(1), chip_type: z.string().optional(),
})) })

async function modelName() {
  if (process.platform === 'darwin') {
    const { stdout } = await run('/usr/sbin/system_profiler', ['SPHardwareDataType', '-json'], options)
    const mac = hardware.parse(JSON.parse(stdout)).SPHardwareDataType[0]
    if (mac) return [mac.machine_name, mac.chip_type].filter(Boolean).join(' · ')
  }
  if (process.platform === 'win32') {
    const { stdout } = await run('reg.exe', ['query', 'HKLM\\HARDWARE\\DESCRIPTION\\System\\BIOS', '/v', 'SystemProductName'], options)
    return /SystemProductName\s+REG_SZ\s+(.+)/i.exec(stdout)?.[1]?.trim()
  }
  if (process.platform === 'linux') return (await readFile('/sys/class/dmi/id/product_name', 'utf8')).trim()
}

let model: Promise<string | undefined> | undefined

/** Read only the local display label, retaining a platform fallback when hardware details are unavailable.
 * @returns Model and operating system for the current device row.
 */
export async function localDeviceLabel() {
  model ??= modelName().catch(() => undefined)
  const name = await model
  if (process.platform === 'darwin') {
    const system = ['macOS', process.getSystemVersion?.()].filter(Boolean).join(' ')
    return { name: name || 'Mac', system }
  }
  const system = process.platform === 'win32' ? version() : 'Linux'
  return name ? { name, system } : { name: system }
}
