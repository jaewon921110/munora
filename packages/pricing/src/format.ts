// 정수를 세 자리마다 쉼표로 묶는다(예 1234567 → '1,234,567'). Intl을 쓰지 않는다:
// Deno(Supabase Edge) 런타임에는 ICU가 없을 수 있어 toLocaleString('ko-KR')이 기대대로 동작하지 않는다.
// 패키지 내부용이며 index에서 내보내지 않는다. 입력은 정수로 가정한다.
export function groupDigits(n: number): string {
  const sign = n < 0 ? '-' : ''
  return sign + String(Math.abs(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
}
