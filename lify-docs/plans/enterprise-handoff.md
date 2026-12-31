# Lify 企业版开发交接 · 2026-12-31

分支 `feature/enterprise-login`。已完成[环境隔离及桌面热更新](../engineering/development.md#构建与启动)。第 4.5 步反馈与诊断已提交。第 4.6 步已完成 [macOS 模拟验收](enterprise-acceptance.md)，5.1 至 5.4 已在 Portal 分支 `feature/lify-desktop-auth` 实现并通过 [6.1 本地联合验收](enterprise-acceptance.md#本地联合验收)。Windows 只做了此前的本地预检。

**[6.4 方案 B 本机验收通过](enterprise-6.4-report.md)，待现场复核。** Portal 候选版本为 `fix/lify-session-errors` 的 `1c1b733`，日常分支仍在 `87fd57e`。保留方案 A、B 和修复工作树。临时目录不保证长期保留，复用前先核对监听、配置、容器身份及数据批次，不要从日常受监听目录重新复制依赖或直接重跑初始化。

## 新会话从这里开始

1. 阅读根目录 `AGENTS.md` 和 [Lify 文档索引](../README.zh.md)，运行 `git status -sb` 和 `git log -3 --oneline` 核对现场。日常开发用 `pnpm run dev`，测试环境用 `LIFY_ENV=test pnpm run dev`。源码启动拒绝 prod。
2. 先看[分期计划](enterprise-plan.md)的当前进度，再按需阅读[环境方案](../design/environments.md)、[企业账号方案](../design/enterprise-account.md)和[本地开发指南](../engineering/development.md)。Portal 中的 `lify` 属于旧 Web 子系统 `agent-works`，不能沿用其身份或换票逻辑。一期手动分发。
3. 本机三套入口在 Git 忽略的 `apps/desktop/.lify/portals.json`，API 为同源 `/api`。同目录的 `*.draft.json` 缺少正式配置，不能直接出包。不要将真实地址、配置摘要、凭证或验收产物提交到仓库。

## 已验证和未验证

- **会话及安全存储**　macOS Electron 在临时应用目录下通过系统安全存储完成登录、重启恢复及退出。模拟不可用时须确认临时在线，重启不恢复。回环测试覆盖并发刷新、轮换重放、结果未知、存储故障、跨账号拒绝、退出撤销失败及 30 天与 90 天期限。复验重启请保持同一模拟 Portal 运行，见[本地开发指南](../engineering/development.md#企业登录开发准备)。

- **登录插件**　macOS 已核对系统浏览器请求本机模拟授权页。中英文 Electron 端到端测试用独立浏览器窗口完成取消、设备满额、重试、确认和返回切换入口。插件测试覆盖两名员工、错误状态、重复换票防护、超时、关闭、跨环境配置及迟到响应。未使用真实账号或模型。

- **macOS ARM64**　开发版和测试版可同时运行。旧开发目录须先备份再手动迁移，目录冲突会阻止启动。测试版完成覆盖升级、卸载保留、重装和回退。相同源码的不同版本号未覆盖数据库格式迁移。
- **反馈与诊断**　macOS Electron 在中英文账号窗口验证反馈草稿、拒绝后重试、可选截图和诊断、回执、手动检查及导出。保存对话框用测试路径替代，导出读回真实文件。定向测试覆盖跨员工隔离、异常输入、服务故障与恢复、无推理和无搜索查询。入口见 `apps/desktop/src/lify-support.ts`、`client/EnterpriseSupport.tsx` 和[模拟接口](../design/enterprise-api.md#本地模拟样例)。Portal 反馈处理和附件访问已通过[本地反馈联合验收](enterprise-acceptance.md#反馈联合验收)。开发内网的代理、运维调度与搜索健康端点待现场复核。
- **模型与联网**　macOS Electron 在真实员工 Host 中验证未配置搜索时的内网对话、网页抓取与文件工具声明、切换外部模型时取消及确认、同一会话继续使用，以及模拟工具调用经过本机 SearXNG 返回结果。原生弹窗选择由测试模拟。单测覆盖一次性凭证、权限、撤销、流中断、取消、故障及搜索错误。入口见 `apps/desktop/src/lify-models.ts`、`apps/desktop-host/src/lify-provider.ts` 和 `apps/desktop/scripts/lify-mock/gateway.ts`。未连接真实供应商、企业搜索或外网插件源。
- **窗口及后台任务**　macOS Electron 在隔离目录用真实 Host 创建定时任务，模拟原生确认选择，验证取消后恢复请求、确认后换人、关窗后台保留、重新打开、模拟休眠取消旧确认、唤醒断网锁定和重连撤权。定向测试覆盖会话排队、作业、调度投递与恢复、后台偏好和通知清理。尚未实测系统睡眠、系统通知送达、安装版开机启动、真实模型流和第三方工具中断。入口见 `apps/desktop/src/lify-background.ts`、`lify-tasks.ts` 和 `apps/desktop-host/src/quit-inspection.ts`。
- **账号与设备**　企业窗口通过 `src/lify-employee.ts` 和 `ui-settings-account` 显示资料和设备。macOS Electron 已验证中英文、明暗主题、键盘取消、单台及其他全部设备退出、管理入口和浏览器身份不一致。模拟接口覆盖满额替换和归属校验。浏览器仍使用模拟身份。
- **工作区隔离**　macOS Electron 通过本机 Host 验证林示例 → 陈示例 → 林示例、多窗口存储隔离、离线重启、会话文本搜索、草稿重连保留及勾选清除。目录测试覆盖旧数据、项目文件、凭证与链接替换。企业欢迎页保留为账号窗口。真实模型和第三方插件联调待安排。
- **离线授权与配置**　macOS Electron 已验证加密记录离线重启、重新连接和退出。回环测试覆盖配置更新及降级、签名错误、回拨、到期、撤权、临时登录和版本不兼容。验签与在线检查见 `src/lify-policy.ts`、`src/lify-policy-client.ts`。
- **双包隔离**　同版本 `0.4.0-rc.1.20261230.1` 的 Lify 和 Lify Test 在临时用户目录并装，分别使用 `~/.lify` 和 `~/.lify-test`。两种启动顺序、重复启动、独立退出、历史会话和存储隔离均通过。使用本地模拟模型与占位登录字段，未验证真实登录。验收包来自提交前的工作区，不能作为发布产物。
- **发布限制**　macOS 本机验收可生成未签名的 Test DMG，App 使用临时签名。正式发布需要受保护任务、干净提交、审核清单、签名和 macOS 公证。6.2 已修复 Computer Use 助手的 Swift actor 隔离编译问题，隔离副本的 macOS ARM64 完整构建 12 项通过。两轮 Test DMG 出包、安装、升级与回退通过，按[离线构建手册](enterprise-offline-build.md)复验。[6.2-H 同版本复验](enterprise-acceptance.md#62-h-同版本可复现性)已消除 CSS Modules 和 Inspector 的构建路径差异。[6.2-J Python 字节码与应用外层](enterprise-acceptance.md#62-j-python-字节码与应用外层)已消除 168 项应用文件差异。两轮 Test 应用内容、权限和符号链接一致。[6.2-K 容器诊断](enterprise-acceptance.md#62-k-dmg-容器诊断)已结束，DMG 字节级一致性列为非阻塞优化项。详见[本机发布验收准备](enterprise-acceptance.md#62-本机发布验收准备)。
- **Windows**　用户选择暂不启动虚拟机。x64 和 ARM64 各三套配置已检查，12 个测试文件共 284 项通过。安装标识、默认目录、更新缓存按环境分离，同一环境的两种架构共用安装标识。未生成 EXE，未实际操作注册表或安装应用。

本机证据位于 `apps/desktop/.desktop-build/`。双包记录见 `local-acceptance/mac-arm64/20261230/`，Windows 预检见 `local-acceptance/windows-preflight/20261230/`，历史升级和回退记录见 `targets/mac-arm64/lify/test/unsigned-artifacts/`，6.2-G 的镜像和安装记录见 `local-acceptance/offline/`。这些目录不随 Git 同步。

## 接下来

6.5 及后续阶段等待确认。修复分支领先日常分支两个提交。获得合并授权并安排维护窗口后，先复核分支关系，仍可快进时优先保留两次提交并快进合并，再核对日常业务和企业版兼容性。若分支已分叉，重新评审集成方案。

1. 查看[模拟验收及脱敏样例](enterprise-acceptance.md)和[联调前待核对清单](../design/enterprise-api.md#联调前待核对)。[开发内网验收准备](enterprise-acceptance.md#开发内网验收准备)已覆盖两端离线预检、本机单层 Nginx、搜索健康检查及清理命令。[6.1-E 独立演练](enterprise-acceptance.md#61-e-本机独立演练)已在本机用虚构员工和隔离库验证，验收账号与临时凭证按批次重新生成。[6.1-F 本机环境核验](enterprise-acceptance.md#61-f-本机环境核验)、[6.1-G 本机认证与设备](enterprise-acceptance.md#61-g-本机认证与设备)、[6.1-H 本机模型网关、搜索与诊断](enterprise-acceptance.md#61-h-本机模型网关搜索与诊断)、[6.1-I 本机反馈与管理闭环](enterprise-acceptance.md#61-i-本机反馈与管理闭环)和[6.1-J 本机到期清理与调度](enterprise-acceptance.md#61-j-本机到期清理与调度)已完成。默认浏览器分发待人工复核。继续前按 J 手册和脱敏报告核对清理后批次。开发内网现场仍需核对运维调度、告警渠道和备份策略。
2. 联调使用独立 MySQL、虚构员工和回环模拟供应商，不复用旧 Web 子系统。[6.3 三环境接入](enterprise-acceptance.md#63-三环境接入)已完成本机验证。现场先核对三套配置及[生产 HTTP 例外](../design/environments.md#ip-直连与登录保护)，真实账号、供应商联调与试点另行安排。
3. Windows 仍暂缓，不启动虚拟机。获准使用 Windows 主机后，先读[Windows 打包与签名说明](../../apps/desktop/windows-signing/README.md)，核对工具链及测试清单。x64 依次运行 `pnpm --dir apps/desktop run check:package win-x64 --unsigned` 和 `pnpm --dir apps/desktop run package:win:x64:unsigned`，ARM64 使用对应架构。复验并装、快捷方式、卸载注册、会话隔离、升级和回退，正式签名包另验。

代码入口在 `apps/desktop/`。环境校验和目录选择见 `src/lify-environment.ts`、`src/lify-profile.ts`，主进程与 Host 配置见 `src/main.ts`，打包和归档检查见 `scripts/package-target.ts`、`scripts/electron-builder-config.mjs`、`scripts/verify-lify-package.ts`。快速回归可执行 `pnpm exec vitest run apps/desktop/tests/lify-environment.spec.ts apps/desktop/tests/lify-development.spec.ts`。
