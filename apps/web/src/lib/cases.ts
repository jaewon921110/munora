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
export async function downloadCases(tenantId: string, cases: Case[], onProgress: (done: number, total: number) => void): Promise<void> {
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
    const paths = item.photos.map((p) => photoPath(tenantId, item.consultId, p.id))
    const urls = await signedUrls(paths)
    for (const [i, photo] of item.photos.entries()) {
      const url = urls.get(paths[i] ?? '')
      const res = url ? await fetch(url) : null
      // 하나라도 빠지면 다 받은 것처럼 보이지 않게 멈춘다
      if (!res?.ok) throw new Error('photo_download_failed')
      const sub = photo.serviceId ? `AS_${photo.day}/` : ''
      entries.push({ name: `${folder}/${sub}${String(i + 1).padStart(3, '0')}.jpg`, data: new Uint8Array(await res.arrayBuffer()) })
      onProgress(++done, total)
    }
  }
  await saveBlob(`${cases.length === 1 ? first : `시공사례_${cases.length}건`}.zip`, zip(entries))
}
