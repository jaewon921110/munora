import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  compositedPhotoIds,
  defaultQuoteId,
  deleteComposite,
  listComposites,
  listCompositeQuotes,
  loadCatalog,
  saveComposite,
  type CompositeDraft,
  type CompositeQuote,
} from './composites'
import { PhotoError } from './photos'
import type { Look } from './doorLook'
import type { Quad } from './perspective'

type Op = [string, unknown[]]

// 실제 HTTP 없이 표 호출을 가짜로 바꾼다. 체인은 기록하고, await하면 reply가 정한 결과를 준다.
const h = vi.hoisted(() => {
  const log: { table: string; ops: Op[] }[] = []
  const reply = vi.fn<(table: string, ops: Op[]) => unknown>(() => ({ data: [], error: null }))
  const rpc = vi.fn<(name: string) => unknown>(async () => ({ data: null, error: null }))

  function builder(table: string) {
    const ops: Op[] = []
    const b: Record<string, unknown> = {}
    for (const m of ['select', 'eq', 'order', 'insert', 'update', 'delete']) {
      b[m] = (...args: unknown[]) => {
        ops.push([m, args])
        return b
      }
    }
    b.then = (ok: (v: unknown) => unknown, fail?: (e: unknown) => unknown) => {
      log.push({ table, ops })
      return Promise.resolve(reply(table, ops)).then(ok, fail)
    }
    return b
  }

  const from = vi.fn((table: string) => builder(table))
  return { log, reply, rpc, from }
})

vi.mock('./supabase', () => ({ supabase: { from: h.from, rpc: h.rpc } }))

const LOOK: Look = { template: 'triple', frame: '#C8C8C8', glass: 'clear', bars: 'none', handle: 'bar' }
const CORNERS: Quad = [
  [0.1, 0.1],
  [0.9, 0.1],
  [0.9, 0.9],
  [0.1, 0.9],
]

const DRAFT: CompositeDraft = {
  id: null,
  photoId: 'p1',
  quoteId: 'q1',
  doorNo: 0,
  doorLabel: '문 1',
  productId: 'pr1',
  corners: CORNERS,
  handleAt: null,
  look: LOOK,
  version: null,
}

// 표 응답 한 번 설정(표 이름으로 나눈다)
function replyFor(table: string, result: unknown): void {
  h.reply.mockImplementation((t) => (t === table ? result : { data: [], error: null }))
}

const callsOf = (table: string) => h.log.filter((l) => l.table === table)

beforeEach(() => {
  h.log.length = 0
  h.reply.mockReset().mockImplementation(() => ({ data: [], error: null }))
  h.rpc.mockReset().mockResolvedValue({ data: null, error: null })
  h.from.mockClear()
})

describe('saveComposite 저장', () => {
  it('새 저장은 insert에 consult_id와 version을 넣지 않고, 넣은 행의 id와 버전을 돌려준다', async () => {
    replyFor('consult_composites', { data: [{ id: 'c9', version: 1, updated_at: '2026-12-15T00:00:00Z' }], error: null })
    expect(await saveComposite(DRAFT)).toEqual({ result: 'ok', id: 'c9', version: 1, updatedAt: '2026-12-15T00:00:00Z' })

    const ops = callsOf('consult_composites')[0].ops
    expect(ops).toEqual([
      [
        'insert',
        [{ photo_id: 'p1', quote_id: 'q1', door_no: 0, door_label: '문 1', product_id: 'pr1', corners: CORNERS, handle_at: null, look: LOOK }],
      ],
      ['select', ['id, version, updated_at']],
    ])
  })

  it('넣은 행을 돌려주지 않으면 internal 오류', async () => {
    replyFor('consult_composites', { data: [], error: null })
    const err = await saveComposite(DRAFT).catch((e: unknown) => e)
    expect(err).toMatchObject({ code: 'internal' })
  })

  it('고치기는 id와 version을 맞춰 바꾸고 새 버전을 돌려준다', async () => {
    replyFor('consult_composites', { data: [{ id: 'c1', version: 3, updated_at: '2026-12-15T01:00:00Z' }], error: null })
    expect(await saveComposite({ ...DRAFT, id: 'c1', version: 2, doorLabel: '새 이름' })).toEqual({
      result: 'ok',
      id: 'c1',
      version: 3,
      updatedAt: '2026-12-15T01:00:00Z',
    })

    const ops = callsOf('consult_composites')[0].ops
    expect(ops).toContainEqual(['update', [{ door_no: 0, door_label: '새 이름', product_id: 'pr1', corners: CORNERS, handle_at: null, look: LOOK }]])
    expect(ops).toContainEqual(['eq', ['id', 'c1']])
    expect(ops).toContainEqual(['eq', ['version', 2]])
    expect(ops).toContainEqual(['select', ['id, version, updated_at']])
  })

  it('고치기가 0행이면 conflict', async () => {
    replyFor('consult_composites', { data: [], error: null })
    expect(await saveComposite({ ...DRAFT, id: 'c1', version: 1 })).toEqual({ result: 'conflict' })
  })

  it.each([
    ['consult_closed', { code: 'P0001', message: 'consult_closed' }, 'consult_closed', false],
    ['composite_limit', { code: 'P0001', message: 'composite_limit' }, 'composite_limit', false],
    ['not_found', { code: 'P0001', message: 'not_found' }, 'not_found', false],
    ['forbidden', { code: '42501', message: 'new row violates row-level security policy' }, 'forbidden', false],
    ['network', { message: 'TypeError: fetch failed' }, 'network', true],
    ['internal', { code: '40001', message: 'could not serialize' }, 'internal', true],
  ])('오류 %s를 PhotoError로 옮긴다', async (_name, error, code, retryable) => {
    replyFor('consult_composites', { data: null, error })
    const err = await saveComposite(DRAFT).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(PhotoError)
    expect(err).toMatchObject({ code, retryable })
  })
})

describe('deleteComposite 지우기', () => {
  it('행을 id로 지우고 지운 행을 확인한다', async () => {
    replyFor('consult_composites', { data: [{ id: 'c1' }], error: null })
    await deleteComposite('c1')
    expect(callsOf('consult_composites')[0].ops).toEqual([
      ['delete', []],
      ['eq', ['id', 'c1']],
      ['select', ['id']],
    ])
  })

  it('지운 행이 없으면 forbidden', async () => {
    replyFor('consult_composites', { data: [], error: null })
    await expect(deleteComposite('c1')).rejects.toMatchObject({ code: 'forbidden', retryable: false })
  })
})

describe('defaultQuoteId 기본 견적', () => {
  const quote = (id: string): CompositeQuote => ({ id, quoteNo: id, updatedAt: '2026-12-14T00:00:00Z', doors: [] })

  it('서명된 견적이 있으면 그것을 고른다', () => {
    expect(defaultQuoteId([quote('a'), quote('b')], 'b')).toBe('b')
  })

  it('서명이 없으면 맨 앞(최근에 고친 것)을 고른다', () => {
    expect(defaultQuoteId([quote('a'), quote('b')], null)).toBe('a')
  })

  it('목록이 비었으면 null', () => {
    expect(defaultQuoteId([], null)).toBeNull()
    expect(defaultQuoteId([], 'x')).toBeNull()
  })
})

describe('읽기', () => {
  it('loadCatalog는 composite_catalog 함수를 부른다', async () => {
    const catalog = { products: [], groups: [], options: [] }
    h.rpc.mockResolvedValueOnce({ data: catalog, error: null })
    expect(await loadCatalog()).toEqual(catalog)
    expect(h.rpc).toHaveBeenCalledWith('composite_catalog')
  })

  it('loadCatalog 실패는 PhotoError로 올린다', async () => {
    h.rpc.mockResolvedValueOnce({ data: null, error: { message: 'TypeError: fetch failed' } })
    await expect(loadCatalog()).rejects.toMatchObject({ code: 'network', retryable: true })
  })

  it('listComposites는 행을 화면 이름으로 바꾼다', async () => {
    replyFor('consult_composites', {
      data: [
        {
          id: 'c1',
          photo_id: 'p1',
          quote_id: 'q1',
          door_no: 0,
          door_label: '문 1',
          product_id: 'pr1',
          corners: CORNERS,
          handle_at: null,
          look: LOOK,
          version: 3,
          updated_at: '2026-12-14T01:00:00Z',
        },
      ],
      error: null,
    })
    expect(await listComposites('p1')).toEqual([
      {
        id: 'c1',
        photoId: 'p1',
        quoteId: 'q1',
        doorNo: 0,
        doorLabel: '문 1',
        productId: 'pr1',
        corners: CORNERS,
        handleAt: null,
        look: LOOK,
        version: 3,
        updatedAt: '2026-12-14T01:00:00Z',
      },
    ])
    expect(callsOf('consult_composites')[0].ops).toContainEqual(['eq', ['photo_id', 'p1']])
  })

  it('listCompositeQuotes는 최근에 고친 순으로 읽고 문 입력을 바꾼다', async () => {
    replyFor('quotes', {
      data: [
        {
          id: 'q1',
          quote_no: '2026-0001',
          updated_at: '2026-12-14T02:00:00Z',
          input: { doors: [{ label: '문 1', productId: 'pr1', options: {}, context: { widthMm: 900, heightMm: 2100, qty: {}, flags: [] } }], areaId: null, custom: [], discountPct: 0 },
        },
      ],
      error: null,
    })
    const quotes = await listCompositeQuotes('c1')
    expect(callsOf('quotes')[0].ops).toContainEqual(['eq', ['consult_id', 'c1']])
    expect(callsOf('quotes')[0].ops).toContainEqual(['order', ['updated_at', { ascending: false }]])
    expect(quotes).toEqual([
      {
        id: 'q1',
        quoteNo: '2026-0001',
        updatedAt: '2026-12-14T02:00:00Z',
        doors: [expect.objectContaining({ label: '문 1', productId: 'pr1' })],
      },
    ])
  })

  it('compositedPhotoIds는 상담의 배치가 있는 사진 id 모음을 돌려준다', async () => {
    replyFor('consult_composites', { data: [{ photo_id: 'p1' }, { photo_id: 'p1' }, { photo_id: 'p2' }], error: null })
    expect(await compositedPhotoIds('c1')).toEqual(new Set(['p1', 'p2']))
    expect(callsOf('consult_composites')[0].ops).toContainEqual(['eq', ['consult_id', 'c1']])
  })

  it('compositedPhotoIds 실패는 PhotoError로 올린다', async () => {
    replyFor('consult_composites', { data: null, error: { code: '57014', message: 'timeout' } })
    await expect(compositedPhotoIds('c1')).rejects.toMatchObject({ code: 'internal', retryable: true })
  })
})
