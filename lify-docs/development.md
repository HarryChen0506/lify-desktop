# Lify Desktop 本地开发

## 数据目录

开发版统一使用 `~/.lify-desktop-dev/`。以下目录适用于项目的桌面启动命令，以及这些命令生成的 macOS 开发版应用。

| 目录 | 用途 |
| --- | --- |
| `~/.lify-desktop-dev/harness-home/` | Harness Profile、模型和插件配置、凭据与会话。 |
| `~/.lify-desktop-dev/agents-home/` | 开发版的用户级 Agent 指令和技能。 |
| `~/.lify-desktop-dev/electron-user-data/` | Electron 浏览器数据和桌面设置。 |

开发版的模型和插件覆盖配置位于 `harness-home/profiles/desktop/cordis.patch.yml`，桌面设置位于 `electron-user-data/desktop/settings.json`。这两条路径都以 `~/.lify-desktop-dev/` 为根。官方客户端的 Harness 数据目录默认是 `~/.dsh`。

## 构建与启动

从仓库根目录执行。Node.js 和 pnpm 版本要求见[上游开发指南](../docs/development.zh.md)。

```sh
pnpm install --frozen-lockfile
pnpm run build:artifacts
pnpm run start:desktop
```

已有构建产物时，可以直接用 `pnpm run start:desktop` 重新打开窗口。修改代码后，用 `pnpm run dev:desktop` 重建并启动。启动日志中的 `DSH_HOME`、`DSH_AGENTS_HOME` 和 `userData` 用来核对实际路径。

## Pull request 检查

同步上游版本时，按[上游同步指南](upstream-sync.md)更新 `master`、创建同步分支并向 `dev` 提交 PR。

Lify 仓库中的 [Linux CI](../.github/workflows/ci.yml) 和 [Windows CI](../.github/workflows/ci-windows.yml) 使用 GitHub 托管的 `ubuntu-24.04` 和 `windows-2025` 运行构建、覆盖率和原生测试。目标为 `dev` 或 `main` 的 pull request 会运行 [Lify 预览构建](../.github/workflows/build-preview-lify.yml)。构建完成后，可以从 Actions 运行详情下载预览产物。依赖上游私有 action 或项目凭据的插件兼容性、Issue policy、Issue lifecycle 和 Review workbench 在 Lify 仓库会跳过。

## 品牌资源

[Logo 原稿](logo/)包含浅色、深色和小尺寸设计。[应用图标 SVG](../apps/desktop/resources/icon.svg)保存可编辑的连笔标记和蓝绿渐变。macOS 与 Web 安装图标使用浅底版，Windows、Linux 的应用图标和系统托盘使用深底版。欢迎页、主工作区侧栏、Windows 安装器和浏览器标签页各有浅色和深色版本。侧栏图标使用透明底、主题色笔画和青色圆点。展开时在侧栏显示，收起时在侧栏开关中显示。新会话欢迎区单独显示 Lify 标语。

修改 SVG 后，从仓库根目录重新生成桌面和 Web 资源。macOS 上执行第一条命令同时生成开发版 Finder 和 Dock 使用的 ICNS。

```sh
pnpm --filter @deepseek-ai/dsh-desktop run render:brand
pnpm --filter @deepseek-ai/dsh-web-frontend run render:app-icons
```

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
