# Lify brand assets

English | [中文](README.zh.md)

The [logo artwork](./) includes light, dark and small variants. The [application icon SVG](../../apps/desktop/resources/icon.svg) contains the editable mark and blue-green gradient. The macOS app icon uses black strokes and a teal dot on white. The Web installation icon uses a light background. Windows, Linux and the system tray use the dark background. The welcome page, workspace sidebar, Windows installer and browser tab have light and dark variants. The enterprise login page and sidebar share a transparent mark with theme-colored strokes and a cyan dot. The login page centers the mark, status and actions as a group. The icon moves to the sidebar toggle when collapsed. The new conversation screen displays the Lify tagline separately.

After editing the SVG, regenerate the desktop and Web assets from the repository root. On macOS, the first command generates the ICNS for the app bundle and the PNG that development, test and production builds load directly into the Dock at startup.

```sh
pnpm --filter @deepseek-ai/dsh-desktop run render:brand
pnpm --filter @deepseek-ai/dsh-web-frontend run render:app-icons
```
