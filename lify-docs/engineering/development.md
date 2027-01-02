# Lify 本地开发

## 数据目录

源码启动默认使用 dev。要在独立目录联调，在启动命令前指定 `LIFY_ENV=test`。已登记 Portal 时，主进程和 Host 使用所选环境的入口。企业登录的启用条件见[企业登录开发准备](#企业登录开发准备)。启动器在构建前拒绝 prod、空值及其他未知值。安装包名称见[环境命名规则](../design/environments.md#环境命名规则)。

| 本地环境 | 数据根目录 | macOS 启动包 | 主进程、渲染进程、Host 默认调试端口 |
| --- | --- | --- | --- |
| dev | `~/.lify-dev/` | Lify Dev.app | 9229、9222、9230 |
| test | `~/.lify-test/` | Lify Test.app | 9329、9322、9330 |

已有 `~/.lify-desktop-dev/` 时，dev 继续使用旧目录并输出提示。新旧目录并存时停止启动，请退出所有开发实例，备份并核对两份数据后只保留选定的目录在原位。启动器不会合并、移动或删除数据。变更目录后从命令行重新生成 macOS 启动包，避免旧启动包继续使用原路径。

每个根目录下分别使用以下子目录。

| 目录 | 用途 |
| --- | --- |
| `harness-home/` | Harness Profile、模型和插件配置、凭据与会话。 |
| `agents-home/` | 开发版的用户级 Agent 指令和技能。 |
| `electron-user-data/` | Electron 浏览器数据和桌面设置。 |

开发版的模型和插件覆盖配置位于 `harness-home/profiles/desktop/cordis.patch.yml`，桌面设置位于 `electron-user-data/desktop/settings.json`。两条路径均相对于启动日志中显示的数据根目录。官方客户端的 Harness 数据目录默认是 `~/.dsh`。

## 企业登录开发准备

日常联调使用两个终端。先在 `agent-portal` 根目录运行 `pnpm run dev`，等待 MySQL、Redis、模拟供应商和 Portal 就绪。然后在 `lify-desktop` 根目录运行 `pnpm run dev`。看到 `Lify: enterprise dev` 后，桌面端使用本机 Portal 和原有开发数据。企业开发启动时使用离线依赖缓存，缺少运行时归档时请先补齐缓存。默认不自动打开开发者工具，可设置 `DSH_DESKTOP_OPEN_DEVTOOLS=1`。

每份工作区只需配置一次。将已审核的开发清单 `dev.json`、入口注册表 `portals.json` 和只含独立审核摘要的 `review.sha256` 放入 `apps/desktop/.lify/dev/`。文件格式见下文的[环境配置](#企业版环境配置与打包)。该目录由 Git 忽略，不能放入 Portal 的 `.env`、服务端私钥或账号凭据。启动器只接受 `localhost` 或 `127.0.0.1` 上的开发入口。目录存在但文件缺失或校验失败时，启动器在构建前报错。

没有本机配置目录和显式清单时，普通 dev 保留原工作区入口。显式指定 `LIFY_CONFIG`、源码 test 和模拟登录均独立于本机开发清单。若要覆盖注册表或摘要，请同时显式指定清单。已安装应用只接受随包清单。企业登录页没有 API Key、跳过或官方账号入口。环境身份不一致或生产 HTTP 缺少[显式授权](../design/environments.md#ip-直连与登录保护)时阻止发起登录。

从仓库根目录启动模拟服务和桌面窗口。模拟开关默认关闭，仅源码 dev 接受值 `1`，直接运行下列命令不会改变后续普通启动。

```sh
LIFY_MOCK_AUTH=1 pnpm run dev
```

1. 确认标题含「模拟登录」。点击「登录企业账号」，在系统浏览器选择林示例或陈示例，回到桌面确认「正在进入工作区」。工作区侧栏显示姓名和主部门，欢迎窗口自动隐藏。
2. 等待时可重新打开浏览器，原 5 分钟期限不变。点击桌面「取消」后再提交旧页面，不应恢复登录。也可从浏览器选择取消、拒绝或设备已满。
3. 从工作区账号菜单选择「退出登录」，确认客户端删除本机登录凭据并请求撤销当前设备会话。登录页只显示登录入口，不显示上一位员工的信息。点击「登录企业账号」后可在浏览器切换员工。浏览器自行管理登录及访问历史。无法确认远端撤销时，按界面提示检查企业门户。
4. 安全存储不可用时，选择「仅本次在线使用」或「取消」。临时登录不能离线使用或重启恢复。模拟数据在独立的 `~/.lify-mock/`，不读取开发工作区、部署清单或模型配置。
5. 在工作区侧栏打开账号菜单，选择「设置」。林示例显示两个部门，陈示例可见管理入口。模拟服务为每人预置两台其他设备。可用 Esc 取消退出确认，再分别验证退出一台、退出其他全部及刷新。侧栏「退出登录」保留本机历史。
6. 打开个人中心或管理后台，在浏览器先选另一位员工，检查不一致提示。切换至同一员工后查看模拟目标页，再刷新确认链接失效。个人资料编辑及真实浏览器登录尚未接入。
7. 打开「设置 → 企业账号 → 后台运行与通知」。默认开启关窗后继续运行及任务通知，偏好保存在环境目录的 `electron-user-data/lify-background.json`。开发模式隐藏开机启动。在线时关闭全部工作区，连续点击两次 Dock 图标，确认只恢复一个工作区，账号窗口保持隐藏。将工作区最小化后再次点击 Dock 图标，确认原窗口恢复。关闭后台运行后再关最后一个窗口，检查退出行为。
8. 在员工工作区创建定时任务，退出登录时先取消，检查原工作区仍能操作。再次退出并确认，检查原窗口关闭后才能登录下一员工。只使用模拟数据，未接入真实模型。定时任务、撤权与休眠规则见[任务与窗口](../design/enterprise-capabilities.md#任务与窗口)。
9. 林示例登录后发送测试消息，检查默认的 Lify Local 内网回复。在输入区打开模型菜单，点击「模型」，切换到 Lify Cloud，确认直接发送且无弹窗，新会话沿用 Lify Cloud。陈示例仅有内网模型。两个模型都只返回模拟数据。打开「设置 → 模型」，核对当前账号的模型、内外网来源、企业默认项及参数。按服务商收起、展开模型组，搜索模型名称或 ID 后清空，确认恢复先前的展开状态。页面没有新增、编辑和删除入口，未下发的可选参数显示「未提供」。
10. 使用 `LIFY_MOCK_AUTH=1 LIFY_MOCK_SEARCH=1 pnpm run dev` 启动，在标准模式新会话发送 `Lify search demo`，验证工具调用和回环搜索。未设置搜索开关时不提供搜索工具，保留网页抓取。搜索词可能由真实 SearXNG 转交外部引擎，请勿提交未获准数据。

11. 从账号菜单选择「意见反馈」，填写虚构内容，按需选择一张不含敏感信息的 PNG 截图。进入「关于 Lify Dev」，点击「检查连接」，核对搜索未配置与服务故障的提示。重新检测后可导出至新文件。检查 JSON 中没有正文、路径、地址及凭证。
12. 返回反馈，确认草稿仍在且「附带本次脱敏诊断」未勾选。按需勾选后提交并核对回执编号。模拟服务退出后提交记录丢弃，不使用真实业务数据。

仅源码 dev 可显式设置 `LIFY_PERSONAL_PROVIDERS=1` 启用上游个人模型配置。此时个人服务可能直连外网。模拟验收不要启用此选项。

一体启动时，关闭应用会同时关闭内存中的模拟 Portal，重启会生成新端口，原凭证失效。要验证重启恢复，先在第一个终端运行 `LIFY_MOCK_AUTH=1 pnpm run dev:desktop` 并保持服务运行。将临时 `issuer.json` 中的 `issuer` 值作为 `LIFY_MOCK_ORIGIN`，只填写回环源地址，不含路径。在第二个终端执行以下命令，把 `<port>` 替换为实际端口，`<key>` 替换为同一文件的 `verificationKey`。

```sh
LIFY_MOCK_AUTH=1 LIFY_MOCK_ORIGIN='http://127.0.0.1:<port>' LIFY_MOCK_PUBLIC_KEY='<key>' pnpm run dev
```

在安全存储可用的机器上登录，关闭窗口后用同一命令重启。确认直接进入原员工的在线工作区，登录窗口保持隐藏。退出登录后再重启，应回到登录页。结束后在第一个终端按 Ctrl+C。模拟启动会准备桌面 Host 和配套运行时，已有 Host 与 Web 产物时复用。修改桌面壳后重启，修改 Host 或 Web 后先更新相关产物。

主进程使用 `electron-user-data/lify-session.bin` 保存当前账号的加密恢复记录。只在主进程解密，校验环境、签发方、模拟标记及刷新后的员工身份。刷新请求发送前先移除旧记录，结果不确定时须重新授权。同目录的 `lify-device` 保存随机设备标识。签名配置、离线凭证和最近观察时间随刷新凭证加密保存。模拟服务不可达时重启，检查离线截止时间、重新连接和退出。账号隔离规则见[本地数据与切换账号](../design/enterprise-account.md#本地数据与切换账号)。

用同一个模拟 Portal 验证工作区。林示例登录后在工作区点击「新会话」，确认在当前窗口开始对话。切换到陈示例时原窗口应全部关闭，切回林示例时应恢复原分区。退出默认保留数据。仅在一次性测试账号上打开「设置 → 企业账号 → 清除本机数据」，先取消，再确认「清除并退出」，检查另一账号、旧数据和默认项目文件均保留。

断网且离线授权有效时，在原工作区搜索和复制历史消息。在当前会话输入文字，尝试发送后确认提示和草稿仍在。点击「新会话」输入另一条草稿，切换会话时检查二者独立。关闭窗口后从 Dock 返回，再离线重启，确认当前账号的历史和草稿可用。重连后复核权限，检查未自动发送。锁定后关闭工作区。离线 Host 仅加载内置配置，使用当前员工的会话和工作区目录，不启动定时任务、MCP 和用户插件。

回归测试自行创建回环服务。macOS 端到端测试使用临时应用目录和独立 Chromium 窗口，中文用例要求系统安全存储可用，英文用例模拟存储不可用。先用上述模拟启动准备开发运行时，关闭窗口再执行。

```sh
pnpm exec vitest run apps/desktop/tests/lify-account.spec.ts apps/desktop/tests/lify-mock.spec.ts apps/desktop/tests/lify-workspace.spec.ts
pnpm --dir apps/desktop run build
pnpm run test:e2e apps/desktop/tests/lify-login.e2e.ts
```

## 构建与启动

从仓库根目录执行。按[上游开发指南](../../docs/development.zh.md)准备 Node.js 和 pnpm，首次检出先运行 `pnpm install --frozen-lockfile`。

| 目的 | 命令 | 构建行为 |
| --- | --- | --- |
| 日常修改 UI | `pnpm run dev` | 重建桌面壳，启动 Electron 并持续监听界面源码 |
| 使用已有产物 | `pnpm run start` | 等同于 `pnpm run start:desktop`，跳过编译和监听 |
| 更新 Host、原生组件或同步上游后 | `pnpm run dev:desktop` | 完整构建后启动，不持续监听 |

默认使用开发数据。在 macOS 或 Linux 下可运行 `LIFY_ENV=test pnpm run dev` 使用测试目录。启动日志中的 `DSH_HOME`、`DSH_AGENTS_HOME` 和 `userData` 可用于核对实际路径。

### 修改界面

先退出相同环境的旧窗口和托盘进程，再运行 `pnpm run dev`。首次缺少 Host 或 Web 产物时会先构建，已有产物时复用 Host 和原生组件。等待终端显示 `dev-web: watching` 并打开桌面窗口，保持终端运行。

- 修改工作区客户端插件的组件、样式和文案后，保存文件触发增量构建。插件重新加载时局部状态可能重置。
- 修改欢迎页组件、`renderer/welcome.css` 或 `renderer/welcome.html` 后，构建成功会刷新已打开的欢迎页。Web 外壳重新生成时会刷新工作区页面。先保存未提交的输入。
- Electron 主进程、预加载脚本和 Host 不会热替换。主进程或预加载改动后重新运行 `pnpm run dev`。Host 和原生代码改动后先退出监听，再运行 `pnpm run dev:desktop`。

按 Ctrl+C 停止监听。不同环境共用构建目录，禁止同时运行多个监听命令或在监听期间执行完整构建。若界面没有变化，先查看终端中的编译错误，修复后再次保存。首次完整构建需要平台原生工具链，遇到 macOS Computer Use 助手的 Swift 编译错误时请检查工具链；快速启动无法补齐缺失的产物。

## Pull request 检查

同步上游版本时，按[上游同步指南](upstream-sync.md)更新 `master`、创建同步分支并向 `dev` 提交 PR。

Lify 仓库中的 [Linux CI](../../.github/workflows/ci.yml) 和 [Windows CI](../../.github/workflows/ci-windows.yml) 使用 GitHub 托管的 `ubuntu-24.04` 和 `windows-2025` 运行构建、覆盖率和原生测试。目标为 `dev` 或 `main` 的 pull request 会运行 [Lify 预览构建](../../.github/workflows/build-preview-lify.yml)。构建完成后，可以从 Actions 运行详情下载预览产物。依赖上游私有 action 或项目凭据的插件兼容性、Issue policy、Issue lifecycle 和 Review workbench 在 Lify 仓库会跳过。

应用图标和托盘资源的生成步骤见[品牌资源](../logo/README.zh.md)。

## 向 dev 提交 PR

Lify 欢迎页的品牌标语使用偶数像素行高，避免垂直居中的输入框把权限菜单图标推到设备像素之间。欢迎页检查覆盖宽屏浅色和窄屏深色布局，权限菜单检查覆盖两种主题下的两倍像素密度。

| 检查 | 合并前要求 |
| --- | --- |
| `Lify Linux required` | 静态检查、lint、构建、另一主版本 TypeScript 和 Node 兼容性任务均须成功，跳过或取消也不通过。 |
| `Build Lify PR preview / preview` | 桌面启动、品牌、沙箱策略、会话存储、欢迎页、权限菜单、设备登录和预览构建须通过。 |
| `windows checks passed`、`python checks passed`、Linux 发布器隔离安装和发布演练 | 必须通过。Windows 汇总要求发布器、构建、原生测试、两个覆盖率分片及合并报告全部通过。沙箱 ACL 测试仍在必过分片内。 |
| `Windows LiveShare (advisory)` | 独立运行 LiveShare 单元测试和逐文件覆盖率检查，失败会保留日志，不阻塞合并。 |
| 上游 Linux 全量汇总 `all checks passed` | 观察性能阈值、全量覆盖率、快照和实验功能。保留失败日志，逐项检查新增失败。涉及 Lify 回归、安全、数据完整性或发布的问题须处理后再合并。 |

Windows 覆盖率分片各自创建临时目录，使用 `icacls /inheritance:e` 重新启用该目录的权限继承，再将测试进程的 `TEMP` 和 `TMP` 指向该目录。分片结束时恢复原值并清理目录，系统临时目录的权限保持不变。

以上分级仅用于本仓库的 dev PR。GitHub 是否强制执行取决于 dev 的分支保护设置。发布前还须验证目标平台，排队取消不能视为通过。

## 企业版环境配置与打包

[GitHub 安装包工作流](../../.github/workflows/lify-desktop-build.yml)分别构建 Windows x64 EXE、Apple Silicon 和 Intel Mac DMG。测试包无发布证书，未经公证。下载对应压缩包后按 `SHA256SUMS` 核对安装包。产物保留 7 天。公开仓库的日志和安装包可能公开测试地址和清单，只能提供允许公开的客户端信息。

- 推送 `ci/lify-desktop-build` 触发 `smoke`，使用虚构入口和公钥。产物标有 `unsigned-no-login`，仅供隔离安装验证。
- 测试 Portal 部署后，在 GitHub Actions 仓库变量中分别设置 `LIFY_TEST_PORTAL`（登记的测试入口，含末尾斜线）、`LIFY_TEST_MANIFEST`（下文的完整测试 JSON，含独立验签公钥）和 `LIFY_TEST_SHA256`（独立审核摘要）。从已验证的提交执行 `git push origin HEAD:refs/heads/ci/lify-test` 触发 `enterprise-test`。产物标有 `unsigned-enterprise-test`。配置缺失、审核失败或复用模拟入口或公钥时停止打包。不要上传服务端环境文件、私钥、密码或模型密钥。
- 工作流进入默认分支后，可从 Actions 手动选择分支和 `profile`，默认 `smoke`。普通功能分支推送不触发打包。

日常执行 `pnpm run dev`。未登记地址时也能开发界面。将三套 Portal 入口登记在本机 `apps/desktop/.lify/portals.json`，或用 `LIFY_PORTALS` 指定绝对路径。文件是包含 `dev`、`test`、`prod` 三个字符串字段的 JSON 对象，每个值包含协议、地址、显式端口和入口路径。使用三个不同的主机，开发环境可用 `localhost` 或 `127.0.0.1`。该目录由 Git 忽略，新机器须另行配置。源码启动将所选入口和同源 API 根地址分别通过 `LIFY_PORTAL` 和 `LIFY_API` 传给 Host。未配置下载路径时，“关于”不显示下载入口。修改后重启主进程。

企业打包必须同时提供注册表、`LIFY_ENV`、`LIFY_CONFIG` 指向的单环境 JSON 文件绝对路径和对应的审核摘要。源码联调也可以加载完整清单。清单只允许以下字段，除授权布尔值外均为字符串。

| 字段 | 取值 |
| --- | --- |
| `environment`、`appId` | `dev` 对应 `com.lify.desktop.dev`，`test` 对应 `com.lify.desktop.test`，`prod` 对应 `com.lify.desktop` |
| `revision`、`clientId`、`audience` | 配置版本、Portal 登记的桌面公开客户端和目标服务标识 |
| `portal`、`issuer`、`api` | 已登记的 Portal 入口、与其同源的签发方地址和同源 `/api` 根地址。API 不带末尾斜线，禁止凭证、查询串和片段 |
| `verificationKey` | 该环境独立的 Ed25519 公钥，使用 SPKI DER 的标准 Base64。生产和部署预检必填 |
| `allowPrivateHttp` | 仅生产 HTTP 必填，值为布尔值 `true`。其他清单省略 |
| `downloadPath` | 当前三套清单均省略该字段。分发方案待定。测试和生产保留可选的同源目录路径，必须以斜线开头和结尾，不接受空值或外部链接 |

审核人员核对清单后，在可信机器执行以下命令，得到按文件键序压缩 JSON 的 SHA-256。将结果单独保存到对应发布任务的 `LIFY_DEV_SHA256`、`LIFY_TEST_SHA256` 或 `LIFY_PROD_SHA256`。构建任务不得从待打包文件自行生成审核值。

```sh
node --input-type=module -e 'import {readFileSync} from "node:fs"; import {createHash} from "node:crypto"; console.log(createHash("sha256").update(JSON.stringify(JSON.parse(readFileSync(process.env.LIFY_CONFIG,"utf8")))).digest("hex"))'
```

在独立进程设置 `LIFY_PORTALS` 注册表绝对路径，按下表准备三个清单绝对路径及各自审核摘要。以注册表对应的入口根地址为 `portal` 和 `issuer`，以同源的 `/api` 为 `api`。只交付公钥，禁止向 Desktop 注入 API 服务端配置。

| 清单路径变量 | NODE_ENV | clientId | audience |
| --- | --- | --- | --- |
| LIFY_DEV_CONFIG | development | lify-desktop-dev | lify-api-dev |
| LIFY_TEST_CONFIG | test | lify-desktop-test | lify-api-test |
| LIFY_PROD_CONFIG | production | lify-desktop | lify-api |

运行 `node --import tsx/esm apps/desktop/scripts/lify-preflight.ts --all-deployments` 核对三套身份、独立入口、公钥和摘要。单套检查用 `--deployment`，指定 `LIFY_ENV`、`LIFY_CONFIG`、注册表和对应摘要。成功输出 `ok:desktop-deployment`。Portal 在各自独立进程用相同清单与摘要运行 `node apps/api/src/modules/lify-desktop/preflight.js --deployment` 核对实际配置及密钥对。两端均只读本机文件，预检不会授予生产打包权限。

测试配置完成后，在 Apple Silicon 上执行 `pnpm --dir apps/desktop run check:package mac-arm64 --unsigned` 预检，执行 `pnpm --dir apps/desktop run package:mac:arm64:unsigned` 生成内部测试包。Windows x64 对应 `win-x64` 和 `package:win:x64:unsigned`。完整打包前先停止源码监听，或在独立的工作区副本打包。打包脚本用锁定版本 Electron 自带的校验表验证缓存，缓存未命中时仍需下载对应架构的压缩包。

签名构建沿用[平台签名配置](../../apps/desktop/packaging/README.md)，将 `DSH_DESKTOP_APP_ID` 设为所选环境的 ID，移除上游更新源与强制升级策略。生产仅允许受保护任务在干净提交上设置 `CI=true` 和 `LIFY_PROTECTED_RELEASE=1`，使用签名包且 macOS 不可跳过公证。任务权限、签名凭证和审核摘要由发布系统保护，环境变量本身不能证明授权。

产物位于 `apps/desktop/.desktop-build/targets/<目标>/lify/<环境>/` 下。打包冒烟检查读取 `app.asar` 中的应用身份和清单，拒绝混入上游更新策略或资源目录中的更新源文件。核对打包日志中的提交、配置版本、摘要和签名状态。一期按[手动分发方案](../design/environments.md#首版手动更新)交付。测试版和正式版分别检查关于页、数据目录、升级保留和卸载互不影响。撤回时只使用同环境且数据兼容的旧签名版本。

### macOS 测试版手动升级验收

使用独立的 macOS 测试用户或临时用户目录。两个版本共用测试环境清单和应用 ID `com.lify.desktop.test`。保留旧 DMG，在打包命令末尾追加 `--build-version 0.4.0-rc.1.20261230.1` 可为 `0.4.0-rc.1` 构建更高版本。产品版本变化时按[版本规则](../../apps/desktop/packaging/README.md#release-versions)调整。

1. 安装旧版并同时运行 Lify Dev 和 Lify Test。确认两个 Host 进程的 API 和数据根目录分别对应 dev 和 test，在两个窗口写入同名但不同值的本地存储项。
2. 保持开发版运行，退出测试版。记录 `~/.lify-test` 中的文件路径和内容摘要，包括桌面设置和 Host 配置。从新版 DMG 整体替换原路径的应用包，核对版本和应用 ID。启动前比对数据，启动后检查两个窗口仍能读回各自的值。
3. 退出测试版，再次记录文件摘要。仅将 `Lify Test.app` 移出安装目录，确认测试数据未变、开发版仍可用。重装同一新版，验证设置和本地存储仍可读取。此流程不覆盖第三方清理工具主动删除用户数据的情况。

### macOS 旧开发目录迁移与测试版回退

**开发目录迁移**　退出所有开发实例，将 `~/.lify-desktop-dev` 完整备份到两个开发目录之外，核对文件清单和内容。确认 `~/.lify-dev` 不存在后，将旧目录整体改名为 `~/.lify-dev`。运行 `pnpm run dev`，核对启动日志中的路径、桌面设置和一段已有会话。若验证失败，退出应用并保留迁移后的目录副本，再从备份恢复旧路径。不要让新旧路径同时存在。

**冲突验收**　在临时用户目录中分别构造新旧目录并存、目标目录仅含无关文件、目标路径为符号链接三种情况。确认开发启动器在构建前退出，两个目录或链接目标的内容未变。处理冲突时先备份，再将不使用的目录移出原路径，禁止合并覆盖。

**测试版回退**　先确认旧版能读取新版的数据格式。在新版完成一段测试对话，退出后备份 `~/.lify-test`。核对旧 DMG 的摘要、签名和测试版应用 ID，保留新版应用包并在原安装路径换回旧版。启动前比对数据目录，启动后核对版本、测试 API、桌面设置及历史对话的提问和回复。相同源码的两个构建只能验证应用替换和数据保留，不能据此判断旧版能否读取升级后的数据库。

### macOS 测试版与候选正式版并装验收

本机功能验收可使用单独授权的一次性构建副本生成的未签名候选 DMG。候选包使用正式应用身份和数据目录，须在临时用户目录中运行，禁止分发或作为更新源。验收后清理构建副本。

正式发布验收使用同一提交的测试 DMG 和受保护发布任务生成的候选正式 DMG。核对发布记录中的摘要、应用签名和候选包公证结果。使用独立测试用户，不复制员工数据。独立 Electron 测试程序只能预检目录和单实例锁，不能替代候选正式包。

1. 在同一应用程序目录安装 `Lify Test.app` 和 `Lify.app`，核对应用 ID 分别为 `com.lify.desktop.test` 和 `com.lify.desktop`。从 Finder 先启动测试版，再启动正式版。重复打开各应用，确认只激活对应实例。
2. 核对两个窗口和关于页，检查两个 Host 的 API 和数据路径。测试版只用 `~/.lify-test`，正式版只用 `~/.lify`。写入同名不同值的本地存储项，分别创建可识别的模拟会话。
3. 单独退出一版，确认另一版仍能工作。两版均退出后反序启动，检查各自的原值和历史会话，确认另一版的会话不可见。记录两个版本、应用 ID、签名结果和数据隔离证据。
