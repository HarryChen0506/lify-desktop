/** Environment labels used by native menus, windows and the welcome preload. */
import type { DesktopLocale } from './locale.ts'

const downloadLabels = {
  en: 'Download new version', 'zh-CN': '下载新版', ja: '新しいバージョンをダウンロード', es: 'Descargar nueva versión',
  fr: 'Télécharger la nouvelle version', de: 'Neue Version herunterladen', ru: 'Скачать новую версию', pt: 'Baixar nova versão',
}

const testLabels = {
  en: 'Test environment', 'zh-CN': '测试环境', ja: 'テスト環境', es: 'Entorno de prueba',
  fr: 'Environnement de test', de: 'Testumgebung', ru: 'Тестовая среда', pt: 'Ambiente de teste',
}

/**
 * Apply the installed product name without modifying the shared locale dictionary.
 * @param locale - Active shell language.
 * @param product - Environment-specific application name.
 * @returns Shell copy for the active application.
 */
export function lifyLocale(locale: DesktopLocale, product: string | undefined): DesktopLocale {
  if (!product) return locale
  const messages = Object.fromEntries(Object.entries(locale.messages).map(([key, value]) =>
    [key, value.replaceAll('Lify Desktop', product)]))
  const welcomeTitle = product === 'Lify Test' ? `${product} · ${testLabels[locale.id]}` : product
  return { ...locale, messages: { ...locale.messages, ...messages, welcomeTitle, updateDownload: downloadLabels[locale.id] } }
}
