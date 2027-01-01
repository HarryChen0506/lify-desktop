/** Employee account and personal device management. */
export const enterpriseEn = {
  backgroundTitle: 'Background and notifications', backgroundTasks: 'Run schedules after closing all windows',
  taskNotifications: 'Notify me when a task succeeds or fails', openAtLogin: 'Open at login',
  deviceData: 'Data on this device', offline: 'Offline · Saved conversations are available', reconnect: 'Reconnect',
  stillOffline: 'Still offline. Check your connection and try again.',
  until: 'Offline access ends', offlineAbout: 'About Lify', interrupted: 'Check interrupted tasks after reconnecting. They will not retry automatically.',
  clearDevice: 'Clear local data', clearDescription: 'Clears this account’s data and signs you out. Project files are kept.',
  preferenceError: 'Could not access local settings. Check system permissions and try again.',
  enterprise: 'Work account', profileLink: 'Profile and password', administration: 'Lify administration',
  employeeNo: 'Employee ID', workEmail: 'Work email', position: 'Job title', departments: 'Departments',
  primaryDepartment: 'Primary', unassigned: 'Unassigned', devices: 'Signed-in devices', currentDevice: 'This device',
  computer: 'Computer', refreshDeviceList: 'Refresh device list',
  lastActive: 'Last active', revokeDevice: 'Sign out device', revokeOthers: 'Sign out all other devices',
  keepCurrent: 'This device will stay signed in. Local files on the other devices will be kept.',
  refreshDevices: 'Refresh', unavailable: 'Could not reach Portal. Check your connection and try again.',
  denied: 'Access denied. Refresh your account details.', unconfirmed: 'Sign-out could not be confirmed. Refresh the device list before trying again.',
}

/** Chinese employee account copy. */
export const enterpriseZh: Record<keyof typeof enterpriseEn, string> = {
  backgroundTitle: '后台运行与通知', backgroundTasks: '关闭所有窗口后继续运行定时任务',
  taskNotifications: '任务完成或失败时通知我', openAtLogin: '开机启动',
  deviceData: '本机数据', offline: '离线模式 · 可查看本地历史', reconnect: '重新连接',
  stillOffline: '仍处于离线状态，请检查网络后重试。',
  until: '离线授权到期时间', offlineAbout: '关于 Lify', interrupted: '中断的任务不会自动重试。',
  clearDevice: '清除本机数据', clearDescription: '清除当前账号在本机的数据并退出登录，保留项目文件',
  preferenceError: '无法访问本机设置，请检查系统权限后重试',
  enterprise: '企业账号', profileLink: '个人中心与密码', administration: 'Lify 管理后台',
  employeeNo: '工号', workEmail: '企业邮箱', position: '职位', departments: '所属部门',
  primaryDepartment: '主部门', unassigned: '未分配', devices: '登录设备', currentDevice: '当前设备',
  computer: '电脑', refreshDeviceList: '刷新设备列表',
  lastActive: '最近活跃', revokeDevice: '退出设备', revokeOthers: '退出其他全部设备',
  keepCurrent: '当前设备将保持登录，其他设备上的本地文件会保留。',
  refreshDevices: '刷新', unavailable: '无法连接 Portal，请检查网络后重试。',
  denied: '没有操作权限，请刷新账号资料。', unconfirmed: '无法确认是否已退出，请先刷新设备列表再重试。',
}
