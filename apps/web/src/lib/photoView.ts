import { messageFor, NETWORK_ERROR } from '../messages'
import type { DayGroup, DayNote } from './photos'

// 사진 화면의 순수 계산. supabase나 Vue를 부르지 않아 단위 시험으로 바로 본다.

// 저장소 날짜(2026-12-14)를 화면 날짜(2026.12.14)로
export function dayTitle(day: string): string {
  return day.replace(/-/g, '.')
}

// 업체 시간대의 오늘 날짜(YYYY-MM-DD). 서버가 사진 날짜를 정할 때 쓰는 시간대와 같다.
export function todayIn(timezone: string, now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now)
  const pick = (type: string) => parts.find((p) => p.type === type)?.value ?? ''
  return `${pick('year')}-${pick('month')}-${pick('day')}`
}

// 올린 시각(이 기기 시간대의 HH:MM)
export function timeLabel(iso: string): string {
  const d = new Date(iso)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`
}

// 적던 글이 저장본과 다른지. 저장할 때와 같게 앞뒤 공백을 빼고 비교한다.
export function memoDirty(draft: string, note: DayNote | null): boolean {
  return draft.trim() !== (note?.memo ?? '')
}

// 올리는 중이나 실패한 항목(업로드 스토어의 항목과 같은 모양)
export interface PendingItem {
  id: string
  consultId: string
  status: 'waiting' | 'preparing' | 'uploading' | 'failed'
  progress: number
  error: string
  retryable: boolean
}

export interface DayView {
  day: string
  note: DayNote | null
  photos: DayGroup['photos']
  pending: PendingItem[]
}

// 화면에 그릴 날짜 묶음. 올리는 중 항목은 오늘 묶음에 붙이고, 오늘 묶음이 없으면 새로 만든다. 최신 날짜가 위.
export function dayViews(groups: DayGroup[], pending: PendingItem[], consultId: string, today: string): DayView[] {
  const views: DayView[] = groups.map((g) => ({ day: g.day, note: g.note, photos: g.photos, pending: [] }))
  const mine = pending.filter((p) => p.consultId === consultId)
  if (mine.length > 0) {
    const todayView = views.find((v) => v.day === today)
    if (todayView) todayView.pending = mine
    else views.push({ day: today, note: null, photos: [], pending: mine })
  }
  return views.sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : 0))
}

// 편집 중인 날짜가 목록에 없으면(마지막 사진과 메모가 지워짐) 변경이 없다고 본다
export function memoDirtyFor(day: string, draft: string, days: Pick<DayView, 'day' | 'note'>[]): boolean {
  const view = days.find((d) => d.day === day)
  return view === undefined ? false : memoDirty(draft, view.note)
}

// 편집 중인 날짜의 저장된 사진이 다 없어졌을 때: 글을 고치지 않았으면 편집기를 닫아도 잃을 것이 없다(공백 차이는 무시)
export function closesEditor(draft: string, base: string): boolean {
  return draft.trim() === base.trim()
}

// 편집 중인 날짜가 목록에서 사라졌으면(사진이 다 지워짐) 글 칸을 붙들 빈 묶음을 붙인다. 목록에 있으면 그대로 둔다.
export function daysWithEditor(days: DayView[], editingDay: string | null): DayView[] {
  if (editingDay === null || days.some((d) => d.day === editingDay)) return days
  return [...days, { day: editingDay, note: null, photos: [], pending: [] }].sort((a, b) =>
    a.day < b.day ? 1 : a.day > b.day ? -1 : 0,
  )
}

// 메모는 저장된 사진이 있는 날짜에만 쓴다(사진이 없으면 DB가 메모 넣기를 거부한다). 쓰기 권한도 있어야 한다.
export function canEditMemo(photoCount: number, canWrite: boolean): boolean {
  return canWrite && photoCount > 0
}

// 지우는 사진이 그날의 마지막 사진이면 저장된 메모나 고치던 글(저장 안 된 변경)도 함께 사라진다
export function removesDayMemo(photoCount: number, hasNote: boolean, dirtyDraft: boolean): boolean {
  return photoCount === 1 && (hasNote || dirtyDraft)
}

// 서명 주소를 받지 못한 경로(목록에 없거나 주소가 빠진 것). 그림이 영영 안 뜨므로 못 불러온 것으로 둔다.
export function unsignedBroken(paths: string[], signed: Map<string, string>): Set<string> {
  return new Set(paths.filter((p) => !signed.has(p)))
}

// 올리는 중·실패 항목의 버튼. 취소는 언제나 보인다(읽기 전용이어도 올리기를 멈추고 목록에서 뺄 수 있어야 한다).
export function pendingControls(item: PendingItem, canWrite: boolean): { retry: boolean; cancel: boolean } {
  return { retry: canWrite && item.status === 'failed' && item.retryable, cancel: true }
}

// 늦게 온 응답이 새 응답을 덮지 못하게 한다. next()로 번호를 받고, 받은 번호가 아직 가장 최근인지 본다.
export function latestOnly() {
  let seq = 0
  return {
    next(): number {
      seq += 1
      return seq
    },
    current(token: number): boolean {
      return token === seq
    },
    cancel(): void {
      seq += 1
    },
  }
}

// 그림 주소는 사진마다 한 번만 다시 받는다. 두 번째 실패는 못 불러온 것으로 본다(반복하지 않는다).
export function resignOnce() {
  const tried = new Set<string>()
  return {
    // true면 지금 다시 받아도 된다
    take(key: string): boolean {
      if (tried.has(key)) return false
      tried.add(key)
      return true
    },
    reset(): void {
      tried.clear()
    },
  }
}

// 사진 오류를 화면 문구로. 연결 끊김은 네트워크 안내로 보인다(messageFor는 그 code를 모른다).
export function photoErrorText(e: unknown): string {
  if (typeof e === 'object' && e !== null && (e as { code?: unknown }).code === 'network') return NETWORK_ERROR
  return messageFor(e)
}
