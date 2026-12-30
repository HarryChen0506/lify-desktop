/** Shared network restrictions for Portal and SearXNG. */
import { isIPv4 } from 'node:net'
import type { LifyEnvironment } from './lify-environment.ts'

/** Validate a deployment service address before allowing direct connections.
 * @param value - Address including the explicit port and service path.
 * @param environment - Only source development allows loopback addresses.
 * @returns Parsed private URL.
 */
export function lifyEndpoint(value: unknown, environment: LifyEnvironment): URL {
  const match = typeof value === 'string' && /^https?:\/\/(localhost|[\d.]+):([1-9]\d{0,4})(\/[a-zA-Z0-9._~/-]*)?$/u.exec(value)
  const ip = match && match[1]
  if (!ip || (!isIPv4(ip) && ip !== 'localhost') || Number(match[2]) > 65535
    || match[3]?.split('/').some(part => part === '.' || part === '..')) {
    throw new Error('Lify: expected an IP address, explicit port and fixed service path')
  }
  if (!/^(?:10\.|172\.(?:1[6-9]|2\d|3[01])\.|192\.168\.)/u.test(ip) && !(environment === 'dev' && (ip === '127.0.0.1' || ip === 'localhost'))) {
    throw new Error('Lify: service address outside the allowed private network')
  }
  return new URL(match[0])
}
