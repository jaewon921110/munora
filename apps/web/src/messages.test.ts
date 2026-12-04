import { describe, expect, it } from 'vitest'
import { UI } from './messages'

describe('구성원 화면 문구', () => {
  it('확인 문구에 이름과 역할, 대상 이메일을 넣는다', () => {
    expect(UI.members.confirmRole('홍길동', '영업팀')).toBe('홍길동님의 역할을 영업팀(으)로 바꿀까요?')
    expect(UI.members.confirmRemove('홍길동')).toBe('홍길동님을 제거할까요? 대기 중인 초대도 모두 취소됩니다.')
    expect(UI.members.confirmRevoke('kim@example.com')).toBe('kim@example.com 초대를 취소할까요?')
  })

  it('만료일은 월과 일만 보여 준다', () => {
    expect(UI.members.expiresUntil(new Date(2026, 11, 11, 12).toISOString())).toBe('12월 11일까지')
  })

  it('대기 수는 상한 50과 함께 보여 준다', () => {
    expect(UI.members.pendingCount(1)).toBe('대기 중 1 / 50')
  })
})
