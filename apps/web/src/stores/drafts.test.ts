import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it } from 'vitest'
import { reactive } from 'vue'
import { memoryBackend, type DraftBackend, type DraftData } from '../lib/draftBackend'
import { emptyInput } from '../lib/quote'
import { useDrafts } from './drafts'

// 새 pinia = 새 탭. 같은 backend를 주면 같은 기기 저장소를 본다.
function store(backend: DraftBackend | null) {
  setActivePinia(createPinia())
  const s = useDrafts()
  s.use(backend)
  return s
}

function draft(over: Partial<DraftData> = {}): DraftData {
  return {
    userId: 'u1',
    tenantId: 't1',
    head: { id: 'q1', quoteNo: 'Q-q1', consultId: 'c1', status: 'draft', version: 1, priceListVersionId: 'v1' },
    input: emptyInput(),
    costs: [],
    savedJson: '',
    savedCustom: '[]',
    savedCosts: [],
    blocked: null,
    ...over,
  }
}

beforeEach(() => setActivePinia(createPinia()))

describe('useDrafts', () => {
  it('넣은 초안을 평범한 객체로 돌려준다', async () => {
    const s = store(memoryBackend())
    expect(await s.put({ ...draft(), input: reactive(emptyInput()) })).toBe('ok')
    const got = await s.get('u1', 'q1')
    expect(() => structuredClone(got)).not.toThrow()
    expect(got?.rev).toBe(1)
    expect(s.list.map((d) => d.head.id)).toEqual(['q1'])
  })

  it('다른 탭이 먼저 쓴 줄은 stale', async () => {
    const b = memoryBackend()
    const a = store(b)
    await a.put(draft())
    const other = store(b)
    expect(await other.put(draft())).toBe('stale')
    await other.get('u1', 'q1')
    expect(await other.put(draft())).toBe('ok')
    expect(await a.put(draft())).toBe('stale')
  })

  it('목록 갱신은 본 rev를 기록하지 않는다', async () => {
    const b = memoryBackend()
    const a = store(b)
    await a.put(draft())
    const other = store(b)
    await other.refresh('u1', 't1')
    expect(await other.put(draft())).toBe('stale')
  })

  it('목록과 전체 삭제는 사용자·업체별', async () => {
    const s = store(memoryBackend())
    await s.put(draft())
    await s.put(draft({ userId: 'u2', head: { ...draft().head, id: 'q2' } }))
    expect((await s.refresh('u1', 't1')).map((d) => d.head.id)).toEqual(['q1'])
    expect(await s.refresh('u1', 't2')).toEqual([])
    await s.removeAll('u1')
    expect(await s.refresh('u1', 't1')).toEqual([])
    expect(await s.refresh('u2', 't1')).toHaveLength(1)
  })

  it('지운 뒤 다시 넣을 수 있다', async () => {
    const s = store(memoryBackend())
    await s.put(draft())
    await s.remove('u1', 'q1')
    expect(await s.get('u1', 'q1')).toBeNull()
    expect(await s.put(draft())).toBe('ok')
  })

  it('저장이 실패하면 unavailable이고 available이 꺼진다', async () => {
    const b = memoryBackend()
    b.update = () => Promise.reject(new Error('QuotaExceededError'))
    const s = store(b)
    expect(await s.put(draft())).toBe('unavailable')
    expect(s.available).toBe(false)
  })

  it('backend가 없으면 unavailable', async () => {
    const s = store(null)
    expect(await s.put(draft())).toBe('unavailable')
    expect(await s.get('u1', 'q1')).toBeNull()
    expect(s.available).toBe(false)
  })
})
