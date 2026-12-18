import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { compositedPhotoIds } from '../lib/composites'
import { deletePhoto, groupByDay, listPhotos, PhotoError, photoPath, saveDayNote, signedUrls, type DayNote, type Photo } from '../lib/photos'
import { dayViews, latestOnly, photoErrorText, resignOnce, todayIn, unsignedBroken } from '../lib/photoView'
import { supabase } from '../lib/supabase'
import { usePhotoUploads } from './photoUploads'

// 상담 한 건의 사진 목록과 날짜 메모. 화면이 열린 상담 하나만 든다(상담이 바뀌면 close 뒤 open).
export const useConsultPhotos = defineStore('consultPhotos', () => {
  const uploads = usePhotoUploads()
  const consultId = ref<string | null>(null)
  const tenantId = ref<string | null>(null)
  // 업체 시간대. 기본값은 서버 기본값과 같다(tenants.timezone)
  const timezone = ref('Asia/Seoul')
  const photos = ref<Photo[]>([])
  const notes = ref<DayNote[]>([])
  // 저장소 경로 → 서명 주소
  const urls = ref(new Map<string, string>())
  // 주소를 다시 받았는데도 그림이 안 뜬 경로
  const broken = ref(new Set<string>())
  // 문 배치가 있는 사진 id(읽기가 실패하면 비어 있다)
  const composited = ref(new Set<string>())
  const loading = ref(false)
  const error = ref('')
  const latest = latestOnly()
  const resign = resignOnce()

  // 화면이 그리는 날짜 묶음(올리는 중 항목 포함)
  const days = computed(() =>
    dayViews(groupByDay(photos.value, notes.value), uploads.items, consultId.value ?? '', todayIn(timezone.value)),
  )

  function pathOf(id: string, thumb = false): string {
    return photoPath(tenantId.value ?? '', consultId.value ?? '', id, thumb)
  }

  function urlOf(path: string): string | undefined {
    return urls.value.get(path)
  }

  function isBroken(path: string): boolean {
    return broken.value.has(path)
  }

  function markBroken(path: string): void {
    broken.value = new Set(broken.value).add(path)
  }

  function setUrls(next: Map<string, string>): void {
    urls.value = new Map([...urls.value, ...next])
  }

  // 목록과 썸네일 주소를 함께 읽는다. 늦게 온 응답과 상담이 바뀐 뒤의 응답은 버린다.
  async function load(): Promise<void> {
    const id = consultId.value
    const tenant = tenantId.value
    if (id === null || tenant === null) return
    const token = latest.next()
    loading.value = true
    error.value = ''
    try {
      const listed = await listPhotos(id)
      const thumbs = listed.photos.map((p) => photoPath(tenant, id, p.id, true))
      const [signed, marked] = await Promise.all([signedUrls(thumbs), compositedPhotoIds(id).catch(() => new Set<string>())])
      if (!latest.current(token) || consultId.value !== id) return
      photos.value = listed.photos
      notes.value = listed.notes
      composited.value = marked
      setUrls(signed)
      // 주소를 못 받은 썸네일은 그림 오류가 나지 않으므로 여기서 못 불러온 것으로 둔다
      broken.value = unsignedBroken(thumbs, signed)
      resign.reset()
    } catch (e) {
      if (latest.current(token)) error.value = photoErrorText(e)
    } finally {
      if (latest.current(token)) loading.value = false
    }
  }

  // 업체 시간대를 읽는다. 못 읽으면 기본값을 쓴다.
  async function loadTimezone(id: string, tenant: string): Promise<void> {
    try {
      const res = await supabase.from('tenants').select('timezone').eq('id', tenant).maybeSingle()
      const zone = (res.data as { timezone?: unknown } | null)?.timezone
      if (!res.error && typeof zone === 'string' && consultId.value === id) timezone.value = zone
    } catch {
      // 기본 시간대를 쓴다
    }
  }

  async function open(id: string, tenant: string): Promise<void> {
    latest.cancel()
    consultId.value = id
    tenantId.value = tenant
    timezone.value = 'Asia/Seoul'
    photos.value = []
    notes.value = []
    urls.value = new Map()
    broken.value = new Set()
    composited.value = new Set()
    error.value = ''
    resign.reset()
    await Promise.all([loadTimezone(id, tenant), load()])
  }

  function close(): void {
    latest.cancel()
    consultId.value = null
    tenantId.value = null
    photos.value = []
    notes.value = []
    urls.value = new Map()
    broken.value = new Set()
    composited.value = new Set()
    loading.value = false
    error.value = ''
    resign.reset()
  }

  // 그림 주소를 한 번 받는다(큰 그림은 크게 볼 때만 받는다). 실패하면 못 불러온 것으로 둔다.
  async function ensure(path: string): Promise<void> {
    if (urls.value.has(path)) return
    const id = consultId.value
    try {
      const m = await signedUrls([path])
      if (consultId.value !== id) return
      const url = m.get(path)
      if (url) setUrls(new Map([[path, url]]))
      else markBroken(path)
    } catch {
      if (consultId.value === id) markBroken(path)
    }
  }

  // 그림이 안 뜨면 주소를 사진마다 한 번만 다시 받는다. 그 뒤에도 실패하면 못 불러온 것으로 둔다.
  async function imageFailed(path: string): Promise<void> {
    if (!resign.take(path)) {
      markBroken(path)
      return
    }
    const id = consultId.value
    try {
      const m = await signedUrls([path])
      if (consultId.value !== id) return
      const url = m.get(path)
      // 같은 초에 받은 주소는 토큰이 같아서 그대로 두면 그림이 다시 요청되지 않는다. 같으면 조회 값만 바꿔 다시 받게 한다.
      if (url) setUrls(new Map([[path, url === urls.value.get(path) ? `${url}&retry=${Date.now()}` : url]]))
      else markBroken(path)
    } catch {
      if (consultId.value === id) markBroken(path)
    }
  }

  // 날짜 메모를 저장하고 다시 읽는다. 충돌이면 'conflict'를 돌려주고, 적던 글은 화면이 그대로 둔다.
  async function saveNote(day: string, memo: string): Promise<'ok' | 'conflict'> {
    const id = consultId.value
    if (id === null) throw new PhotoError('not_found', false)
    const prev = notes.value.find((n) => n.day === day) ?? null
    const result = await saveDayNote(id, day, memo, prev)
    if (consultId.value === id) await load()
    return result
  }

  // 합성(문 배치) 저장·지우기 뒤 "합성" 표시만 다시 읽는다. 늦게 온 응답과 상담이 바뀐 뒤의 응답은 버린다.
  async function refreshComposited(): Promise<void> {
    const id = consultId.value
    if (id === null) return
    try {
      const marked = await compositedPhotoIds(id)
      if (consultId.value === id) composited.value = marked
    } catch {
      // 표시를 못 읽으면 이전 표시를 둔다
    }
  }

  // 사진 완전 삭제 뒤 다시 읽는다. 권한이 없으면 PhotoError forbidden이 그대로 올라온다.
  async function remove(photoId: string): Promise<void> {
    const id = consultId.value
    const tenant = tenantId.value
    if (id === null || tenant === null) throw new PhotoError('not_found', false)
    await deletePhoto(tenant, id, photoId)
    if (consultId.value !== id) return
    // 지운 사진은 바로 목록에서 뺀다. 뒤의 다시 읽기가 실패해도 화면에 남지 않게 한다.
    const day = photos.value.find((p) => p.id === photoId)?.day
    photos.value = photos.value.filter((p) => p.id !== photoId)
    if (day !== undefined && !photos.value.some((p) => p.day === day)) {
      notes.value = notes.value.filter((n) => n.day !== day)
    }
    await load()
  }

  return {
    days,
    photos,
    notes,
    composited,
    loading,
    error,
    timezone,
    pathOf,
    urlOf,
    isBroken,
    open,
    close,
    load,
    ensure,
    imageFailed,
    saveNote,
    remove,
    refreshComposited,
  }
})
