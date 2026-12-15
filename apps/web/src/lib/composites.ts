import type { DoorInput } from '@munora/pricing'
import type { CompositeCatalog, Look } from './doorLook'
import { PhotoError } from './photos'
import type { Point, Quad } from './perspective'
import { supabase } from './supabase'
import { toInput } from './quote'

// 문 합성 표(consult_composites)와 조회 함수(composite_catalog) 호출. 권한은 RLS와 트리거가 막는다.

export interface Composite {
  id: string
  photoId: string
  quoteId: string
  doorNo: number
  doorLabel: string
  productId: string
  corners: Quad
  handleAt: Point | null
  look: Look
  version: number
  updatedAt: string
}

export interface CompositeQuote {
  id: string
  quoteNo: string
  updatedAt: string
  doors: DoorInput[]
}

export type CompositeDraft = Omit<Composite, 'id' | 'version' | 'updatedAt'> & ({ id: null; version: null } | { id: string; version: number })

const COLUMNS = 'id, photo_id, quote_id, door_no, door_label, product_id, corners, handle_at, look, version, updated_at'

interface CompositeRow {
  id: string
  photo_id: string
  quote_id: string
  door_no: number
  door_label: string
  product_id: string
  corners: Quad
  handle_at: Point | null
  look: Look
  version: number
  updated_at: string
}

// 표 오류를 화면용 PhotoError로 옮긴다. 본문 메시지(트리거의 오류 이름)와 SQLSTATE를 본다. 코드 없는 오류는 연결 끊김이다.
function dbError(error: { code?: string; message?: string }): PhotoError {
  if (error.message === 'consult_closed') return new PhotoError('consult_closed', false)
  if (error.message === 'composite_limit') return new PhotoError('composite_limit', false)
  if (error.message === 'not_found') return new PhotoError('not_found', false)
  if (error.code === '42501') return new PhotoError('forbidden', false)
  if (error.code === undefined) return new PhotoError('network', true)
  return new PhotoError('internal', true)
}

function toComposite(r: CompositeRow): Composite {
  return {
    id: r.id,
    photoId: r.photo_id,
    quoteId: r.quote_id,
    doorNo: r.door_no,
    doorLabel: r.door_label,
    productId: r.product_id,
    corners: r.corners,
    handleAt: r.handle_at,
    look: r.look,
    version: r.version,
    updatedAt: r.updated_at,
  }
}

// 상품·옵션 카탈로그(이름·모양·연결). 가격·원가는 오지 않는다.
export async function loadCatalog(): Promise<CompositeCatalog> {
  const { data, error } = await supabase.rpc('composite_catalog')
  if (error) throw dbError(error)
  return data as CompositeCatalog
}

// 사진 한 장의 문 배치
export async function listComposites(photoId: string): Promise<Composite[]> {
  const { data, error } = await supabase.from('consult_composites').select(COLUMNS).eq('photo_id', photoId).order('door_no')
  if (error) throw dbError(error)
  return ((data ?? []) as CompositeRow[]).map(toComposite)
}

// 상담의 견적 목록(최근에 고친 순). 문 입력은 견적 화면과 같은 모양으로 바꾼다.
export async function listCompositeQuotes(consultId: string): Promise<CompositeQuote[]> {
  const { data, error } = await supabase
    .from('quotes')
    .select('id, quote_no, updated_at, input')
    .eq('consult_id', consultId)
    .order('updated_at', { ascending: false })
  if (error) throw dbError(error)
  const rows = (data ?? []) as { id: string; quote_no: string; updated_at: string; input: unknown }[]
  return rows.map((r) => ({ id: r.id, quoteNo: r.quote_no, updatedAt: r.updated_at, doors: toInput(r.input).doors }))
}

// 기본으로 고를 견적: 서명된 견적이 있으면 그것, 없으면 맨 앞(최근에 고친 것)
export function defaultQuoteId(quotes: CompositeQuote[], signedQuoteId: string | null): string | null {
  if (signedQuoteId !== null && quotes.some((q) => q.id === signedQuoteId)) return signedQuoteId
  return quotes[0]?.id ?? null
}

// 저장 결과: 쓴 행의 id·버전·갱신 시각을 돌려준다(다시 읽지 않고 화면 값을 맞출 수 있게).
export type SaveResult = { result: 'ok'; id: string; version: number; updatedAt: string } | { result: 'conflict' }

const WRITE_COLUMNS = 'id, version, updated_at'
interface WriteRow {
  id: string
  version: number
  updated_at: string
}

// 넣기(id가 없으면)는 행을 넣고 넣은 행을 돌려준다. 고치기는 버전이 맞을 때만 고치고, 0행이면 다른 사람이 먼저 고친 것이다.
export async function saveComposite(d: CompositeDraft): Promise<SaveResult> {
  const fields = {
    door_no: d.doorNo,
    door_label: d.doorLabel,
    product_id: d.productId,
    corners: d.corners,
    handle_at: d.handleAt,
    look: d.look,
  }
  const table = supabase.from('consult_composites')
  const { data, error } =
    d.id === null
      ? await table.insert({ photo_id: d.photoId, quote_id: d.quoteId, ...fields }).select(WRITE_COLUMNS)
      : await table.update(fields).eq('id', d.id).eq('version', d.version).select(WRITE_COLUMNS)
  if (error) throw dbError(error)
  const row = ((data ?? []) as WriteRow[])[0]
  if (row === undefined) {
    if (d.id === null) throw new PhotoError('internal', true)
    return { result: 'conflict' }
  }
  return { result: 'ok', id: row.id, version: row.version, updatedAt: row.updated_at }
}

// 문 하나 지우기. 0행이면 권한이 없거나 이미 지운 것이다(deletePhoto와 같이 forbidden으로 본다).
export async function deleteComposite(id: string): Promise<void> {
  const { data, error } = await supabase.from('consult_composites').delete().eq('id', id).select('id')
  if (error) throw dbError(error)
  if (!data || data.length === 0) throw new PhotoError('forbidden', false)
}

// 상담에서 문 배치가 하나라도 있는 사진 id
export async function compositedPhotoIds(consultId: string): Promise<Set<string>> {
  const { data, error } = await supabase.from('consult_composites').select('photo_id').eq('consult_id', consultId)
  if (error) throw dbError(error)
  return new Set(((data ?? []) as { photo_id: string }[]).map((r) => r.photo_id))
}