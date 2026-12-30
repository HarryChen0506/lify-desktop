/** Employee account and personal device management. */
export const enterpriseEn = {
  enterprise: 'Work account', profileLink: 'Profile and password', administration: 'Lify administration',
  employeeNo: 'Employee ID', workEmail: 'Work email', position: 'Job title', departments: 'Departments',
  primaryDepartment: 'Primary', unassigned: 'Unassigned', devices: 'Active devices', currentDevice: 'This device',
  lastActive: 'Last active', revokeDevice: 'Sign out device', revokeOthers: 'Sign out all other devices',
  keepCurrent: 'This device will stay signed in. Local files on the other devices will be kept.',
  refreshDevices: 'Refresh', unavailable: 'Could not reach Portal. Check your connection and try again.',
  denied: 'Access denied. Refresh your account details.', unconfirmed: 'Sign-out could not be confirmed. Refresh the device list before trying again.',
}

/** Chinese employee account copy. */
export const enterpriseZh: Record<keyof typeof enterpriseEn, string> = {
  enterprise: '企业账号', profileLink: '个人中心与密码', administration: 'Lify 管理后台',
  employeeNo: '工号', workEmail: '企业邮箱', position: '职位', departments: '所属部门',
  primaryDepartment: '主部门', unassigned: '未分配', devices: '有效设备', currentDevice: '当前设备',
  lastActive: '最近活跃', revokeDevice: '退出设备', revokeOthers: '退出其他全部设备',
  keepCurrent: '当前设备将保持登录，其他设备上的本地文件会保留。',
  refreshDevices: '刷新', unavailable: '无法连接 Portal，请检查网络后重试。',
  denied: '没有操作权限，请刷新账号资料。', unconfirmed: '无法确认是否已退出，请先刷新设备列表再重试。',
}
