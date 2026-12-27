/** Give a temporary test directory a DACL independent of the host's TEMP permissions. */
import { execFileSync } from 'node:child_process'

/**
 * Replace the test directory's DACL, preserving its owner and integrity label.
 * @param directory - Temporary directory owned by the calling test.
 * @param access - Grant to the current user and its descendant objects. Repairable access allows a DACL change and omits WRITE_OWNER.
 */
export function setFixtureDirectoryDacl(directory: string, access: 'repairable' | 'full-control'): void {
  const rights = access === 'repairable' ? 'Modify, ChangePermissions, Synchronize' : 'FullControl'
  const command = `
$ErrorActionPreference = 'Stop'
$path = '${directory.replaceAll("'", "''")}'
$sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$rights = [System.Security.AccessControl.FileSystemRights]'${rights}'
$sddl = 'D:P(A;OICI;0x{0:X};;;{1})' -f [int]$rights, $sid
$acl = Get-Acl -LiteralPath $path
$acl.SetSecurityDescriptorSddlForm($sddl, [System.Security.AccessControl.AccessControlSections]::Access)
Set-Acl -LiteralPath $path -AclObject $acl
`
  execFileSync('pwsh', ['/NoLogo', '/NonInteractive', '/NoProfile', '-Command', command], { timeout: 60_000, windowsHide: true })
}
