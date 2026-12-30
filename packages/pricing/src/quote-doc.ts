import type { QuoteInput } from './quote-input.ts'
import type { LineItem } from './price.ts'
import type { QuoteResult } from './quote.ts'
import { PricingError } from './errors.ts'
import { groupDigits } from './format.ts'

export interface Supplier { name: string; owner: string; bizNo: string; address: string; phone: string; footer: string }

// 고객이 본 미리보기와 서버가 만든 문서가 같은지 비교하는 값: 서명 칸 없는 renderQuoteDoc 결과의 SHA-256(16진수).
export async function docDigest(html: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(html)))
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

// result는 같은 input으로 만든 priceQuote(doc, input)이어야 한다. 문 수·문 이름이 어긋나면 invalid_input을 던진다.
export interface DocSignature { signerName: string; signedAt: string; imagePng: string; online?: boolean }

export interface QuoteDocData {
  quoteNo: string                 // 예 '2026-0001'
  date: string                    // 표시용 'YYYY-MM-DD'(업체 타임존 날짜는 호출자가 만든다)
  supplier: Supplier              // 빈 문자열 칸은 줄을 생략
  customer: { name: string; phone: string; address: string }
  input: QuoteInput               // 문별 폭·높이 표시용
  result: QuoteResult
  vatDisplay: 'exclusive' | 'inclusive'
  signature?: DocSignature        // imagePng: 'data:image/png;base64,...'
}

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
const SIGNATURE_PATTERN = /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/

const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => ESCAPES[c])
const won = (n: number): string => `${groupDigits(n)}원`
const dims = (w: number, h: number): string => `${groupDigits(w)} × ${groupDigits(h)} mm`

const STYLE = [
  '@page{size:A4;margin:14mm}',
  'body{margin:0;font-family:"Malgun Gothic",sans-serif;font-size:12px;color:#111;white-space:pre-line;overflow-wrap:anywhere}',
  '@media screen{body{font-size:15px}}',
  'h1{font-size:24px;text-align:center;margin:0 0 8px}',
  'h2{font-size:14px;margin:14px 0 2px}',
  '.meta{color:#555;margin-bottom:4px}',
  'table{width:100%;border-collapse:collapse;margin-bottom:6px}',
  'th,td{border-bottom:1px solid #ccc;padding:4px 6px;text-align:left}',
  // 수량·금액 칸 너비를 고정해 문 표와 추가 항목 표의 칸을 맞춘다
  'th.num,td.num{text-align:right;white-space:nowrap;width:3em}',
  'th.num:last-child,td.num:last-child{width:7em}',
  'tr.sum td{font-weight:bold}',
  '.info{width:100%;border-collapse:collapse}',
  '.info th{width:7.5em;white-space:nowrap;color:#555;font-weight:normal;vertical-align:top}',
  '.head{font-size:16px;font-weight:bold;text-align:center;border:1px solid #111;padding:8px;margin:12px 0}',
  '.foot{margin-top:12px;color:#555}',
  '.sign{margin-top:16px}',
  '.sign img{max-width:220px;max-height:90px;display:block}',
].join('')

function infoRows(rows: [string, string][]): string {
  return rows.filter(([, v]) => v !== '').map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`).join('')
}

function lineRow(line: LineItem): string {
  return `<tr><td>${esc(line.name)}</td><td class="num">${line.quantity}</td><td class="num">${won(line.amount)}</td></tr>`
}

function signatureSection(sig: DocSignature): string {
  if (!SIGNATURE_PATTERN.test(sig.imagePng)) throw new Error('invalid_signature_image')
  const line = [sig.signerName, sig.signedAt, ...(sig.online ? ['온라인 승인'] : [])].map(esc).join(' · ')
  return `<section class="sign"><img src="${sig.imagePng}" alt="서명"><div>${line}</div></section>`
}

// 저장된 미서명 견적서 HTML 끝(</body></html> 직전)에 서명 칸을 넣는다. renderQuoteDoc에 signature를 준 결과와 같다.
export function attachSignature(html: string, signature: DocSignature): string {
  const END = '</body></html>'
  if (!html.endsWith(END)) throw new Error('quote doc: unexpected document ending')
  if (html.includes('<section class="sign">')) throw new Error('quote doc: already signed')
  return html.slice(0, -END.length) + signatureSection(signature) + END
}

export function renderQuoteDoc(data: QuoteDocData): string {
  const { quoteNo, date, supplier, customer, input, result } = data
  const mismatch = data.input.doors.length !== data.result.doors.length
    || data.input.doors.some((d, i) => d.label !== data.result.doors[i].label)
  if (mismatch) throw new PricingError('invalid_input', 'quote doc: input and result do not match')

  const doors = result.doors.map((door, i) => {
    const ctx = input.doors[i].context
    const product = door.items[0]
    const promoRows = door.promos.map(lineRow).join('')
    return [
      `<section><h2>${esc(door.label)}</h2>`,
      `<div class="meta">${esc(product.name)} · ${esc(dims(ctx.widthMm, ctx.heightMm))}</div>`,
      '<table><thead><tr><th>줄 이름</th><th class="num">수량</th><th class="num">금액</th></tr></thead><tbody>',
      door.items.map(lineRow).join(''),
      promoRows,
      `<tr class="sum"><td>문 금액</td><td></td><td class="num">${won(door.net)}</td></tr>`,
      '</tbody></table></section>',
    ].join('')
  }).join('')

  const extraRows = result.extras.map(lineRow).join('')
  const discountRow = result.discount > 0
    ? `<tr><td>할인 (${result.discountRate}%)</td><td></td><td class="num">${won(-result.discount)}</td></tr>`
    : ''
  const headline = data.vatDisplay === 'inclusive'
    ? `${won(result.total)} (부가세 포함)`
    : `${won(result.supply)} + 부가세`

  const signature = data.signature ? signatureSection(data.signature) : ''

  return [
    '<!doctype html><html lang="ko"><head><meta charset="utf-8">',
    `<title>견적서 ${esc(quoteNo)}</title>`,
    `<style>${STYLE}</style></head><body>`,
    '<h1>견적서</h1>',
    `<div class="meta">견적 번호 ${esc(quoteNo)} · 날짜 ${esc(date)}</div>`,
    '<table class="info"><tbody>',
    infoRows([
      ['상호', supplier.name],
      ['대표자', supplier.owner],
      ['사업자등록번호', supplier.bizNo],
      ['주소', supplier.address],
      ['전화', supplier.phone],
    ]),
    '</tbody></table>',
    '<table class="info"><tbody>',
    infoRows([
      ['고객', customer.name],
      ['연락처', customer.phone],
      ['현장 주소', customer.address],
    ]),
    '</tbody></table>',
    doors,
    extraRows ? `<section><h2>추가 항목</h2><table><tbody>${extraRows}</tbody></table></section>` : '',
    '<table><tbody>',
    discountRow,
    `<tr><td>공급가</td><td></td><td class="num">${won(result.supply)}</td></tr>`,
    `<tr><td>부가세</td><td></td><td class="num">${won(result.vat)}</td></tr>`,
    `<tr class="sum"><td>합계</td><td></td><td class="num">${won(result.total)}</td></tr>`,
    '</tbody></table>',
    `<div class="head">${esc(headline)}</div>`,
    supplier.footer ? `<div class="foot">${esc(supplier.footer)}</div>` : '',
    signature,
    '</body></html>',
  ].join('')
}
