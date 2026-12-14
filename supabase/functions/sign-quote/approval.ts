// 온라인 승인 링크의 순수 도우미. DB 호출과 요청 흐름은 sign.ts가 맡는다.
// Deno(Edge)와 Node(시험) 모두에서 도는 코드만 둔다.
import { attachSignature, type DocSignature } from '../../../packages/pricing/src/index.ts'
import { SignError } from './request.ts'

// 고객 조회의 상태. DB quote_approval_view가 돌려주는 값이다.
export interface ApprovalView {
  state: string
  docHtml?: string
  expiresAt?: string
}

// 조회 응답은 세 키만 낸다(원가·ID·회원 정보가 새지 않게 한다).
export function viewBody(view: ApprovalView): ApprovalView {
  const out: ApprovalView = { state: view.state }
  if (view.docHtml !== undefined) out.docHtml = view.docHtml
  if (view.expiresAt !== undefined) out.expiresAt = view.expiresAt
  return out
}

// 승인 전에 문서를 쓸 수 있는지 본다. pending이면 저장 문서를 돌려주고, 나머지는 응답 코드로 바꿔 던진다.
export function pendingDocHtml(view: ApprovalView): string {
  switch (view.state) {
    case 'pending':
      if (view.docHtml === undefined) throw new SignError('internal')
      return view.docHtml
    case 'expired':
      throw new SignError('expired')
    case 'approved':
    case 'revision':
    case 'void':
      throw new SignError('conflict')
    case 'not_found':
      throw new SignError('not_found')
    case 'unavailable':
      throw new SignError('forbidden')
    default:
      throw new SignError('internal')
  }
}

// 저장 문서에 온라인 서명 칸을 붙인다. 형식이 틀리면 attachSignature가 Error를 던진다(호출자가 internal로 옮긴다).
export function approvedDocHtml(docHtml: string, signature: DocSignature): string {
  return attachSignature(docHtml, { ...signature, online: true })
}
