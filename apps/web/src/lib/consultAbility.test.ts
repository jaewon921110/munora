import type { PermissionKey } from '@munora/schema'
import { describe, expect, it } from 'vitest'
import { consultAbility } from './consultAbility'
import type { Consult } from '../stores/consults'

const ME = 'u1'
const OTHER = 'u2'

function perms(...on: PermissionKey[]): Record<PermissionKey, boolean> {
  const all: Record<string, boolean> = {}
  for (const key of ['cost', 'sign', 'end_consult', 'end_done', 'reopen', 'delete', 'delete_signed', 'crew', 'view_all', 'edit_all', 'members', 'settings', 'stats', 'finance', 'download']) {
    all[key] = (on as string[]).includes(key)
  }
  return all as Record<PermissionKey, boolean>
}

function consult(over: Partial<Consult> = {}): Consult {
  return {
    id: 'c1',
    customerName: '홍길동',
    customerPhone: '010-1234-5678',
    siteAddress: '서울시 강남구',
    memo: '',
    assigneeId: null,
    createdBy: ME,
    status: 'open',
    doneOn: null,
    signedQuoteId: null,
    version: 1,
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
    ...over,
  }
}

const me = (can: Record<PermissionKey, boolean> = perms(), suspended = false, role = 'counselor') => ({ userId: ME, role, can, suspended })

describe('consultAbility', () => {
  it('남의 상담이고 edit_all이 없으면 모든 버튼이 꺼진다', () => {
    const a = consultAbility(consult({ createdBy: OTHER }), me(perms('end_consult', 'reopen', 'delete')))
    expect(a).toEqual({ write: false, newQuote: false, close: false, reopen: false, remove: false, reassign: false })
  })

  it('edit_all이 있으면 남의 상담도 쓸 수 있다', () => {
    const a = consultAbility(consult({ createdBy: OTHER }), me(perms('edit_all')))
    expect(a.write).toBe(true)
    expect(a.newQuote).toBe(true)
    expect(a.reassign).toBe(false)
  })

  it('담당은 사장·관리자만 바꾼다. 자기가 만든 상담이어도 영업팀은 못 바꾼다', () => {
    expect(consultAbility(consult(), me()).reassign).toBe(false)
    expect(consultAbility(consult(), me(perms(), false, 'owner')).reassign).toBe(true)
    expect(consultAbility(consult(), me(perms(), false, 'admin')).reassign).toBe(true)
  })

  it('담당자이지만 작성자가 아니고 edit_all이 없으면 쓸 수는 있어도 담당자는 바꿀 수 없다', () => {
    const a = consultAbility(consult({ createdBy: OTHER, assigneeId: ME }), me())
    expect(a.write).toBe(true)
    expect(a.reassign).toBe(false)
  })

  it('종료된 상담은 새 견적을 막고, 재개만 열린다', () => {
    const a = consultAbility(consult({ status: 'closed' }), me(perms('end_consult', 'reopen')))
    expect(a.newQuote).toBe(false)
    expect(a.close).toBe(false)
    expect(a.reopen).toBe(true)
  })

  it('시공 완료 상담은 새 견적을 막고 종료만 열린다', () => {
    const a = consultAbility(consult({ status: 'done' }), me(perms('end_consult', 'reopen')))
    expect(a.newQuote).toBe(false)
    expect(a.close).toBe(true)
    expect(a.reopen).toBe(false)
  })

  it('종료 권한이 있고 열린 상담이면 종료만 열린다', () => {
    const a = consultAbility(consult(), me(perms('end_consult')))
    expect(a.close).toBe(true)
    expect(a.reopen).toBe(false)
  })

  it('서명 있는 상담은 delete_signed가 없으면 지울 수 없다', () => {
    const signed = consult({ status: 'signed', signedQuoteId: 'q1' })
    expect(consultAbility(signed, me(perms('delete'))).remove).toBe(false)
    expect(consultAbility(signed, me(perms('delete', 'delete_signed'))).remove).toBe(true)
  })

  it('서명 없는 상담은 delete만 있으면 지울 수 있다', () => {
    expect(consultAbility(consult(), me(perms('delete'))).remove).toBe(true)
  })

  it('중지된 업체는 작성자라도 모든 버튼이 꺼진다', () => {
    const a = consultAbility(consult(), me(perms('end_consult', 'reopen', 'delete', 'edit_all'), true))
    expect(a).toEqual({ write: false, newQuote: false, close: false, reopen: false, remove: false, reassign: false })
  })
})
