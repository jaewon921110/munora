// 안드로이드 뒤로 가기. 열린 창이 있으면 Esc처럼 닫고(cancel 처리기를 존중), 없으면 이전 화면, 그것도 없으면 앱을 내린다.
import { App } from '@capacitor/app'
import { isApp } from './platform'

export function onBack(canGoBack: boolean, doc: Pick<Document, 'querySelectorAll'>, back: () => void, minimize: () => void): void {
  const open = doc.querySelectorAll<HTMLDialogElement>('dialog[open]')
  const dialog = open[open.length - 1]
  if (dialog !== undefined) {
    if (dialog.dispatchEvent(new Event('cancel', { cancelable: true }))) dialog.close()
  } else if (canGoBack) back()
  else minimize()
}

export function installBackButton(): void {
  if (!isApp) return
  void App.addListener('backButton', ({ canGoBack }) =>
    onBack(canGoBack, document, () => window.history.back(), () => void App.minimizeApp()),
  )
}
