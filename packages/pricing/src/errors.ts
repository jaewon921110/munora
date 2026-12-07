export type PricingErrorCode =
  | 'invalid_doc'
  | 'unsupported_rule'
  | 'unknown_product'
  | 'unknown_option'
  | 'option_not_allowed'
  | 'too_many_options'
  | 'required_missing'
  | 'invalid_input'

// 엔진은 이 오류 하나만 던진다. 화면 문구는 code로 고른다(p1c).
export class PricingError extends Error {
  readonly code: PricingErrorCode
  readonly detail?: string

  constructor(code: PricingErrorCode, detail?: string) {
    super(detail ? `${code}: ${detail}` : code)
    this.name = 'PricingError'
    this.code = code
    this.detail = detail
  }
}
