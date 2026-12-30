# Lify 企业版第 4.6 步模拟验收

2026-12-30 在 macOS 15.6.1 ARM64 上使用 Lify Dev `0.4.0-rc.1` 验证。范围为 `feature/enterprise-login` 上的第 4.5 步提交及本次验收改动。执行方为 Lify 桌面开发侧（Codex 本机执行）。使用临时用户目录、回环 Portal、虚构员工和固定回复。验收只覆盖桌面模拟流程，真实服务、正式包和 Windows 尚未验收。

## 证据与结论

| 验收项 | 观察结果 | 证据范围 |
| --- | --- | --- |
| 登录和设备 | 同一授权码并发换票只成功一次。跨环境、错误校验值、换票重放及撤销后访问被拒绝。达到设备上限时先确认替换。 | [模拟服务测试](../../apps/desktop/tests/lify-mock.spec.ts)与[账号测试](../../apps/desktop/tests/lify-account.spec.ts)。真实事务隔离和强制改密待 Portal 复验。 |
| 会话及隔离 | 系统安全存储可用时重启恢复，不可用时确认临时登录。员工 A → B → A 隔离窗口和数据。离线可读历史及保留草稿，重连先复核权限。 | [中英文 Electron 测试](../../apps/desktop/tests/lify-login.e2e.ts)使用独立授权窗口。休眠、唤醒与弹窗选择由测试控制，未测物理休眠。 |
| 模型与搜索 | 内网文本及搜索工具返回的对话均从员工会话目录读回。停止生成后网关并发数归零。取消外发没有调用记录，允许后同一会话可继续，切回内网后再次外发重新确认。 | 员工 Host 和会话存储使用本机真实实现。模型、外部供应商和搜索引擎为模拟服务，未验证真实上游或费用。 |
| 反馈与诊断 | 失败保留草稿，主动提交后收到编号。截图和诊断可分开选择。导出的 JSON 不含正文、凭证及员工标识。诊断不推理、不提交搜索词。 | 保存路径由测试提供。提交只在模拟服务内存中保存，未验证长期留存及管理员处理。 |
| 环境和安装 | 本次复验安装身份、交叉配置拒绝、数据目录及 ASAR 资源检查。历史三份 DMG 分别与本地校验文件相符。 | [环境测试](../../apps/desktop/tests/lify-environment.spec.ts)使用合成清单。双包并装和回退沿用[历史证据](enterprise-plan.md)，未用本次代码重打包。 |

本次定向回归 25 个文件共 552 项通过，Windows 路径大小写用例在 macOS 跳过。无密钥录制会话回放选中 3 项，均通过。中英文 Electron 用例各 1 项通过。桌面和 Host 单独构建，Host 与客户端聚合检查通过。完整发行构建的 Swift 助手问题仍见[分期计划](enterprise-plan.md)。

## 交付给 Portal 的样例

以[模拟接口](../design/enterprise-api.md#本地模拟样例)为字段约定草案。下列快照是从模拟请求或桌面结果中选取的稳定字段，不能作为登录凭证或可验签响应。重新运行测试时，服务会生成新的密钥、随机数、会话和请求编号。

| 样例 | 复核方法 |
| --- | --- |
| [员工、设备、模型、诊断及反馈](../../apps/desktop/tests/expected/lify-enterprise.json) | 使用[虚构员工](../../apps/desktop/scripts/lify-mock/examples.ts)。林示例可使用两条路由，无管理权限。陈示例可进入管理后台，仅有内网模型。设备按本人统计。 |
| [拒绝响应](../../apps/desktop/tests/expected/lify-refusals.json) | 陈示例并发重复换票、请求未获准的外部模型、退出后再读本人资料，分别得到 400、403 和 401。业务错误的请求编号与响应头核对后省略。 |
| [模型调用顺序](../../apps/desktop/tests/expected/lify-model-calls.json) | 英文工作区先成功调用内网，再停止一次生成。取消外发后确认、继续、返回内网及再次确认外发。只保留模型、来源、结果和错误码。 |

真实联调前按[待核对清单](../design/enterprise-api.md#联调前待核对)逐条确认。另需 IT 在无公网终端验证安装、代理、系统浏览器回环、传输保护及升级行为。普通 HTTP 仅供受控测试身份和虚构数据使用。Windows 继续暂缓。

## 复验步骤

在仓库根目录执行。日常开发使用 `pnpm run dev`，交互验收按[本地开发指南](../engineering/development.md#企业登录开发准备)显式开启模拟服务。Electron 用例需要已准备的开发运行时和 Web 产物，缺少构建或非 macOS 时会跳过，不能将跳过计为通过。

```sh
(cd apps/desktop-host && pnpm exec tsc-compat -b && pnpm exec tsdown --config-loader native)
pnpm --dir apps/desktop run build
pnpm run build:check
pnpm exec vitest run --maxWorkers=3 \
  apps/desktop-host/tests/{quit-inspection,lify-provider}.spec.ts \
  apps/desktop/tests/{desktop-package-environment,macos-package-preset,macos-package-settings}.spec.ts \
  apps/desktop/tests/{lify-*,welcome-window,welcome-startup,welcome-host,host-process,project-manager,web-document}.spec.ts \
  packages/schedule/schedule/tests/{runtime,recovery,delivery,domain-restart,execution}.spec.ts packages/web/web/tests
DSH_SNAPSHOT=replay pnpm run test:snapshot snapshots/session/headless.snapshot.ts -t 'web-search-unconfigured|web-fetch'
pnpm run test:e2e apps/desktop/tests/lify-login.e2e.ts --retry=0
```

录制会话回放覆盖共享的网页抓取、传输失败及未配置搜索场景。Lify 路由和员工会话另由 Electron 及上述快照验证。核对 Git 差异，不能以更新预期文件代替排查。版本、提交、环境摘要和本机证据仅存放在 Git 忽略的 `apps/desktop/.desktop-build/local-acceptance/`。不要附带真实地址、令牌、签名、日志或工作区正文。
