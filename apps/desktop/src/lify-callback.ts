/** Self-contained browser response for a matched loopback callback. */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { DesktopLocale } from './locale.ts'

const closeDelaySeconds = 10
const messages = {
  'zh-CN': {
    title: '返回 Lify 查看登录结果', hint: '现在可以关闭此标签页',
    closing: '{seconds} 秒后将尝试关闭此标签页', manual: '请手动关闭此标签页',
  },
  en: {
    title: 'Check your sign‑in status in Lify', hint: 'You can close this tab now.',
    closing: 'Lify will try to close this tab in {seconds}s.', manual: 'Please close this tab manually.',
  },
}

/**
 * Build the page before opening the one-use listener. Only bundled artwork and copy enter the HTML.
 * @param locale - Language of the enterprise welcome window.
 * @returns Immediate status page and a hash-approved script sent only after verification.
 */
export function lifyCallbackPage(locale: DesktopLocale['id']) {
  const language = locale === 'zh-CN' ? 'zh-CN' : 'en'
  const { title, hint, closing, manual } = messages[language]
  const script = `const hint = document.querySelector('p');
const deadline = performance.now() + ${closeDelaySeconds * 1000};
let timer;
function tick() {
  clearTimeout(timer);
  const remaining = deadline - performance.now();
  if (remaining <= 0) {
    document.removeEventListener('visibilitychange', tick);
    hint.textContent = ${JSON.stringify(manual)};
    window.close();
    return;
  }
  const seconds = Math.ceil(remaining / 1000);
  hint.textContent = ${JSON.stringify(closing)}.replace('{seconds}', String(seconds));
  timer = setTimeout(tick, Math.ceil(remaining - (seconds - 1) * 1000));
}
document.addEventListener('visibilitychange', tick);
tick();`
  const hash = createHash('sha256').update(script).digest('base64')
  const policy = `default-src 'none'; script-src 'sha256-${hash}'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; frame-ancestors 'none'; form-action 'none'`
  const brand = readFileSync(join(import.meta.dirname, '../renderer/assets/welcome-brand.svg'), 'base64')
  const page = `<!doctype html>
<html lang="${language}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${title}</title>
  <style>
    :root {
      color-scheme: light dark;
      --paper: #f9fbfd;
      --ink: #0f1115;
      --muted: #61666b;
      --screen: #fff;
      --edge: #b8ccd9;
      --blue: #d9eaff;
      --mint: #cef6ee;
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --paper: #10151c;
        --ink: #f9fafb;
        --muted: #adb2b8;
        --screen: #17232e;
        --edge: #547083;
        --blue: #172e50;
        --mint: #0e363a;
      }
    }
    body {
      margin: 0;
      min-height: 100vh;
      min-height: 100svh;
      display: grid;
      place-items: center;
      background:
        radial-gradient(ellipse 54% 70% at 0 100%, var(--blue), transparent),
        radial-gradient(ellipse 54% 70% at 100% 0, var(--mint), transparent),
        var(--paper);
      color: var(--ink);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      text-align: center;
    }
    main { padding: min(32px, 6vh) 20px; }
    svg { display: block; width: min(320px, 80vw, 90vh); margin: auto; }
    h1 { margin: min(24px, 4vh) 0 8px; font-size: clamp(22px, 7vw, 26px); line-height: 1.4; font-weight: 500; text-wrap: balance; }
    p { margin: 0; font-size: 16px; line-height: 1.6; color: var(--muted); font-variant-numeric: tabular-nums; }
  </style>
</head>
<body>
  <main>
    <svg viewBox="0 0 320 156" aria-hidden="true">
      <defs>
        <linearGradient id="light" x2="1" y2=".25">
          <stop stop-color="var(--blue)"/><stop offset="1" stop-color="var(--mint)"/>
        </linearGradient>
      </defs>
      <ellipse cx="160" cy="80" rx="132" ry="61" fill="url(#light)" transform="rotate(-9 160 80)"/>
      <g fill="#00bfc1">
        <path d="M268 8Q269 19 279 20Q269 21 268 32Q267 21 257 20Q267 19 268 8"/>
        <circle cx="297" cy="86" r="3"/>
      </g>
      <g fill="#498de1">
        <path d="M44 86Q45 94 52 95Q45 96 44 104Q43 96 36 95Q43 94 44 86"/>
        <circle cx="60" cy="38" r="2.5"/>
      </g>
      <ellipse cx="160" cy="137" rx="94" ry="6" fill="#154fcb" opacity=".08"/>
      <g stroke="var(--edge)" stroke-width="1.5">
        <rect x="80" y="24" width="160" height="106" rx="10" fill="var(--screen)"/>
        <path d="M65 126H255Q255 136 242 136H78Q65 136 65 126Z" fill="var(--screen)"/>
      </g>
      <path d="M143 126H177Q177 130 173 130H147Q143 130 143 126" fill="var(--edge)"/>
      <image x="118" y="60" width="84" height="30" href="data:image/svg+xml;base64,${brand}"/>
    </svg>
    <h1>${title}</h1>
    <p>${hint}</p>
  </main>`
  return { policy, page, approved: `<script>${script}</script></body></html>`, dismissed: '</body></html>' }
}
