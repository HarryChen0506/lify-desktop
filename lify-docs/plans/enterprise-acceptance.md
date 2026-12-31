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

## 开发内网验收准备

范围为 6.1 的 macOS 开发版。日常启动仍用 `pnpm run dev`。本地直连、Docker 代理、开发内网和测试内网分开记录。以下预检不联网。只有在目标环境另行获准后才执行现场步骤。

### 离线预检

1. 使用独立的虚构数据环境。按[开发指南](../engineering/development.md#企业版环境配置与打包)准备绝对路径 `LIFY_CONFIG`、独立登记表 `LIFY_PORTALS` 和审核值 `LIFY_DEV_SHA256`。公开清单必须包含 dev 验签公钥。两端读取同一份公开清单，私钥只在 Portal 进程中生成或注入。移除所有 `LIFY_MOCK_` 变量。
2. 在 Desktop 根目录执行 `LIFY_ENV=dev node apps/desktop/scripts/lify-preflight.ts`。期望 `ok:desktop-dev`。在 Portal 根目录按其 `docs/lify-desktop.md` 的离线预检步骤核对数据库连接串、注册信息、公钥和回环路由，期望 `ok:portal-dev`。
3. 任一命令非零退出即暂停。`missing` 时补齐指定配置，`failed` 时检查环境、入口、登记、清单摘要或目录冲突。旧目录先备份，再按开发指南迁移。不要修改审核值绕过失败。库权限、实际服务身份、网络出口及代理日志仍需人工核验。

### 本机代理复验

按[联合复验](#联合复验)准备空库、运行时和三个联调变量。另需本机 Docker Desktop、可用的本地 Docker 套接字和已缓存的 `nginx:1.28-alpine`。仅在本机执行以下命令。

```sh
LIFY_JOINT_PROXY=1 pnpm run test:e2e apps/desktop/tests/lify-joint.e2e.ts --retry=0 --testTimeout=180000
```

用例自动生成临时清单，运行两端预检，通过 Nginx 加载 Portal Web 和 API。检查首段可见后取消、流中撤权、上传限制、回执丢失、附件权限、日志和清理结果。搜索故障与恢复各只访问一次健康端点。结束后核对临时代理已退出、业务表无残留，销毁专用实例。异常中断后检查容器和临时文件，重新准备空库。没有设置 `LIFY_JOINT_PORTAL` 时跳过，不计通过。

### 6.1-E 本机独立演练

在 macOS 本机使用 Portal 仓库的 `docs/lify-desktop.md` 中「6.1-E 独立演练工具」准备独立批次。只把生成的 `dev.json` 复制到 Desktop 的私有配置目录。Portal 的私钥、模拟模型凭证、账号初始口令和数据库连接串留在服务端。默认模板使用本机回环入口，模拟模型与模拟搜索分进程运行。全程不需要访问实际内网。

在单独的 Desktop 终端按[清单审核步骤](../engineering/development.md#企业版环境配置与打包)核对公开字段并设置 `LIFY_DEV_SHA256`。设置 `LIFY_CONFIG` 为公开清单的绝对路径。在仓库根目录运行以下离线检查。

```sh
export LIFY_ENV=dev
export LIFY_PORTALS="$PWD/apps/desktop/scripts/lify-rehearsal-portals.example.json"
node apps/desktop/scripts/lify-preflight.ts --rehearsal
```

期望 `ok:desktop-rehearsal`。示例登记表只用于本机演练，test 和 prod 地址是占位值。改动默认端口时在 Git 忽略目录使用登记表副本，确保 dev 与同批次清单一致。预检要求显式登记表、回环地址和演练版本号，并核对应用、受众、公钥、审核摘要和本地数据目录。发现服务端配置变量时换用干净终端。检查失败时先修复对应配置，不自动更新审核值。

日常开发仍使用 `pnpm run dev`。演练变量只在专用终端中使用。预检不会启动桌面、创建工作区、访问 Portal 或证明现场网络可用。独立工具使用 `lify61e_test`，与[联合复验](#联合复验)的自动夹具分开。结束后按 Portal 手册清理批次，移除本机临时清单和变量，保留原有用户数据。

### 6.1-F 本机环境核验

方案 A 在 macOS 回环地址运行。F5 先记录日常 Portal 的监听进程、配置文件摘要和 Desktop 目录状态。F6 至 F9 按 Portal 仓库的 `docs/lify-desktop.md` 中「6.1-F 本机环境核验」启动独立环境。日常开发仍用 `pnpm run dev`，不要向日常终端导入验收配置。

F10 在独立终端设置 `RUN` 为本批次私有目录。核对 `batch/dev.json` 的 dev 注册、批次、公钥、入口和签发方。两处地址均为 `http://127.0.0.1:39160`，API 追加 `/api`。按[清单审核步骤](../engineering/development.md#企业版环境配置与打包)单独设置 `LIFY_DEV_SHA256`。首次准备复制公开清单并创建私有目录，复核时省略源文件。

```sh
node apps/desktop/scripts/lify-local.ts "$RUN/desktop" "$RUN/batch/dev.json"
node apps/desktop/scripts/lify-local.ts "$RUN/desktop"
```

两次都应输出 `ok:desktop-local`。后续获准启动时，Electron 在加载主进程前将 home 指向 `desktop/home`，Chrome 使用独立的 `desktop/chrome` 用户目录。这里只核验配置和目录，不启动客户端。对照 F5 基线，记录迁移数、虚构数据数量、健康检查及模拟调用计数。该记录只覆盖本机就绪状态，登录与业务验收、测试内网及 Windows 仍待单独确认。

### 6.1-G 本机认证与设备

方案 A 沿用 F 的私有目录、前台进程和独立数据库。先复核日常监听进程与配置基线。按 Portal 手册运行该批次的认证准备命令，确认首位员工有一台模拟旧设备，第二位员工有三台有效设备。将 F 阶段独立审核的摘要以无换行文本保存在私有目录的 `review.sha256`，仅属当前批次。确认两端为相邻仓库，已有本地 Desktop 构建、Chrome 和 Portal 指定版本的 Node。

在 Desktop 根目录设置 `RUN` 为本批次私有目录，`LIFY_JOINT_NODE` 为 Portal 的 Node 可执行文件绝对路径。仅在专用终端执行[认证用例](../../apps/desktop/tests/lify-local-auth.e2e.ts)，确认实际执行一项并通过。未指定批次时跳过。不要并发运行或自动重试。

```sh
LIFY_LOCAL_AUTH="$RUN" LIFY_JOINT_NODE="$LIFY_JOINT_NODE" pnpm run test:e2e apps/desktop/tests/lify-local-auth.e2e.ts --retry=0 --testTimeout=240000
```

| 场景 | 通过条件 |
| --- | --- |
| G1、G2 | 验收容器、端口、配置及虚构数据归属匹配。Electron 和 Chrome 各用独立子目录，系统默认浏览器未启动。 |
| G3 至 G5 | 未授权员工和平台管理员均无法进入工作区。首次改密撤销旧桌面会话，旧密码失效。取消不占设备，再次授权复用浏览器会话。本人资料可打开，浏览器账号不符时拒绝访问。 |
| G6、G7 | 邮箱登录后仅列出三台有效设备。取消替换保留原列表，确认后仅换掉所选设备。员工切换后本地草稿和浏览器存储隔离，切回原员工可恢复。 |
| G8 | 模拟 Portal 不可达，重启后恢复离线草稿。重连并再次在线启动后沿用同一台设备。 |
| G9、G10 | 普通员工不能下线其他员工设备。管理员指定下线、全部下线不影响另一员工。个人禁止后模拟唤醒，工作区关闭。移除禁止后重新登录，检查设备、审计及零模型调用和零搜索请求。 |

macOS 方案 A 已通过以上场景。验收入口在加载主进程前设置 Electron 的 home，系统安全存储沿用系统环境。授权页由独立 Chrome 打开，管理操作通过同源 Portal API 完成。模拟断网仅作用于验收客户端，未覆盖物理休眠、系统默认浏览器分发或测试内网。保留私有批次供后续验收，记录按[脱敏记录模板](#脱敏记录模板)保存。

### 6.1-H 本机模型网关、搜索与诊断

方案 A 沿用 F 的前台服务和 G 在私有目录中记录的 `G-active.json`。确认上次的 Electron 和 Chrome 已关闭，日常 Portal 进程和配置未变。按 Portal 手册的「6.1-H 本机模型网关、搜索与诊断」检查当前批次，保留已有模拟用量。设置与 G 相同的 `RUN` 和 `LIFY_JOINT_NODE`，在 Desktop 根目录独立终端运行[专项用例](../../apps/desktop/tests/lify-local-model.e2e.ts)。核对实际执行一项并通过。未设置批次时跳过，禁止并行或自动重试。

```sh
LIFY_LOCAL_MODEL="$RUN" LIFY_JOINT_NODE="$LIFY_JOINT_NODE" pnpm run test:e2e apps/desktop/tests/lify-local-model.e2e.ts --retry=0 --testTimeout=300000
```

| 场景 | 通过条件 |
| --- | --- |
| H1、H2 | 容器、设备、模拟路由和批次归属匹配。第一位员工可选择两种模型，第二位员工仅可使用内网模型。 |
| H3、H4 | 正常回复及用量可核对。首段出现时上游仍有活动连接，停止后连接归零。模拟断流后记录失败并可继续对话。 |
| H5 至 H7 | 取消外发不调用模型。允许、继续、切回及再次确认符合[调用顺序](../../apps/desktop/tests/expected/lify-model-calls.json)。核对票据约束、主部门、设备归属、版本、状态及模拟用量。 |
| H8 | 搜索场景增加两次模拟调用及一次搜索。只核对本轮新增回复，从第二位员工会话读回工具结果及最终回复。 |
| H9、H10 | 已配置、客户端模拟 503、恢复及未配置时分别为 ok、failed、ok、missing。未配置时可普通对话。诊断八项及导出字段符合白名单，模型调用、用量、票据、搜索业务次数不变。 |
| H11、H12 | 流中设置个人禁止后上游断开，记录 MODEL_REVOKED。模拟唤醒后工作区关闭。移除禁止并复验登录，回到第一位员工，确认配置与授权恢复。 |

本机固定回复服务识别最后一条用户角色消息。断流和工具样例在普通对话之后发送，按实际中断及搜索计数判定。外部模型也只使用本机模拟路由，确认弹窗由用例控制。健康端点返回 503 的场景在客户端模拟，未停止服务。正常诊断每次增加一次真实回环健康探针，未配置和客户端模拟失败均不访问搜索服务。临时移除和恢复搜索地址各产生一个配置版本。每轮保留用量及审计，以前后差值记录结果，后续阶段不再要求累计调用为零。

### 6.1-I 本机反馈与管理闭环

方案 A 沿用 F 的独立服务与 G 的客户端目录。按 H 的记录核对当前模型、搜索与用量基线。保持原有 Portal 运行，在 Desktop 根目录设置与 G 相同的 `RUN` 和 `LIFY_JOINT_NODE`，执行[反馈专项用例](../../apps/desktop/tests/lify-local-feedback.e2e.ts)。Desktop 使用已保留的第一位员工会话。先关闭上轮验收客户端，执行时使用虚构正文和合成 PNG。用例保留本轮样例及审计，复验前先考虑同一员工每分钟的提交上限。

```sh
LIFY_LOCAL_FEEDBACK="$RUN" LIFY_JOINT_NODE="$LIFY_JOINT_NODE" pnpm run test:e2e apps/desktop/tests/lify-local-feedback.e2e.ts --retry=0 --testTimeout=210000
```

| 场景 | 通过条件 |
| --- | --- |
| I1、I2 | 已核对回环代理、专库和独立客户端。四种提交组合均有 UUID 回执，匹配响应编号、员工和设备会话。只保存勾选的诊断和保留的截图，提交后表单清空。 |
| I3、I4 | 非法图片拦截，分别核对 API 与代理上传上限。拒绝及故障不写库。模拟丢失成功回执恰好写入一次，保留草稿并提示核实。 |
| I5、I6 | 可按反馈编号、关联编号和状态筛选。附件按需读取，响应禁止缓存。匿名、普通员工与已撤权管理员的请求被拒绝，不产生成功读取审计。 |
| I7、I8 | 新增备注和状态变更，旧版本返回 409。处理、解决、重新处理和关闭均有历史与审计。恢复管理员任命，过期样例按配置隐藏，诊断不新增业务调用。 |

验收覆盖本机 Nginx 及真实反馈事务。403、503 和回执丢失的客户端异常均通过测试控制，回执丢失发生在真实提交响应之后。本轮仅核对到期内容的读取结果。反馈、附件、处理记录及审计保留供后续清理与调度验收。按[脱敏记录模板](#脱敏记录模板)记录增量与结果。

### 开发内网现场复核

现场使用专用测试身份、隔离数据库、Portal 主机上的回环模拟供应商及受控模拟搜索。禁止将本机联合夹具、故障注入接口或清库逻辑暴露到内网。跨主机时桌面访问的搜索地址须从终端可达，不能沿用 Portal 主机的回环地址。

| 负责人 | 操作与通过条件 |
| --- | --- |
| IT | 确认受管终端无公网出口，核对各层代理的协议、主机、端口、同源转发和回环例外。记录传输保护状态。普通 HTTP 只允许虚构数据。 |
| Desktop | 用系统默认浏览器复验首次登录、已有会话、取消、改密、满额替换、重启恢复和撤权。按[本地联合验收](#本地联合验收)核对账号切换和设备归属。 |
| Portal 与 Desktop | 仅向固定回复服务发起流式对话。首段应在结束前可见，取消和撤权后连接释放。健康检查失败和恢复时不新增搜索词、调用票据或用量记录。 |
| Portal 与 IT | 按 Portal 手册核对每层代理的上传边界和日志。复验[反馈联合验收](#反馈联合验收)的附件权限、禁止缓存、审计及结果未知处理。查看清理任务实际运行记录、失败通知与复跑结果。 |
| 双方 | 注销专用会话，移除临时授权，核对测试数据及证据的清理责任。开发内网通过后另行安排测试内网复验。 |

发现跨环境、越权、敏感信息入日志、未知外联或真实供应商路由时立即停止，撤销受影响测试会话并交负责人排查。上传结果未知时先由管理员核实，禁止自动重发。传输保护未通过时禁止真实员工登录。

### 脱敏记录模板

每个场景一行，存入 Git 忽略的 `apps/desktop/.desktop-build/local-acceptance/`。只记录检查结果，禁止附带地址、密钥、配置摘要原值、原始日志、截图或正文。

| 日期与负责人 | 环境及代理层 | 两端提交与版本、系统架构 | 配置审核编号 | 场景与期望 | 实际观察 | 通过、失败、未配置或待人工核验 | 清理结果与复验人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 待填 | 开发内网 | 待填 | 待填 | 反馈上传超限，拒绝且无新增记录 | 待填 | 待人工核验 | 待填 |
