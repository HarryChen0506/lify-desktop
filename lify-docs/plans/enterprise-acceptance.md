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

## 本地联合验收

2026-12-30，Codex 在 macOS 15.6.1 ARM64 上使用 Lify Dev 0.4.0-rc.1（Desktop `feature/enterprise-login`，Node 26.15.1）和 Portal `feature/lify-desktop-auth`（Node 24.14.0）完成 6.1 的本地子集。Portal Web 构建产物和 API 使用同一回环端口，Web 会话使用内存，桌面会话使用独立 MySQL 8.4.9。两端提交编号记录在 Git 忽略的 `apps/desktop/.desktop-build/local-acceptance/joint/20261230/summary.json`。每次测试生成员工、密码、签名密钥与模型凭证。内外网路由和搜索均指向本机固定回复服务。

[联合用例](../../apps/desktop/tests/lify-joint.e2e.ts)通过实际 Electron 主进程和员工 Host 运行。测试接管打开外部链接的动作，把授权地址交给独立 Chrome，浏览器按实际页面完成登录和回环回调。外发确认、导出路径、断网和唤醒由测试控制。未验收操作系统默认浏览器分发、物理休眠、真实代理或受管终端公网封锁。

| [决策编号](enterprise-decisions.md) | 本次证据及限制 |
| --- | --- |
| 01、03、09、10、41、42 | 联调覆盖未授权拒绝、工号和邮箱登录、改密撤销旧会话、取消、已有浏览器会话、设备满额替换、资料跳转及账号不一致拒绝。首次发现选中设备时表单多发自动命名字段导致 400，Portal 改为直接提交单选组的 replacement 字段后通过。用例核对实际表单字段、回调和设备数。 |
| 02、11、29、37、38、39、43 | 联调通过签名配置、离线授权、重连刷新和配置更新。授权码竞争、轮换重放、期限、错误签名和结果不确定按两端定向测试验证。未等待真实的 30 天或 90 天。 |
| 04、07、12、27、28、30、31 | 多窗口共享数据，A → B → A 的浏览器存储隔离，离线可读历史，重启恢复草稿，联网后复核授权。安全存储不可用、任务退出确认及后台行为由原模拟用例和定向测试覆盖。未测开机自启。 |
| 05、06、08、21、32、40 | 联调核对本人资料、指定及批量设备撤销。两名员工含一名多部门员工，调用按主部门归集。推理中个人禁止使上游连接关闭并记录 MODEL_REVOKED，模拟唤醒复核后工作区关闭。管理员任免、调岗及直接越权请求由 Portal 集成测试覆盖。 |
| 15、16、17、18、19、20 | 六次调用与[原有样例](../../apps/desktop/tests/expected/lify-model-calls.json)一致。核对取消、外发确认、供应商凭证、模拟 Token 与用量记录脱敏。超时、无自动转发、留存清理由 Portal 测试覆盖。未验真实价格、供应商兼容、月报或配额。 |
| 22、23、24、35、36 | 无搜索服务时可对话。启用回环搜索后，Host 通过工具分片执行一次搜索并使用返回结果。导出诊断未增加推理或搜索次数。个人扩展、语音与项目指令未做跨仓专项验收。 |
| 26 | Portal 未提供反馈接口时，桌面提示拒绝并保留草稿。5.4 实现后的复验见[反馈联合验收](#反馈联合验收)。 |
| 13、14、25、33、34、44 | 实际联调只用 dev 身份，原中英文模拟测试另行复验。环境与版本限制沿用定向测试。三套部署、内网传输保护、正式分发、升级回退、Windows 和试点待对应环境验证。 |

Portal 项目检查通过 85 项，隔离库集成测试通过 7 项。Desktop 定向回归通过 552 项，跳过 1 项。指定的无密钥录制回放通过 3 项。原中英文 Electron 模拟用例通过 2 项，新增跨仓用例通过 1 项。英文模拟首次复验未观察到第三次外发确认，补充等待模型菜单关闭、核对当前模型及内网调用归属后通过。Host 与客户端聚合检查、定向静态检查通过。

### 反馈联合验收

2026-12-30，沿用上述 macOS 环境，在独立 MySQL 实例的两个空库分别应用 7 个迁移。使用实际 Electron、Portal Web 和 API 复验决策 05、19、20、21、26、34、36、39。两端测试提交及结果摘要保存在 Git 忽略的 `apps/desktop/.desktop-build/local-acceptance/joint/20261230/feedback.json`。此前的本地验收记录保留。

| 场景 | 结果 |
| --- | --- |
| 主动提交 | 纯正文、仅截图、仅诊断和两种附件同时提交各收到一个 UUID，与员工、客户端信息及附件类型一起核对。仅截取测试页面标题。移除截图后不上传，诊断默认关闭，重新检测后取消勾选。成功后重新打开表单为空。 |
| 异常与离线 | 非法 PNG 在本机拦截。夹具一次性返回 403 或 503，均未写库。实际事务提交后断开响应，后台仅多一条记录。403 显示拒绝，503 与断开响应提示核实结果，当前正文和截图均保留。共 7 次提交请求、5 条记录，未观察到自动重发。离线关于页无反馈入口。 |
| 成本与隐私 | 诊断导出和反馈操作前后，模拟供应商调用、模型授权记录数、用量明细与搜索次数一致。检查诊断和审计中未出现测试正文、凭证或图片样例。 |
| 后台与权限 | Chrome 管理页按关联请求编号筛选，附件按需读取且响应禁止缓存。提交人、其他员工及撤权后的管理员均收到 403。管理员追加备注，平台管理员通过同源接口验证旧版本冲突、处理、解决、重新处理和关闭。核对 5 条处理记录、5 次操作审计及 2 次附件读取审计。 |
| 留存与清理 | Portal 隔离库测试用调整时间的样例复验附件到期、重新打开、结束后留存和清理。默认截图及诊断各从提交起保留 30 天，正文及历史从解决或关闭起保留 365 天，审计独立保留 365 天。联调退出后员工、会话、反馈、附件、处理及审计表均为空。 |

Portal 项目检查 85 项、隔离库测试 13 项及 Web 构建通过。Desktop 跨仓用例通过，定向回归 552 项通过、1 项跳过，无密钥回放及 Host 和客户端聚合检查通过。英文模拟通过，中文模拟首次在返回设置页等待员工邮箱时超时，单独复验通过，原因未确定。开发和测试内网、实际代理、定时清理、传输保护、Windows 及发布验收仍待对应环境验证。

### 联合复验

1. 在 macOS 准备 Chrome 及上文所列 Desktop 开发运行时和构建产物。按 Portal 仓库 `docs/lify-desktop.md` 的 6.1 说明准备独立空库 `lify61_test`、Prisma Client 和 Web 产物。另用 `lify51_test` 执行 Portal 原有回归。
2. 在临时进程环境设置 `LIFY_JOINT_PORTAL`、`LIFY_JOINT_NODE` 和 `LIFY_JOINT_DATABASE_URL`，分别指向 Portal 仓库、Portal Node 可执行文件和回环专用库。未设置仓库路径时用例跳过。不要设置模拟登录开关或供应商密钥。
3. 在 Desktop 根目录执行 `pnpm run test:e2e apps/desktop/tests/lify-joint.e2e.ts --retry=0 --testTimeout=180000`。核对单项通过，结束后销毁临时实例。日常开发仍使用 `pnpm run dev`。
