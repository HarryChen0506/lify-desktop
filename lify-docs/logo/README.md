# Lify brand assets

English | [中文](README.zh.md)

The [logo artwork](./) includes light, dark and small variants. The [application icon SVG](../../apps/desktop/resources/icon.svg) contains the editable mark and blue-green gradient. macOS and Web installation icons use the light background. Windows, Linux and the system tray use the dark background. The welcome page, workspace sidebar, Windows installer and browser tab have light and dark variants. The sidebar uses a transparent background, theme-colored strokes and a cyan dot. The icon moves to the sidebar toggle when collapsed. The new conversation screen displays the Lify tagline separately.

After editing the SVG, regenerate the desktop and Web assets from the repository root. On macOS, the first command also generates the ICNS that Finder and the Dock use for development builds.

```sh
pnpm --filter @deepseek-ai/dsh-desktop run render:brand
pnpm --filter @deepseek-ai/dsh-web-frontend run render:app-icons
```
