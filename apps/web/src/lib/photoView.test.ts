import { describe, expect, it } from 'vitest'
import { NETWORK_ERROR } from '../messages'
import {
  dayTitle,
  dayViews,
  latestOnly,
  memoDirty,
  memoDirtyFor,
  canEditMemo,
  pendingControls,
  photoErrorText,
  removesDayMemo,
  resignOnce,
  todayIn,
  closesEditor,
  daysWithEditor,
  unsignedBroken,
} from './photoView'
import type { DayGroup } from './photos'

describe('사진 화면 계산', () => {
  it('날짜를 점 표기로 바꾼다', () => {
    expect(dayTitle('2026-12-14')).toBe('2026.12.14')
  })

  it('오늘은 업체 시간대로 정한다(UTC로는 어제)', () => {
    const now = new Date('2026-12-13T16:30:00Z') // 서울은 12-14 01:30
    expect(todayIn('Asia/Seoul', now)).toBe('2026-12-14')
    expect(todayIn('UTC', now)).toBe('2026-12-13')
  })

  it('메모 변경은 앞뒤 공백을 뺀 글로 비교한다', () => {
    const note = { day: '2026-12-14', memo: '현관 실측', version: 1 }
    expect(memoDirty(' 현관 실측 ', note)).toBe(false)
    expect(memoDirty('현관 실측 2', note)).toBe(true)
    expect(memoDirty('', null)).toBe(false)
    expect(memoDirty('새 메모', null)).toBe(true)
  })

  it('늦게 온 이전 응답은 버린다', () => {
    const seq = latestOnly()
    const first = seq.next()
    const second = seq.next()
    expect(seq.current(first)).toBe(false)
    expect(seq.current(second)).toBe(true)
    seq.cancel()
    expect(seq.current(second)).toBe(false)
  })

  it('그림 주소는 사진마다 한 번만 다시 받는다', () => {
    const once = resignOnce()
    expect(once.take('a.thumb.jpg')).toBe(true)
    expect(once.take('a.thumb.jpg')).toBe(false)
    expect(once.take('b.thumb.jpg')).toBe(true)
  })

  it('올리는 중 항목은 같은 업체의 오늘 묶음에만 붙는다', () => {
    const groups: DayGroup[] = [
      { day: '2026-12-10', note: null, photos: [{ id: 'p1', day: '2026-12-10', width: 1, height: 1, createdBy: 'u', createdAt: '2026-12-10T01:00:00Z' }] },
    ]
    const pending = [
      { id: 'x', consultId: 'c1', status: 'uploading' as const, progress: 40, error: '', retryable: true },
      { id: 'y', consultId: 'c2', status: 'failed' as const, progress: 0, error: '실패', retryable: false },
    ]
    const views = dayViews(groups, pending, 'c1', '2026-12-14')
    expect(views.map((v) => v.day)).toEqual(['2026-12-14', '2026-12-10'])
    expect(views[0].pending.map((p) => p.id)).toEqual(['x'])
    expect(views[0].photos).toEqual([])
  })

  it('오늘 묶음이 있으면 거기에 붙인다', () => {
    const groups: DayGroup[] = [{ day: '2026-12-14', note: null, photos: [] }]
    const pending = [{ id: 'x', consultId: 'c1', status: 'waiting' as const, progress: 0, error: '', retryable: true }]
    const views = dayViews(groups, pending, 'c1', '2026-12-14')
    expect(views).toHaveLength(1)
    expect(views[0].pending).toHaveLength(1)
  })

  it('연결 끊김은 네트워크 안내로 보인다', () => {
    expect(photoErrorText({ code: 'network' })).toBe(NETWORK_ERROR)
  })

  it('서명 주소를 못 받은 경로는 못 불러온 것으로 본다', () => {
    const signed = new Map([['a.thumb.jpg', 'https://x/a']])
    expect([...unsignedBroken(['a.thumb.jpg', 'b.thumb.jpg'], signed)]).toEqual(['b.thumb.jpg'])
  })

  it('사라진 날짜의 편집 글은 변경으로 세지 않는다', () => {
    const days = [{ day: '2026-12-10', note: null, photos: [], pending: [] }]
    expect(memoDirtyFor('2026-12-14', 'meemo', days)).toBe(false)
    expect(memoDirtyFor('2026-12-10', 'meemo', days)).toBe(true)
  })

  it('메모는 저장된 사진이 있는 날짜에만 쓴다', () => {
    expect(canEditMemo(0, true)).toBe(false)
    expect(canEditMemo(2, true)).toBe(true)
    expect(canEditMemo(2, false)).toBe(false)
  })

  it('마지막 사진을 지우면 저장된 메모나 고치던 글도 함께 사라진다', () => {
    expect(removesDayMemo(1, true, false)).toBe(true)
    expect(removesDayMemo(1, false, true)).toBe(true)
    expect(removesDayMemo(1, false, false)).toBe(false)
    expect(removesDayMemo(2, true, true)).toBe(false)
  })

  it('읽기 전용이면 다시 시도는 빼고 취소는 항상 남긴다', () => {
    const failed = { id: 'x', consultId: 'c', status: 'failed' as const, progress: 0, error: '', retryable: true }
    const waiting = { ...failed, status: 'waiting' as const }
    expect(pendingControls(failed, true)).toEqual({ retry: true, cancel: true })
    expect(pendingControls(failed, false)).toEqual({ retry: false, cancel: true })
    expect(pendingControls(waiting, false)).toEqual({ retry: false, cancel: true })
    expect(pendingControls({ ...failed, retryable: false }, true)).toEqual({ retry: false, cancel: true })
  })
})

describe('편집 중인 날짜가 사진을 잃었을 때', () => {
  it('글을 고치지 않았으면 편집기를 닫고, 고쳤으면 닫지 않는다(공백 차이는 무시)', () => {
    expect(closesEditor('', '')).toBe(true)
    expect(closesEditor('  메모 ', '메모')).toBe(true)
    expect(closesEditor('', '메모')).toBe(false)
    expect(closesEditor('새 글', '')).toBe(false)
  })

  it('목록에서 사라진 편집 날짜는 글 칸을 붙들 빈 묶음으로 다시 붙인다', () => {
    const kept = daysWithEditor([{ day: '2026-12-10', note: null, photos: [], pending: [] }], '2026-12-14')
    // 목록은 최신 날짜가 먼저다
    expect(kept.map((d) => d.day)).toEqual(['2026-12-14', '2026-12-10'])
    expect(kept[0]).toEqual({ day: '2026-12-14', note: null, photos: [], pending: [] })
  })

  it('목록에 있거나 편집 중이 아니면 목록을 그대로 돌려준다', () => {
    const days = [{ day: '2026-12-14', note: null, photos: [], pending: [] }]
    expect(daysWithEditor(days, '2026-12-14')).toBe(days)
    expect(daysWithEditor(days, null)).toBe(days)
  })
})
