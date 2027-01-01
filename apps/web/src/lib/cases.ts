// 시공 사례: 완료일이 있고 사진이 있는 상담. 따로 저장하지 않고 볼 때 읽는다(RLS가 보기 범위를 정한다).
import { photoPath, signedUrls } from './photos'
import { folderName, placeOf, type Place } from './place'
import { saveBlob } from './platform'
import { supabase } from './supabase'
import { zip, type ZipEntry } from './zip'

export interface CasePhoto {
  id: string
  day: string
  serviceId: string | null
}

export interface Case {
  consultId: string
  customerName: string
  doneOn: string
  place: Place
  doorTypes: string[]
  photos: CasePhoto[]
}

interface Door {
  items?: { kind?: string; name?: string }[]
}

// 문 종류는 서명본 견적의 제품 이름이다
export function doorTypesOf(doors: unknown): string[] {
  if (!Array.isArray(doors)) return []
  const names = (doors as Door[]).flatMap((d) => d.items?.filter((l) => l.kind === 'product').map((l) => l.name ?? '') ?? [])
  return [...new Set(names.filter(Boolean))]
}

interface CaseRow {
  id: string
  customer_name: string
  site_address: string
  done_on: string
  signed_quote_id: string | null
  consult_photos: { id: string; day: string; service_id: string | null; created_at: string }[]
}

// 지도 핀의 대표 사진: 가장 최근 사례의 AS가 아닌 마지막 사진(list는 완료일 내림차순)
export function coverOf(list: Case[]): { consultId: string; photoId: string } | undefined {
  for (const item of list) {
    const photo = item.photos.filter((p) => !p.serviceId).at(-1)
    if (photo) return { consultId: item.consultId, photoId: photo.id }
  }
}

// 같은 좌표의 핀은 가운데를 맞춰 옆으로 벌린다. 돌려주는 값은 핀마다의 가로 이동(px)
export function spread(keys: string[], step: number): number[] {
  return keys.map((key, i) => {
    const total = keys.filter((k) => k === key).length
    const nth = keys.slice(0, i).filter((k) => k === key).length
    return (nth - (total - 1) / 2) * step
  })
}

// shortcut: 최근 완료 500건. 넘으면 기간 고르기를 더한다.
export async function listCases(): Promise<Case[]> {
  const { data, error } = await supabase
    .from('consults')
    .select('id, customer_name, site_address, done_on, signed_quote_id, consult_photos(id, day, service_id, created_at)')
    .not('done_on', 'is', null)
    .is('deleted_at', null)
    .order('done_on', { ascending: false })
    .limit(500)
  if (error) throw error
  const rows = ((data ?? []) as unknown as CaseRow[]).filter((r) => r.consult_photos.length > 0)
  return withDoorTypes(rows)
}

// 상담 한 건(상담 화면의 일괄 내려받기)
export async function readCase(consultId: string): Promise<Case | null> {
  const { data, error } = await supabase
    .from('consults')
    .select('id, customer_name, site_address, done_on, signed_quote_id, consult_photos(id, day, service_id, created_at)')
    .eq('id', consultId)
    .not('done_on', 'is', null)
  if (error) throw error
  const rows = ((data ?? []) as unknown as CaseRow[]).filter((r) => r.consult_photos.length > 0)
  return (await withDoorTypes(rows))[0] ?? null
}

async function withDoorTypes(rows: CaseRow[]): Promise<Case[]> {
  const quoteIds = rows.flatMap((r) => (r.signed_quote_id ? [r.signed_quote_id] : []))
  const doors = new Map<string, unknown>()
  for (let i = 0; i < quoteIds.length; i += 100) {
    const signed = await supabase
      .from('quote_signatures')
      .select('quote_id, doors:snapshot->result->doors')
      .in('quote_id', quoteIds.slice(i, i + 100))
    if (signed.error) throw signed.error
    for (const s of (signed.data ?? []) as unknown as { quote_id: string; doors: unknown }[]) doors.set(s.quote_id, s.doors)
  }
  return rows.map((r) => ({
    consultId: r.id,
    customerName: r.customer_name,
    doneOn: r.done_on,
    place: placeOf(r.site_address),
    doorTypes: doorTypesOf(doors.get(r.signed_quote_id ?? '')),
    photos: [...r.consult_photos]
      .sort((a, b) => a.created_at.localeCompare(b.created_at))
      .map((p) => ({ id: p.id, day: p.day, serviceId: p.service_id })),
  }))
}

// 고른 사례의 사진을 ZIP 하나로 내려받는다. 사례마다 폴더 하나, AS 사진은 그 안의 AS_날짜 폴더.
// shortcut: 모두 메모리에 올린다. 한 번에 수백 장을 넘기면 폰에서 버겁다.
// job은 시작한 사용자와 취소 신호다. 취소했거나 로그인 계정·권한이 바뀌면 저장하지 않는다.
export async function downloadCases(
  tenantId: string,
  cases: Case[],
  onProgress: (done: number, total: number) => void,
  job: { userId: string; signal: AbortSignal; allowed: (consultIds: string[]) => Promise<boolean> },
): Promise<void> {
  // 앱이 계정 변경을 알기 전에도 SDK의 세션은 바뀌어 있을 수 있어 둘 다 본다
  const check = async () => {
    const { data } = await supabase.auth.getSession()
    if (job.signal.aborted || (data.session && data.session.user.id !== job.userId)) throw new DOMException('cancelled', 'AbortError')
    // 세션을 확인하지 못한 것(연결 끊김)은 취소가 아니라 실패로 알린다
    if (!data.session) throw new Error('no session')
  }
  // 시작할 때와 내보내기 직전에는 서버의 권한도 읽는다
  // 권한 조회를 마지막 대기로 둔다. 뒤에 세션 확인을 더 기다리면 그사이의 회수를 놓친다
  const confirm = async () => {
    await check()
    if (!(await job.allowed(cases.map((c) => c.consultId)))) throw new Error('forbidden')
    if (job.signal.aborted) throw new DOMException('cancelled', 'AbortError')
  }
  await confirm()
  const total = cases.reduce((n, c) => n + c.photos.length, 0)
  const entries: ZipEntry[] = []
  const used = new Set<string>()
  let done = 0
  let first = ''
  for (const item of cases) {
    const base = folderName(item.doneOn, item.place.label, item.doorTypes)
    // 같은 날 같은 단지의 다른 상담이 섞이지 않게 번호를 붙인다
    let folder = base
    for (let n = 2; used.has(folder); n++) folder = `${base}(${n})`
    used.add(folder)
    first ||= folder
    await check()
    const paths = item.photos.map((p) => photoPath(tenantId, item.consultId, p.id))
    const urls = await signedUrls(paths)
    for (const [i, photo] of item.photos.entries()) {
      const url = urls.get(paths[i] ?? '')
      await check()
      const res = url ? await fetch(url, { signal: job.signal }) : null
      // 하나라도 빠지면 다 받은 것처럼 보이지 않게 멈춘다
      if (!res?.ok) throw new Error('photo_download_failed')
      const sub = photo.serviceId ? `AS_${photo.day}/` : ''
      entries.push({ name: `${folder}/${sub}${String(i + 1).padStart(3, '0')}.jpg`, data: new Uint8Array(await res.arrayBuffer()) })
      onProgress(++done, total)
    }
  }
  // 묶는 데 시간이 걸릴 수 있어 묶은 뒤에 확인한다
  const blob = zip(entries)
  await confirm()
  await saveBlob(`${cases.length === 1 ? first : `시공사례_${cases.length}건`}.zip`, blob, confirm)
}
