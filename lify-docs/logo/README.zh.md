# Lify 品牌资源

[English](README.md) | 中文

[Logo 原稿](./)包含浅色、深色和小尺寸设计。[应用图标 SVG](../../apps/desktop/resources/icon.svg)保存可编辑的连笔标记和蓝绿渐变。macOS 应用图标使用白底、黑色笔画和青色圆点。Web 安装图标使用浅底版，Windows、Linux 的应用图标和系统托盘使用深底版。欢迎页、主工作区侧栏、Windows 安装器和浏览器标签页各有浅色和深色版本。企业登录页和侧栏共用透明底标志，笔画随主题切换，保留青色圆点。企业登录页将标志、提示和操作按钮整体居中。侧栏收起时，标志移至侧栏开关内。新会话欢迎区单独显示 Lify 标语。

修改 SVG 后，从仓库根目录重新生成桌面和 Web 资源。macOS 上第一条命令同时生成应用包使用的 ICNS 和开发版、测试版和正式版启动时直接加载到 Dock 的 PNG。

```sh
pnpm --filter @deepseek-ai/dsh-desktop run render:brand
pnpm --filter @deepseek-ai/dsh-web-frontend run render:app-icons
```
