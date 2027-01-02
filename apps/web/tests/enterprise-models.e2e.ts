/** Enterprise windows receive only the employee catalog in Settings. */
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { expect, it, onTestFinished } from 'vitest'
import { captureStableAria, compareOrRefreshGolden, launchWebScaffold, webSnapshotMode } from './scaffold.ts'
import { openSettings, ZH_BROWSER_LOCALE } from './support.ts'

const mode = webSnapshotMode()
it.skipIf(mode === 'record')('shows managed model limits and capabilities with collapsible read-only provider groups', async () => {
  const scaffold = await launchWebScaffold({
    extraOverlayPath: fileURLToPath(new URL('./fixtures/enterprise-models/managed.overlay.yml', import.meta.url)),
    replayFixture: fileURLToPath(new URL('./fixtures/model-badge/session.v4.jsonl', import.meta.url)),
    replayProvidersOnly: true,
  })
  onTestFinished(() => scaffold.close())
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1150, height: 780 }, locale: ZH_BROWSER_LOCALE })
  await page.addInitScript(() => {
    const summary = { name: '林示例', department: '研发部', manager: false }
    const catalog = { defaultModel: 'local', models: [
      { id: 'local', name: 'Lify Local', providerName: 'Lify', source: 'internal', contextWindow: 128000, maxOutputTokens: 8192,
        supportsImages: true, supportsTools: true, reasoning: { levels: ['low', 'medium', 'high'], defaultEffort: 'medium' } },
      { id: 'cloud', name: 'Lify Cloud', providerName: 'Cloud AI', source: 'external', contextWindow: 64000, supportsImages: false },
      { id: 'local-fast', name: 'Lify Local Fast', providerName: 'Lify', source: 'internal', contextWindow: 64000,
        maxOutputTokens: 4096, supportsImages: false, supportsTools: true },
      { id: 'legacy', name: 'Legacy', source: 'internal', contextWindow: 32000 },
    ] }
    Reflect.set(window, 'lifyEmployee', async (action: string) => action === 'models' ? { catalog } : { summary })
  })
  await page.goto(scaffold.authenticatedUrl)
  await openSettings(page, 'zh')
  const dialog = page.getByRole('dialog', { name: '设置' })
  await dialog.getByRole('button', { name: '模型', exact: true }).click()
  await dialog.getByRole('article', { name: 'Lify Local', exact: true }).waitFor()
  const section = dialog.locator('section:has(h2)')
  expect(await section.getByRole('article').count()).toBe(2)
  expect(await section.locator('article :is(button, input, select, textarea, [contenteditable])').count()).toBe(0)
  await section.getByRole('button', { name: '全部展开' }).click()
  expect(await section.getByRole('article').count()).toBe(4)
  await compareOrRefreshGolden(fileURLToPath(new URL('./expected/enterprise-models/catalog.expected.md', import.meta.url)),
    await captureStableAria(page, '[data-shortcut-modal="settings"] section:has(h2)', scaffold.workspaceCwd), mode)
  await section.getByRole('button', { name: '全部收起' }).click()
  expect(await section.getByRole('article').count()).toBe(0)
  await section.getByRole('button', { name: 'Cloud AI 1' }).press('Enter')
  await section.getByRole('article', { name: 'Lify Cloud' }).waitFor()
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.setViewportSize({ width: 700, height: 600 })
  const search = section.getByRole('searchbox')
  await search.fill('missing-model')
  await section.getByRole('status').waitFor()
  expect(await section.getByRole('article').count()).toBe(0)
  await search.fill('LOCAL-FAST')
  expect(await section.getByRole('article').count()).toBe(1)
  await section.getByRole('article', { name: 'Lify Local Fast' }).waitFor()
  await search.fill('cloud ai')
  await section.getByRole('article', { name: 'Lify Cloud' }).waitFor()
  await search.fill('local-fast')
  await search.clear()
  expect(await section.getByRole('article').count()).toBe(1)
  await section.getByRole('article', { name: 'Lify Cloud' }).waitFor()
})
