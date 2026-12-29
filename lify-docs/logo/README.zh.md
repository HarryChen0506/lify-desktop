# Lify 品牌资源

[English](README.md) | 中文

[Logo 原稿](./)包含浅色、深色和小尺寸设计。[应用图标 SVG](../../apps/desktop/resources/icon.svg)保存可编辑的连笔标记和蓝绿渐变。macOS 与 Web 安装图标使用浅底版，Windows、Linux 的应用图标和系统托盘使用深底版。欢迎页、主工作区侧栏、Windows 安装器和浏览器标签页各有浅色和深色版本。侧栏图标使用透明底、主题色笔画和青色圆点。展开时在侧栏显示，收起时在侧栏开关中显示。新会话欢迎区单独显示 Lify 标语。

修改 SVG 后，从仓库根目录重新生成桌面和 Web 资源。macOS 上执行第一条命令同时生成开发版 Finder 和 Dock 使用的 ICNS。

```sh
pnpm --filter @deepseek-ai/dsh-desktop run render:brand
pnpm --filter @deepseek-ai/dsh-web-frontend run render:app-icons
```
