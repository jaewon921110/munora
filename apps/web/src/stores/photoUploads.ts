import { defineStore } from 'pinia'
import { ref, watch } from 'vue'
import { prepareImage, UnsupportedImageError } from '../lib/photoImage'
import { createPhotoUpload, PhotoError, type UploadHandle } from '../lib/photos'
import { ERROR_MESSAGES, NETWORK_ERROR, messageFor } from '../messages'
import { useSession } from './session'

export interface UploadItem {
  id: string
  consultId: string
  status: 'waiting' | 'preparing' | 'uploading' | 'failed'
  progress: number
  error: string
  retryable: boolean
}

// 화면에 보이지 않는 작업 정보. 업체 id는 add할 때 붙잡는다.
interface Job {
  consultId: string
  file: File
  tenantId: string
  handle: UploadHandle | null
}

// 사진 한 장을 줄이는 일은 한 번에 한 장, 올리는 일은 두 장까지만 한다.
const UPLOAD_LIMIT = 2

export const usePhotoUploads = defineStore('photoUploads', () => {
  const session = useSession()
  const items = ref<UploadItem[]>([])
  // 상담 id → 올린 사진 수. 한 장 끝날 때마다 올라가고, 화면이 다시 읽는 신호로 쓴다.
  const done = ref<Record<string, number>>({})
  const jobs = new Map<string, Job>()
  // 지금 올리는 작업
  const uploading = new Set<Job>()
  // 지금 줄이는 작업(한 장). 취소해도 줄이기는 멈출 수 없으니 끝날 때까지 쥔다.
  let preparing: Job | null = null
  let tenantSeen: string | undefined = session.membership?.tenantId

  function itemOf(id: string): UploadItem | undefined {
    return items.value.find((i) => i.id === id)
  }

  // 실패 문구. 화면이 그대로 보여 주므로 오류 종류마다 고른다. 중단은 아무것도 보이지 않는다.
  function errorText(e: unknown): string {
    if (e instanceof UnsupportedImageError) return ERROR_MESSAGES.unsupported_image
    if (e instanceof PhotoError) {
      if (e.code === 'network') return NETWORK_ERROR
      if (e.code === 'aborted') return ''
    }
    return messageFor(e)
  }

  function markFailed(id: string, e: unknown): void {
    const item = itemOf(id)
    if (!item) return
    item.status = 'failed'
    item.error = errorText(e)
    // 사진 자체의 문제나 권한 같은 최종 실패만 다시 시도하지 않는다. 나머지 일반 오류는 다시 시도할 수 있다.
    item.retryable = e instanceof PhotoError ? e.retryable : !(e instanceof UnsupportedImageError)
  }

  // 빈 칸이 있으면 다음 항목을 채운다. 줄이기는 한 장씩, 올리기는 두 장씩 돈다.
  function pump(): void {
    if (preparing === null) {
      const next = items.value.find((i) => i.status === 'waiting' && jobs.get(i.id)?.handle === null)
      if (next) void prepare(next.id)
    }
    for (const item of items.value) {
      if (uploading.size >= UPLOAD_LIMIT) break
      const job = jobs.get(item.id)
      if (item.status === 'waiting' && job?.handle) void upload(item.id, job)
    }
  }

  async function prepare(id: string): Promise<void> {
    const job = jobs.get(id)
    if (!job) return
    preparing = job
    const item = itemOf(id)
    if (item) item.status = 'preparing'
    try {
      const p = await prepareImage(job.file)
      if (jobs.get(id) !== job) return
      job.handle = createPhotoUpload({
        tenantId: job.tenantId,
        consultId: job.consultId,
        id,
        full: p.full,
        thumb: p.thumb,
        width: p.width,
        height: p.height,
        onProgress: (percent) => {
          const cur = itemOf(id)
          if (cur && jobs.get(id) === job) cur.progress = percent
        },
      })
      const cur = itemOf(id)
      if (cur) cur.status = 'waiting'
    } catch (e) {
      if (jobs.get(id) === job) markFailed(id, e)
    } finally {
      if (preparing === job) preparing = null
      pump()
    }
  }

  async function upload(id: string, job: Job): Promise<void> {
    const handle = job.handle
    if (!handle) return
    uploading.add(job)
    const item = itemOf(id)
    if (item) {
      item.status = 'uploading'
      item.error = ''
    }
    try {
      await handle.start()
      if (jobs.get(id) !== job) return
      jobs.delete(id)
      items.value = items.value.filter((i) => i.id !== id)
      done.value[job.consultId] = (done.value[job.consultId] ?? 0) + 1
    } catch (e) {
      if (jobs.get(id) === job) markFailed(id, e)
    } finally {
      uploading.delete(job)
      pump()
    }
  }

  function add(consultId: string, files: File[]): void {
    if (!session.membership) return
    const tenantId = session.membership.tenantId
    for (const file of files) {
      const id = crypto.randomUUID()
      items.value.push({ id, consultId, status: 'waiting', progress: 0, error: '', retryable: true })
      jobs.set(id, { consultId, file, tenantId, handle: null })
    }
    pump()
  }

  // 실패한 항목을 다시 올린다. 줄이기 전에 실패했으면 줄이기부터 다시 한다.
  function retry(id: string): void {
    const item = itemOf(id)
    if (!item || item.status !== 'failed' || !item.retryable) return
    item.status = 'waiting'
    item.error = ''
    pump()
  }

  async function cancel(id: string): Promise<void> {
    const job = jobs.get(id)
    if (!job) return
    jobs.delete(id)
    items.value = items.value.filter((i) => i.id !== id)
    try {
      await job.handle?.abort()
    } catch {
      // 목록에서는 이미 뺐다. 중단이 실패해도 화면에 남기지 않는다.
    }
    uploading.delete(job)
    pump()
  }

  // 사용자나 업체가 바뀌면 전부 멈추고 비운다. 끝나지 않은 이전 작업은 jobs에 없으니 목록을 되살리지 못한다.
  function reset(): void {
    const old = [...jobs.values()]
    jobs.clear()
    items.value = []
    uploading.clear()
    for (const job of old) {
      if (job.handle) void Promise.resolve(job.handle.abort()).catch(() => undefined)
    }
  }

  watch(
    () => session.user?.id,
    () => reset(),
    { flush: 'sync' },
  )

  watch(
    () => session.membership?.tenantId,
    (tenant) => {
      if (tenant === undefined) return
      if (tenantSeen !== undefined && tenant !== tenantSeen) reset()
      tenantSeen = tenant
    },
    { flush: 'sync' },
  )

  if (typeof window !== 'undefined') {
    // 연결이 돌아오면 연결 때문에 실패한 항목을 같은 작업으로 다시 올린다. tus는 오프라인에서 다시 시도하지 않는다.
    window.addEventListener('online', () => {
      for (const item of items.value) if (item.status === 'failed' && item.retryable) retry(item.id)
    })
    // 올리지 못한 사진이 남아 있으면 페이지를 떠나기 전에 묻는다
    window.addEventListener('beforeunload', (e) => {
      if (items.value.length > 0) e.preventDefault()
    })
  }

  return { items, done, add, retry, cancel }
})
