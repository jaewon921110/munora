// 웹과 안드로이드 앱(Capacitor)에서 달라지는 것만 모은다.
import { Capacitor, registerPlugin } from '@capacitor/core'
import { Directory, Encoding, Filesystem } from '@capacitor/filesystem'
import { Share } from '@capacitor/share'

export const isApp = Capacitor.isNativePlatform()

// 안드로이드 WebView에는 window.print()가 없다. android/…/PrintPlugin.java가 받는다
const Print = registerPlugin<{ print(options: { html: string; name: string }): Promise<void> }>('Print')

// 다른 사람에게 보낼 링크의 주소. 앱 화면의 주소는 https://localhost라 앱 빌드는 웹 주소를 따로 받는다
export function webOrigin(): string {
  const configured: string | undefined = import.meta.env.VITE_PUBLIC_WEB_URL
  return (configured || location.origin).replace(/\/$/, '')
}

export const canShare = isApp || (typeof navigator !== 'undefined' && typeof navigator.share === 'function')

export async function shareLink(title: string, url: string): Promise<void> {
  if (isApp) await Share.share({ title, url })
  else await navigator.share({ title, url })
}

export function printHtml(html: string, name: string): Promise<void> {
  return Print.print({ html, name })
}

// 앱에는 내려받기가 없다. 캐시에 파일을 만든 뒤 공유 창으로 넘긴다
export async function saveTextFile(name: string, text: string, type: string): Promise<void> {
  if (isApp) {
    const { uri } = await Filesystem.writeFile({ path: name, data: text, directory: Directory.Cache, encoding: Encoding.UTF8 })
    // 공유 창을 그냥 닫으면 거절되는데, 오류가 아니다
    await Share.share({ files: [uri] }).catch((e: unknown) => {
      if (!(e instanceof Error && /cancel/i.test(e.message))) throw e
    })
    return
  }
  const link = document.createElement('a')
  link.href = URL.createObjectURL(new Blob([text], { type }))
  link.download = name
  link.click()
  // 누른 직후에 지우면 Safari에서 내려받기가 빈손이 될 수 있다
  setTimeout(() => URL.revokeObjectURL(link.href), 1000)
}
