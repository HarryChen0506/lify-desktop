/** Fictitious Portal responses shared by the source launcher and protocol tests. */
export const employees = {
  engineer: {
    user: {
      userId: 'mock-001', displayName: '林示例', employeeNo: 'E001', email: 'lin@example.invalid',
      position: '工程师', avatarUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABgAAAAYCAIAAABvFaqvAAAAH0lEQVR4nGMQriilCmIYNWjUoFGDRg0aNWjUoIE3CACdxkAfGA1+XgAAAABJRU5ErkJggg==', primaryDepartmentId: 'd1',
      departments: [
        { id: 'd1', name: '研发部', path: '技术中心 / 研发部', isPrimary: true },
        { id: 'd2', name: '项目组', path: '项目组', isPrimary: false },
      ],
    },
    permissions: { canUseLify: true, canManageLify: false },
  },
  manager: {
    user: {
      userId: 'mock-002', displayName: '陈示例', employeeNo: 'E002', email: 'chen@example.invalid',
      position: '项目经理', avatarUrl: null, primaryDepartmentId: 'd2',
      departments: [{ id: 'd2', name: '项目组', path: '项目组', isPrimary: true }],
    },
    permissions: { canUseLify: true, canManageLify: true },
  },
} as const

/** Synthetic routes never contact an upstream provider. */
export const config = {
  foregroundMinutes: 5, backgroundMinutes: 15,
  environment: 'dev', version: 1, offlineHours: 24, deviceLimit: 5, models: [
    { id: 'lify-internal', name: 'Lify Local', providerName: 'Office AI', source: 'internal', contextWindow: 128000 },
    { id: 'lify-external', name: 'Lify Cloud', providerName: 'Cloud AI', source: 'external', contextWindow: 128000 },
  ], defaultModel: 'lify-internal',
} as const

/** OAuth extensions used only when the browser cannot complete authorization. */
export const refusals = {
  denied: { error: 'access_denied', code: 'LIFY_ACCESS_DENIED' },
  full: { error: 'access_denied', code: 'DEVICE_LIMIT_EXCEEDED' },
} as const
