# Lify 企业版开发交接 · 2026-12-30

分支 `feature/enterprise-login`。已完成[环境隔离及桌面热更新](../engineering/development.md#构建与启动)。第 3.2 步已提交模拟服务及接口样例。第 3.3 步已在 macOS 验证桌面模拟登录，真实 Portal 及工作区未接入。Windows 只做了此前的本地预检。

## 新会话从这里开始

1. 阅读根目录 `AGENTS.md` 和 [Lify 文档索引](../README.zh.md)，运行 `git status -sb` 和 `git log -3 --oneline` 核对现场。日常开发用 `pnpm run dev`，测试环境用 `LIFY_ENV=test pnpm run dev`。源码启动拒绝 prod。
2. 先看[分期计划](enterprise-plan.md)的当前进度，再按需阅读[环境方案](../design/environments.md)、[企业账号方案](../design/enterprise-account.md)和[本地开发指南](../engineering/development.md)。只修改 Lify。Portal 中的 `lify` 属于旧 Web 子系统 `agent-works`，不能沿用其身份或换票逻辑。一期手动分发。
3. 本机三套入口在 Git 忽略的 `apps/desktop/.lify/portals.json`，API 为同源 `/api`。同目录的 `*.draft.json` 缺少正式配置，不能直接出包。不要将真实地址、配置摘要、凭证或验收产物提交到仓库。

## 已验证和未验证

- **登录插件**　macOS 已核对系统浏览器请求本机模拟授权页。中英文 Electron 端到端测试用独立浏览器窗口完成取消、设备满额、重试、确认和返回切换入口。插件测试覆盖两名员工、错误状态、重复换票防护、超时、关闭、跨环境配置及迟到响应。未使用真实账号或模型。

- **macOS ARM64**　开发版和测试版可同时运行。旧开发目录须先备份再手动迁移，目录冲突会阻止启动。测试版完成覆盖升级、卸载保留、重装和回退。相同源码的不同版本号未覆盖数据库格式迁移。
- **双包隔离**　同版本 `0.4.0-rc.1.20261230.1` 的 Lify 和 Lify Test 在临时用户目录并装，分别使用 `~/.lify` 和 `~/.lify-test`。两种启动顺序、重复启动、独立退出、历史会话和存储隔离均通过。使用本地模拟模型与占位登录字段，未验证真实登录。验收包来自提交前的工作区，不能作为发布产物。
- **发布限制**　仅本次 macOS 验收获准生成未签名候选包，使用临时签名，未公证。一次性构建副本已清理，正式入口仍拒绝未签名生产包。正式发布需要受保护任务、干净提交、审核清单、签名和 macOS 公证。完整构建仍需复核 Computer Use 助手的 Swift 编译问题。
- **Windows**　用户选择暂不启动虚拟机。x64 和 ARM64 各三套配置已检查，12 个测试文件共 284 项通过。安装标识、默认目录、更新缓存按环境分离，同一环境的两种架构共用安装标识。未生成 EXE，未实际操作注册表或安装应用。

本机证据位于 `apps/desktop/.desktop-build/`。双包记录见 `local-acceptance/mac-arm64/20261230/`，Windows 预检见 `local-acceptance/windows-preflight/20261230/`，升级和回退记录见 `targets/mac-arm64/lify/test/unsigned-artifacts/`。这些目录不随 Git 同步。

## 接下来

1. 从[第 3.4 步](enterprise-plan.md#桌面客户端与模拟服务)开始。先读[账号方案](../design/enterprise-account.md)、[模拟接口](../design/enterprise-api.md#本地模拟样例)和[开发入口](../engineering/development.md#企业登录开发准备)。`src/main.ts` 在加载工作区前装配 `src/lify-account.ts`，当前换票后仅验证资料及配置并显示姓名、主部门，不持久化令牌。下一步实现安全存储、临时在线、刷新轮换及撤销，扩充模拟服务，保留模拟账号与真实目录隔离。
2. 完成 Lify 模拟验收后，另行安排 Portal。当前不修改 `agent-portal` 或 `agent-works`，不复用旧 Web 子系统。真实账号、模型联调与试点在两端完成且[传输保护](../design/environments.md#ip-直连与登录保护)通过后进行。普通 HTTP 仅用于受控测试身份和虚构数据。
3. Windows 仍暂缓，不启动虚拟机。获准使用 Windows 主机后，先读[Windows 打包与签名说明](../../apps/desktop/windows-signing/README.md)，核对工具链及测试清单。x64 依次运行 `pnpm --dir apps/desktop run check:package win-x64 --unsigned` 和 `pnpm --dir apps/desktop run package:win:x64:unsigned`，ARM64 使用对应架构。复验并装、快捷方式、卸载注册、会话隔离、升级和回退，正式签名包另验。

代码入口在 `apps/desktop/`。环境校验和目录选择见 `src/lify-environment.ts`、`src/lify-profile.ts`，主进程与 Host 配置见 `src/main.ts`，打包和归档检查见 `scripts/package-target.ts`、`scripts/electron-builder-config.mjs`、`scripts/verify-lify-package.ts`。快速回归可执行 `pnpm exec vitest run apps/desktop/tests/lify-environment.spec.ts apps/desktop/tests/lify-development.spec.ts`。
