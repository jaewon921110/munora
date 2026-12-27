import type { Consult } from '../stores/consults'

// 지금 단계(0 상담, 1 견적, 2 계약, 3 시공, 4 모두 끝). 종료한 상담은 null.
// quoted: 고객에게 보낸 견적(승인 대기·만료·수정 요청)이 있다. 서명하면 계약은 끝난 단계다.
export function pathStep(status: Consult['status'], quoted: boolean): number | null {
  if (status === 'closed') return null
  if (status === 'done') return 4
  if (status === 'signed') return 3
  return quoted ? 1 : 0
}
