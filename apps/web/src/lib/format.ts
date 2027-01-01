// 전화번호·사업자등록번호에 "-"를 넣고 형식을 검사한다.

// 숫자·공백·"-"만 있을 때만 손댄다. "+82…"나 "(아내)" 같은 글은 그대로 둔다.
const plain = (raw: string): string | null => (/[^\d\s-]/.test(raw) ? null : raw.replace(/\D/g, ''))

export function formatPhone(raw: string): string {
  const d = plain(raw)
  if (d === null) return raw
  if (/^1[5-9]/.test(d)) return d.length > 8 ? raw : [d.slice(0, 4), d.slice(4)].filter(Boolean).join('-')
  if (d !== '' && !d.startsWith('0')) return raw
  const head = d.startsWith('02') ? 2 : d.startsWith('050') ? 4 : 3
  const rest = d.slice(head)
  if (rest.length > 8) return raw
  // 휴대폰(010·070)과 안심번호(050x)는 가운데가 늘 네 자리다. 나머지는 여덟 자리가 찼을 때만 네 자리다.
  const mid = /^(010|070|050)/.test(d) || rest.length === 8 ? 4 : 3
  return [d.slice(0, head), rest.slice(0, mid), rest.slice(mid)].filter(Boolean).join('-')
}

export function formatBizNo(raw: string): string {
  const d = plain(raw)
  if (d === null || d.length > 10) return raw
  return [d.slice(0, 3), d.slice(3, 5), d.slice(5)].filter(Boolean).join('-')
}

// 국세청 검증 숫자: 앞 아홉 자리에 가중치를 곱해 더하고, 아홉째 자리×5의 십의 자리를 더한다.
// 'YYYY-MM-DD'를 목록의 수정일과 같은 모양으로
export const dotDate = (date: string) => date.replaceAll('-', '.')

export function isValidBizNo(value: string): boolean {
  if (value.trim() === '') return true
  const d = value.replace(/[\s-]/g, '')
  if (!/^\d{10}$/.test(d) || d === '0000000000') return false
  const n = [...d].map(Number)
  const sum = [1, 3, 7, 1, 3, 7, 1, 3, 5].reduce((s, w, i) => s + w * (n[i] ?? 0), Math.floor(((n[8] ?? 0) * 5) / 10))
  return (10 - (sum % 10)) % 10 === n[9]
}

export function isValidPhone(value: string): boolean {
  const v = value.trim()
  if (v === '') return true
  const digits = v.replace(/\D/g, '').length
  return /^\+?[\d\s()-]+$/.test(v) && digits >= 8 && digits <= 15
}

export const isValidEmail = (value: string): boolean => value.trim() === '' || /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/.test(value.trim())

// input 이벤트에서 "-"를 넣고 커서를 같은 숫자 뒤에 둔다. 돌려주는 값이 화면에 보이는 값이다.
export function typed(event: Event, format: (raw: string) => string): string {
  const input = event.target as HTMLInputElement
  const raw = input.value
  const shown = format(raw)
  if (shown === raw) return raw
  const before = raw.slice(0, input.selectionStart ?? raw.length).replace(/\D/g, '').length
  input.value = shown
  let at = 0
  for (let seen = 0; at < shown.length && seen < before; at++) if (/\d/.test(shown.charAt(at))) seen++
  input.setSelectionRange?.(at, at)
  return shown
}

// Delete 바로 뒤의 "-"가 지워도 다시 붙는 것이면 커서를 넘긴다. 아니면 제자리에 멈춘다(keydown에 건다).
export function skipDash(event: KeyboardEvent, format: (raw: string) => string): void {
  const input = event.target as HTMLInputElement
  const { value, selectionStart: at, selectionEnd } = input
  if (event.key !== 'Delete' || at === null || at !== selectionEnd || value.charAt(at) !== '-') return
  if (format(value.slice(0, at) + value.slice(at + 1)) === value) input.setSelectionRange(at + 1, at + 1)
}
