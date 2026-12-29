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
  download(name, new Blob([text], { type }))
}

function download(name: string, blob: Blob): void {
  const link = document.createElement('a')
  link.href = URL.createObjectURL(blob)
  link.download = name
  link.click()
  // 누른 직후에 지우면 Safari에서 내려받기가 빈손이 될 수 있다
  setTimeout(() => URL.revokeObjectURL(link.href), 1000)
}

// 공유 창을 그냥 닫으면 거절되는데, 오류가 아니다
const cancelled = (e: unknown) => e instanceof Error && (e.name === 'AbortError' || /cancel/i.test(e.message))

// 파일 저장. 앱에는 내려받기가 없어 캐시에 만든 뒤 공유 창(파일 앱·드라이브·카카오톡)으로 넘긴다
export async function saveBlob(name: string, blob: Blob): Promise<void> {
  if (!isApp) {
    download(name, blob)
    return
  }
  const data = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',')[1])
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(blob)
  })
  // encoding 없이 쓰면 base64를 그대로 파일로 만든다
  const { uri } = await Filesystem.writeFile({ path: name, data, directory: Directory.Cache })
  await Share.share({ files: [uri] }).catch((e: unknown) => {
    if (!cancelled(e)) throw e
  })
}

// 그림을 공유 창(카카오톡·문자)으로 넘긴다. 공유할 수 없는 브라우저에서는 내려받는다
export async function shareImage(name: string, blob: Blob): Promise<void> {
  if (isApp) {
    await saveBlob(name, blob)
    return
  }
  const file = new File([blob], name, { type: blob.type })
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] })
      return
    } catch (e) {
      if (cancelled(e)) return
      // 그림을 만드는 동안 누른 효력이 지나면 거절된다. 그때는 내려받는다
    }
  }
  download(name, blob)
}
