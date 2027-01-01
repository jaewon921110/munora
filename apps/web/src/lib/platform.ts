// 웹과 안드로이드 앱(Capacitor)에서 달라지는 것만 모은다.
import { Capacitor, registerPlugin } from '@capacitor/core'
import { Directory, Encoding, Filesystem } from '@capacitor/filesystem'
import { Share } from '@capacitor/share'

export const isApp = Capacitor.isNativePlatform()

// 안드로이드 WebView에는 window.print()가 없다. android/…/PrintPlugin.java가 받는다
const Print = registerPlugin<{
  print(options: { html: string; name: string }): Promise<void>
  pdf(options: { html: string; name: string; path: string }): Promise<{ uri: string }>
}>('Print')

// 다른 사람에게 보낼 링크의 주소. 앱 화면의 주소는 https://localhost라 앱 빌드는 웹 주소를 따로 받는다
export function webOrigin(): string {
  const configured: string | undefined = import.meta.env.VITE_PUBLIC_WEB_URL
  // 오리진만 쓴다. 설정값의 끝 빗금·공백이 링크에 섞이지 않는다.
  return new URL(configured || location.origin).origin
}

export const canShare = isApp || (typeof navigator !== 'undefined' && typeof navigator.share === 'function')

export async function shareLink(title: string, url: string): Promise<void> {
  if (isApp) await Share.share({ title, url })
  else await navigator.share({ title, url })
}

export function printHtml(html: string, name: string): Promise<void> {
  return Print.print({ html, name })
}

// 공유한 파일에는 고객 자료가 들어 있다. 받는 앱이 언제 다 읽는지 알 수 없어, 한 시간이 지난 것만 지운다
// (공유 한 시간 뒤 앱이 살아 있으면 그때, 아니면 다음 앱 시작이나 다음 공유 때). 안드로이드의 '취소'는
// 반투명 창으로 받은 앱이 읽는 중에도 올 수 있어 바로 지우지 않는다. 공유마다 폴더가 달라 앞 파일을 덮지 않는다.
const SHARE_KEEP_MS = 60 * 60 * 1000

export async function cleanShared(): Promise<void> {
  if (!isApp) return
  // 예전 버전은 캐시 바로 아래에 썼다
  const root = await Filesystem.readdir({ path: '', directory: Directory.Cache }).catch(() => null)
  for (const f of root?.files ?? []) {
    if (/^(정산-\d{4}-\d{2}\.csv|munora-composite\.jpg)$|\.zip$/.test(f.name)) {
      await Filesystem.deleteFile({ path: f.name, directory: Directory.Cache }).catch(() => undefined)
    }
  }
  const found = await Filesystem.readdir({ path: 'share', directory: Directory.Cache }).catch(() => null)
  for (const f of found?.files ?? []) {
    if (Date.now() - parseInt(f.name, 10) > SHARE_KEEP_MS) {
      await Filesystem.rmdir({ path: `share/${f.name}`, directory: Directory.Cache, recursive: true }).catch(() => undefined)
    }
  }
}

async function sharePath(name: string): Promise<string> {
  await cleanShared()
  const path = `share/${Date.now()}-${crypto.randomUUID()}/${name}`
  setTimeout(() => void cleanShared(), SHARE_KEEP_MS + 1000)
  return path
}

// 앱에는 내려받기가 없다. 캐시에 파일을 만든 뒤 공유 창으로 넘긴다
export async function saveTextFile(name: string, text: string, type: string): Promise<void> {
  if (isApp) {
    const { uri } = await Filesystem.writeFile({ path: await sharePath(name), data: text, directory: Directory.Cache, encoding: Encoding.UTF8, recursive: true })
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
// check는 파일을 만들기 전과 공유하기 직전에 부른다. 던지면 만든 파일을 지우고 공유하지 않는다.
export async function saveBlob(name: string, blob: Blob, check?: () => Promise<void>): Promise<void> {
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
  const path = await sharePath(name)
  await check?.()
  // encoding 없이 쓰면 base64를 그대로 파일로 만든다
  const { uri } = await Filesystem.writeFile({ path, data, directory: Directory.Cache, recursive: true })
  try {
    await check?.()
  } catch (e) {
    await Filesystem.deleteFile({ path, directory: Directory.Cache }).catch(() => undefined)
    throw e
  }
  await Share.share({ files: [uri] }).catch((e: unknown) => {
    if (!cancelled(e)) throw e
  })
}

// 문서를 파일로 만들어 공유 창에 넘긴다. 앱은 PDF, 웹은 HTML 파일이다(공유를 못 하는 브라우저는 내려받는다)
export async function shareDocument(html: string, name: string): Promise<void> {
  if (isApp) {
    const path = await sharePath(`${name}.pdf`)
    const { uri } = await Print.pdf({ html, name, path })
    await Share.share({ files: [uri] }).catch((e: unknown) => {
      if (!cancelled(e)) throw e
    })
    return
  }
  const file = new File([html], `${name}.html`, { type: 'text/html' })
  if (!navigator.canShare?.({ files: [file] })) {
    download(file.name, file)
    return
  }
  await navigator.share({ files: [file] }).catch((e: unknown) => {
    if (!cancelled(e)) throw e
  })
}
