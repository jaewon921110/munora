import { describe, expect, it } from 'vitest'
import { UI, messageFor } from './messages'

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

describe('가격 설정 오류 문구', () => {
  it.each([
    [{ message: 'percent over 100' }, '비율 항목(판매가·원가)은 100을 넘을 수 없습니다.'],
    [{ message: 'percent promos over 100' }, '정률 할인을 모두 더하면 100%를 넘습니다.'],
    [{ message: 'required group empty' }, '필수 옵션 그룹에 이 상품에서 고를 수 있는 옵션이 없습니다.'],
    [{ message: 'condition option missing' }, '조건에 쓴 옵션이 숨겨졌거나 지워졌습니다.'],
    [{ code: '23514', message: 'new row violates check constraint' }, '입력값이 허용 범위를 벗어났습니다.'],
    [{ code: '23503', message: 'violates foreign key constraint' }, '연결된 항목이 없어졌습니다. 새로고침해 주세요.'],
    [{ code: '23505', message: 'duplicate key value violates unique constraint' }, '이미 있는 항목입니다.'],
    [{ code: '42501', message: 'new row violates row-level security policy' }, '이 작업을 할 권한이 없습니다.'],
  ])('messageFor(%o)', (err, text) => {
    expect(messageFor(err)).toBe(text)
  })
})

describe('상담·견적 오류 문구', () => {
  it.each([
    [{ message: 'conflict' }, '다른 사람이 먼저 고쳤습니다. 새로 불러와 주세요.'],
    [{ message: 'consult_closed' }, '종료된 상담입니다. 재개한 뒤 다시 시도해 주세요.'],
    [{ message: 'quote_signed' }, '서명된 견적은 고칠 수 없습니다.'],
    [{ message: 'not_found' }, '대상을 찾을 수 없습니다. 지워졌거나 볼 권한이 없습니다.'],
    [{ message: 'invalid_input' }, '입력값을 확인해 주세요.'],
  ])('messageFor(%o)', (err, text) => {
    expect(messageFor(err)).toBe(text)
  })
})
