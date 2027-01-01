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
// 줄바꿈을 고치기 전의 모양. 옛 앱·열려 있던 웹이 서명할 수 있게 서명 함수가 함께 받아 준다.
// shortcut: 한 세대만 받는다. 양식을 또 바꾸면 버전 표시를 넣고, 옛 앱이 사라지면 지운다.
export const previousLayout = (html: string): string => html
  .replace('word-break:keep-all;', '')
  .replace('.nw{white-space:nowrap}', '')
  .replace(/<span class="nw">(날짜 [^<]*)<\/span>/, '$1')

export interface DocSignature { signerName: string; signedAt: string; imagePng: string; online?: boolean }

// 문 그림: 3D 그림과 정면 도면. 서명 화면의 기기가 만들고 서버는 형식과 크기만 확인한다.
export interface DocImages { view3d?: string; drawing?: string }
export const DOC_IMAGE_PATTERN = /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/
// 모든 문의 그림을 합친 상한(글자). 서명 그림과 함께 doc_html 상한(1,048,576바이트) 안에 들어간다
export const DOC_IMAGES_MAX_CHARS = 600_000

export interface QuoteDocData {
  quoteNo: string                 // 예 '2026-0001'
  date: string                    // 표시용 'YYYY-MM-DD'(업체 타임존 날짜는 호출자가 만든다)
  supplier: Supplier              // 빈 문자열 칸은 줄을 생략
  customer: { name: string; phone: string; address: string }
  input: QuoteInput               // 문별 폭·높이 표시용
  result: QuoteResult
  vatDisplay: 'exclusive' | 'inclusive'
  images?: (DocImages | null)[]   // 문 순서대로
  signature?: DocSignature        // imagePng: 'data:image/png;base64,...'
}

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
const SIGNATURE_PATTERN = /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/

const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => ESCAPES[c])
const won = (n: number): string => `${groupDigits(n)}원`
const dims = (w: number, h: number): string => `${groupDigits(w)} × ${groupDigits(h)} mm`

const STYLE = [
  '@page{size:A4;margin:12mm}',
  'body{margin:0;font-family:"Pretendard","Noto Sans KR","Malgun Gothic",sans-serif;font-size:12px;line-height:1.5;color:#3b2b21;white-space:pre-line;word-break:keep-all;overflow-wrap:anywhere;-webkit-print-color-adjust:exact;print-color-adjust:exact}',
  '@media screen{body{font-size:15px}}',
  '@media screen{body{padding:14px}}',
  '.top{display:flex;justify-content:space-between;align-items:flex-end;gap:12px;border-bottom:3px solid #b4532a;padding-bottom:8px}',
  'h1{font-size:28px;line-height:1.2;letter-spacing:.2em;margin:0}',
  '.brand{text-align:right;font-size:16px;font-weight:bold}',
  '.meta{color:#74604f;font-weight:normal;font-size:.92em}',
  '.nw{white-space:nowrap}',
  '.parties{display:flex;flex-wrap:wrap;gap:8px;margin-top:10px}',
  '.card{flex:1 1 230px;min-width:0;background:#f6efe6;border-radius:8px;padding:8px 10px}',
  'h3{font-size:1em;color:#b4532a;margin:0 0 2px}',
  '.head{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:4px 12px;margin:10px 0;padding:10px 14px;border-radius:8px;background:#b4532a;color:#fff;font-weight:bold}',
  '.head strong{font-size:1.6em}',
  '.door,.extra{margin-top:12px;border:1px solid #eee2d3;border-radius:8px;padding:8px 10px;break-inside:avoid}',
  'h2{font-size:1.15em;margin:0}',
  '.figures{display:flex;justify-content:center;gap:10px;margin:8px 0}',
  'figure{flex:1 1 0;max-width:230px;margin:0;text-align:center}',
  'figure img{display:block;width:100%;height:auto;border:1px solid #eee2d3;border-radius:6px}',
  'figcaption{color:#74604f;font-size:.85em;margin-top:2px}',
  'table{width:100%;border-collapse:collapse}',
  'th,td{border-bottom:1px solid #eee2d3;padding:4px 6px;text-align:left;vertical-align:top}',
  'thead th{color:#74604f;font-weight:normal;border-bottom:1px solid #a48a75}',
  // 수량·금액 칸 너비를 고정해 문 표와 추가 항목 표의 칸을 맞춘다
  'th.num,td.num{text-align:right;white-space:nowrap;width:3em}',
  'th.num:last-child,td.num:last-child{width:7em}',
  // 이름 칸이 글자 단위까지 좁아지지 않게 남는 폭을 준다(body의 overflow-wrap:anywhere 때문)
  '.door th:first-child,.door td:first-child,.extra td:first-child{width:60%}',
  'tr.sum td{font-weight:bold;border-bottom:0}',
  '.totals{margin-top:12px;break-inside:avoid}',
  '.totals tr.sum td{border-top:2px solid #3b2b21;font-size:1.2em}',
  '.info{width:100%;border-collapse:collapse}',
  '.info th,.info td{border:0;padding:1px 0}',
  '.info th{width:7.5em;white-space:nowrap;color:#74604f;font-weight:normal;padding-right:6px}',
  '.foot,.note{margin-top:10px;color:#74604f}',
  '.note{font-size:.85em}',
  '.sign{margin-top:14px;border:1px dashed #a48a75;border-radius:8px;padding:8px 10px;break-inside:avoid}',
  '.sign img{max-width:220px;max-height:90px;display:block}',
  // 인쇄·PDF에서는 문 1개짜리 견적이 서명 칸까지 한 쪽에 들어오게 줄인다
  '@media print{figure{max-width:180px}th,td{padding-top:2px;padding-bottom:2px}.door,.extra,.totals{margin-top:8px}.head{margin:8px 0;padding-top:6px;padding-bottom:6px}.sign{margin-top:8px;padding-top:4px;padding-bottom:4px}.sign img{max-height:60px}.foot,.note{margin-top:6px}}',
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
  return `<section class="sign"><h3>고객 서명</h3><img src="${sig.imagePng}" alt="서명"><div>${line}</div></section>`
}

// 저장된 미서명 견적서 HTML 끝(</body></html> 직전)에 서명 칸을 넣는다. renderQuoteDoc에 signature를 준 결과와 같다.
export function attachSignature(html: string, signature: DocSignature): string {
  const END = '</body></html>'
  if (!html.endsWith(END)) throw new Error('quote doc: unexpected document ending')
  if (html.includes('<section class="sign">')) throw new Error('quote doc: already signed')
  return html.slice(0, -END.length) + signatureSection(signature) + END
}

const SWING_TEXT = { house: '90° 집안쪽 열림', hall: '90° 현관쪽 열림', both: '180° 양방향 열림' }

function figure(src: string | undefined, caption: string): string {
  if (src === undefined) return ''
  if (!DOC_IMAGE_PATTERN.test(src)) throw new PricingError('invalid_input', 'quote doc: invalid door image')
  return `<figure><img src="${src}" alt="${caption}"><figcaption>${caption}</figcaption></figure>`
}

export function renderQuoteDoc(data: QuoteDocData): string {
  const { quoteNo, date, supplier, customer, input, result } = data
  const mismatch = data.input.doors.length !== data.result.doors.length
    || data.input.doors.some((d, i) => d.label !== data.result.doors[i].label)
  if (mismatch) throw new PricingError('invalid_input', 'quote doc: input and result do not match')
  if (data.images !== undefined && data.images.length !== result.doors.length) {
    throw new PricingError('invalid_input', 'quote doc: images do not match doors')
  }
  let pictured = false

  const doors = result.doors.map((door, i) => {
    const ctx = input.doors[i].context
    const product = door.items[0]
    const openSide = input.doors[i].openSide
    const swing = input.doors[i].swing
    const side = (openSide ? ` · ${openSide === 'left' ? '좌열림' : '우열림'}` : '') + (swing ? ` · ${SWING_TEXT[swing]}` : '')
    const promoRows = door.promos.map(lineRow).join('')
    const figures = figure(data.images?.[i]?.view3d, '3D 미리보기') + figure(data.images?.[i]?.drawing, '디자인 도면')
    if (figures !== '') pictured = true
    return [
      `<section class="door"><h2>${esc(door.label)}</h2>`,
      `<div class="meta">${esc(product.name)} · ${esc(dims(ctx.widthMm, ctx.heightMm))}${side}</div>`,
      figures === '' ? '' : `<div class="figures">${figures}</div>`,
      '<table><thead><tr><th>항목</th><th class="num">수량</th><th class="num">금액</th></tr></thead><tbody>',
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
  // 부가세가 없는 견적(현금 결제)은 부가세에 대한 말을 하지 않는다
  const vat = result.vat > 0
  const headline = !vat ? won(result.total)
    : data.vatDisplay === 'inclusive' ? `${won(result.total)} (부가세 포함)` : `${won(result.supply)} + 부가세`

  const signature = data.signature ? signatureSection(data.signature) : ''

  return [
    '<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">',
    `<title>견적서 ${esc(quoteNo)}</title>`,
    `<style>${STYLE}</style></head><body>`,
    '<header class="top"><div><h1>견적서</h1>',
    `<div class="meta">견적 번호 ${esc(quoteNo)} · <span class="nw">날짜 ${esc(date)}</span></div></div>`,
    supplier.name ? `<div class="brand">${esc(supplier.name)}</div>` : '',
    '</header><div class="parties">',
    '<section class="card"><h3>받는 분</h3><table class="info"><tbody>',
    infoRows([
      ['고객', customer.name],
      ['연락처', customer.phone],
      ['현장 주소', customer.address],
    ]),
    '</tbody></table></section>',
    '<section class="card"><h3>공급자</h3><table class="info"><tbody>',
    infoRows([
      ['상호', supplier.name],
      ['대표자', supplier.owner],
      ['사업자등록번호', supplier.bizNo],
      ['주소', supplier.address],
      ['전화', supplier.phone],
    ]),
    '</tbody></table></section></div>',
    `<div class="head"><span>견적 금액</span><strong>${esc(headline)}</strong></div>`,
    doors,
    extraRows ? `<section class="extra"><h2>추가 항목</h2><table><tbody>${extraRows}</tbody></table></section>` : '',
    '<table class="totals"><tbody>',
    discountRow,
    vat ? `<tr><td>공급가</td><td></td><td class="num">${won(result.supply)}</td></tr>` : '',
    vat ? `<tr><td>부가세</td><td></td><td class="num">${won(result.vat)}</td></tr>` : '',
    `<tr class="sum"><td>합계</td><td></td><td class="num">${won(result.total)}</td></tr>`,
    '</tbody></table>',
    supplier.footer ? `<div class="foot">${esc(supplier.footer)}</div>` : '',
    pictured ? '<div class="note">3D 미리보기와 도면은 이해를 돕기 위한 그림입니다. 실제 제품의 색상·비율은 다를 수 있으며, 치수·사양·금액은 표의 내용을 따릅니다.</div>' : '',
    signature,
    '</body></html>',
  ].join('')
}
