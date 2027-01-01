import { ref } from 'vue'
import { prepareImage } from './photoImage'
import { supabase } from './supabase'

const BUCKET = 'option-images'

// 옵션 id → 한 시간짜리 주소. 그림이 없는 옵션은 키가 없다.
export const optionImages = ref<Partial<Record<string, string>>>({})

export async function loadOptionImages(tenantId: string): Promise<void> {
  const bucket = supabase.storage.from(BUCKET)
  // shortcut: 1000개까지만 읽는다. 옵션이 더 많아지면 나눠 읽는다
  const { data: files, error } = await bucket.list(tenantId, { limit: 1000 })
  if (error) throw error
  if (files.length === 0) {
    optionImages.value = {}
    return
  }
  const { data, error: signError } = await bucket.createSignedUrls(files.map((f) => `${tenantId}/${f.name}`), 3600)
  if (signError) throw signError
  optionImages.value = Object.fromEntries(data.flatMap((d) =>
    d.path && d.signedUrl ? [[d.path.slice(tenantId.length + 1), d.signedUrl]] : []))
}

export async function saveOptionImage(tenantId: string, optionId: string, file: Blob): Promise<void> {
  const { thumb } = await prepareImage(file)
  const { error } = await supabase.storage.from(BUCKET)
    .upload(`${tenantId}/${optionId}`, thumb, { upsert: true, contentType: 'image/jpeg' })
  if (error) throw error
  await loadOptionImages(tenantId)
}

export async function removeOptionImage(tenantId: string, optionId: string): Promise<void> {
  const { error } = await supabase.storage.from(BUCKET).remove([`${tenantId}/${optionId}`])
  if (error) throw error
  await loadOptionImages(tenantId)
}
