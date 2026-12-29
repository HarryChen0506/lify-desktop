# Lify 本地开发

## 数据目录

源码启动默认使用 dev。要在独立目录联调，在启动命令前指定 `LIFY_ENV=test`。选择仅影响本机启动和数据目录，尚未接入企业服务。启动器在构建前拒绝 prod、空值及其他未知值。安装包规划见[环境命名规则](../design/environments.md#环境命名规则)。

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

## 企业版环境规划

现有本地启动步骤继续用于开发基线。企业版拟在打包时选择开发、测试或生产内网，详见[三套内网环境与分发方案](../design/environments.md)。
