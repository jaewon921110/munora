import { ref } from 'vue'
import { prepareImage } from './photoImage'
import { supabase } from './supabase'

const BUCKET = 'option-images'

// 옵션 id → 한 시간짜리 주소. 그림이 없는 옵션은 키가 없다.
export const optionImages = ref<Partial<Record<string, string>>>({})

// 마지막 요청의 응답만 쓰고, 업체가 바뀌면 앞 업체의 주소를 바로 버린다
let latest = 0
let loadedFor = ''
// 주소는 한 시간 뒤에 만료되므로 그 전에 다시 받고, 못 받으면 곧 다시 한다. 만료된 주소는 치운다
let renew: ReturnType<typeof setTimeout> | undefined
let expire: ReturnType<typeof setTimeout> | undefined
// 비울 때마다 올라간다. 그 전에 시작한 업로드·삭제는 끝나도 다시 읽지 않는다
let cleared = 0

// 로그아웃하거나 계정이 바뀌면 부른다. 앞서 부른 읽기의 응답도 버린다
export function clearOptionImages(): void {
  latest += 1
  cleared += 1
  loadedFor = ''
  clearTimeout(renew)
  clearTimeout(expire)
  optionImages.value = {}
}

export async function loadOptionImages(tenantId: string): Promise<void> {
  const mine = ++latest
  if (tenantId !== loadedFor) {
    loadedFor = tenantId
    optionImages.value = {}
    clearTimeout(expire)
  }
  clearTimeout(renew)
  const started = Date.now()
  const again = (ms: number) => {
    if (mine === latest) renew = setTimeout(() => void loadOptionImages(tenantId).catch(() => {}), ms)
  }
  try {
    await fetchImages(tenantId, mine, started)
    again(50 * 60_000)
  } catch (error) {
    again(60_000)
    throw error
  }
}

async function fetchImages(tenantId: string, mine: number, started: number): Promise<void> {
  const bucket = supabase.storage.from(BUCKET)
  // shortcut: 1000개까지만 읽는다. 옵션이 더 많아지면 나눠 읽는다
  const { data: files, error } = await bucket.list(tenantId, { limit: 1000 })
  if (mine !== latest) return
  if (error) throw error
  if (files.length === 0) {
    optionImages.value = {}
    return
  }
  const { data, error: signError } = await bucket.createSignedUrls(files.map((f) => `${tenantId}/${f.name}`), 3600)
  if (mine !== latest) return
  if (signError) throw signError
  optionImages.value = Object.fromEntries(data.flatMap((d) =>
    d.path && d.signedUrl ? [[d.path.slice(tenantId.length + 1), d.signedUrl]] : []))
  clearTimeout(expire)
  // 응답이 늦었어도 만료는 서버가 서명한 때부터 센다(그보다 이른 부른 때로 잡는다)
  expire = setTimeout(() => (optionImages.value = {}), 60 * 60_000 - (Date.now() - started))
}

export async function saveOptionImage(tenantId: string, optionId: string, file: Blob): Promise<void> {
  const at = cleared
  const { thumb } = await prepareImage(file)
  const { error } = await supabase.storage.from(BUCKET)
    .upload(`${tenantId}/${optionId}`, thumb, { upsert: true, contentType: 'image/jpeg' })
  if (error) throw error
  if (at === cleared) await loadOptionImages(tenantId)
}

export async function removeOptionImage(tenantId: string, optionId: string): Promise<void> {
  const at = cleared
  const { error } = await supabase.storage.from(BUCKET).remove([`${tenantId}/${optionId}`])
  if (error) throw error
  if (at === cleared) await loadOptionImages(tenantId)
}
