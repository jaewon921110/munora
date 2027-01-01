import { defineStore } from 'pinia'
import { computed, ref, watch } from 'vue'
import { within } from '../lib/connection'
import { isValidBizNo, isValidPhone } from '../lib/format'
import { supabase } from '../lib/supabase'
import { messageFor, UI } from '../messages'
import { useSession } from './session'

export interface CompanyForm {
  name: string
  owner_name: string
  biz_no: string
  address: string
  phone: string
  footer: string
  // 승인 링크 유효기간(일). 1~90 정수만 저장한다.
  approval_valid_days: number
}

const EMPTY: CompanyForm = { name: '', owner_name: '', biz_no: '', address: '', phone: '', footer: '', approval_valid_days: 30 }
const COLS = 'name, owner_name, biz_no, address, phone, footer, approval_valid_days'
const FIELD_KEYS = Object.keys(EMPTY) as (keyof CompanyForm)[]

// 유효기간 칸 검사: 1~90 사이의 정수만 맞다. 빈 칸(''), 소수, 범위 밖은 틀리다.
export function isValidApprovalDays(v: unknown): boolean {
  return typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 90
}

export const useCompany = defineStore('company', () => {
  const session = useSession()
  const form = ref<CompanyForm>({ ...EMPTY })
  // 서버에서 마지막으로 읽었거나 쓴 값. 입력칸과 다르면 바뀐 것이다.
  const base = ref<CompanyForm>({ ...EMPTY })
  // 업체 행이 있는지. 없을 때만 저장이 insert로 간다.
  const exists = ref(false)
  // 이 사용자·업체의 행을 성공적으로 읽었는지. 읽지 못했으면 저장하지 않는다(빈 칸으로 덮어쓰기 방지).
  const loaded = ref(false)
  const busy = ref(false)
  const error = ref('')
  // 사용자나 업체가 바뀔 때마다 올라간다. 바뀌기 전에 시작한 작업은 화면 상태를 건드리지 못한다.
  let epoch = 0
  // 마지막으로 본 업체. 일시적인 undefined는 업체 변경이 아니므로 무시한다(pricing 스토어와 같다).
  let tenantSeen: string | null = session.membership?.tenantId ?? null

  const dirty = computed(() => FIELD_KEYS.some((k) => form.value[k] !== base.value[k]))
  // 중지 업체나 설정 권한이 없으면 읽기 전용이다. 진짜 차단은 서버다.
  const readonly = computed(() => {
    const me = session.membership
    return me === null || !me.can.settings || me.suspended
  })

  function reset(): void {
    epoch += 1
    form.value = { ...EMPTY }
    base.value = { ...EMPTY }
    exists.value = false
    loaded.value = false
    busy.value = false
    error.value = ''
  }

  watch(
    () => session.user?.id,
    () => {
      tenantSeen = null
      reset()
    },
    { flush: 'sync' },
  )

  watch(
    () => session.membership?.tenantId,
    (tenant) => {
      if (tenant === undefined) return
      if (tenantSeen !== null && tenant !== tenantSeen) reset()
      tenantSeen = tenant
    },
    { flush: 'sync' },
  )

  // 업체 행을 읽어 입력칸과 기준값에 채운다. 행이 없으면 빈 칸으로 둔다.
  async function load(keepShown = false): Promise<void> {
    const mine = epoch
    busy.value = true
    if (!keepShown) loaded.value = false
    error.value = ''
    try {
      // 응답이 없으면 끊긴 것으로 본다. 서명 화면이 이 읽기가 끝나기를 기다리며 잠긴다.
      const res = await within(supabase.from('tenant_profiles').select(COLS).maybeSingle())
      if (res.error) throw res.error
      if (mine !== epoch) return
      const row = res.data as CompanyForm | null
      const next = { ...EMPTY, ...(row ?? {}) }
      exists.value = row !== null
      form.value = { ...next }
      base.value = { ...next }
      loaded.value = true
    } catch (e) {
      if (mine === epoch) error.value = messageFor(e)
    } finally {
      if (mine === epoch) busy.value = false
    }
  }

  // 바꾼 칸만 보낸다. 폼 전체를 보내면 다른 사람이 고친 칸을 옛 값으로 되돌린다.
  // 바꾼 칸이 내가 읽은 값 그대로일 때만 쓴다. 그 사이 다른 곳에서 같은 칸을 고쳤으면 'changed'.
  async function writeRow(values: CompanyForm, tenantId: string, mine: number): Promise<'written' | 'changed'> {
    const keys = FIELD_KEYS.filter((k) => values[k] !== base.value[k])
    if (keys.length === 0) return 'written'
    let query = supabase.from('tenant_profiles').update(Object.fromEntries(keys.map((k) => [k, values[k]]))).eq('tenant_id', tenantId)
    for (const k of keys) query = query.eq(k, base.value[k])
    const res = await query.select('tenant_id')
    if (res.error) throw res.error
    if (((res.data ?? []) as unknown[]).length > 0) return 'written'
    // 0행: 응답만 잃은 내 저장인지, 누가 고쳤는지, 권한·행이 없는지 다시 읽어 가른다
    const read = await supabase.from('tenant_profiles').select(COLS).maybeSingle()
    if (read.error) throw read.error
    const row = read.data as CompanyForm | null
    if (row !== null && keys.every((k) => row[k] === values[k])) return 'written'
    if (row === null || keys.every((k) => row[k] === base.value[k])) throw Object.assign(new Error('not_found'), { code: 'not_found' })
    // 기준값을 새로 읽은 값으로 바꾼다. 입력한 칸은 남기고 손대지 않은 칸만 새 값을 보인다.
    if (mine === epoch) {
      const next = { ...EMPTY, ...row }
      form.value = { ...next, ...Object.fromEntries(keys.map((k) => [k, values[k]])) }
      base.value = next
      exists.value = true
    }
    return 'changed'
  }

  // 행이 없으면 insert하고, 다른 탭이 먼저 만들어 23505가 나면 같은 값으로 update한다(pricing의 saveSettings와 같다).
  // 실패하면 입력값은 그대로 두고 오류만 알린다.
  async function save(): Promise<boolean> {
    const tenantId = session.membership?.tenantId
    if (readonly.value || busy.value || !tenantId) return false
    // 불러오지 못했거나 불러오는 중이면 쓰지 않는다. 빈 칸이 실제 정보를 덮어쓰지 않게 한다.
    if (!loaded.value) {
      error.value = UI.company.notLoaded
      return false
    }
    // 유효기간이 맞지 않으면 아무것도 쓰지 않는다(입력 칸은 그대로 둔다)
    if (!isValidApprovalDays(form.value.approval_valid_days)) {
      error.value = UI.company.validDays
      return false
    }
    // 바꾼 값만 검사한다. 예전에 저장한 값 때문에 다른 칸 저장이 막히지 않게 한다.
    if (form.value.biz_no !== base.value.biz_no && !isValidBizNo(form.value.biz_no)) {
      error.value = UI.common.bizNoInvalid
      return false
    }
    if (form.value.phone !== base.value.phone && !isValidPhone(form.value.phone)) {
      error.value = UI.common.phoneInvalid
      return false
    }
    const mine = epoch
    const values = { ...form.value }
    busy.value = true
    error.value = ''
    try {
      let written: 'written' | 'changed' = 'written'
      if (exists.value) {
        written = await writeRow(values, tenantId, mine)
      } else {
        const { error: insertError } = await supabase.from('tenant_profiles').insert(values)
        if (insertError) {
          if (insertError.code !== '23505') throw insertError
          written = await writeRow(values, tenantId, mine)
        }
      }
      if (written === 'changed') {
        if (mine === epoch) error.value = UI.company.changed
        return false
      }
      if (mine === epoch) {
        exists.value = true
        base.value = values
      }
      return true
    } catch (e) {
      if (mine === epoch) error.value = messageFor(e)
      return false
    } finally {
      if (mine === epoch) busy.value = false
    }
  }

  return { form, dirty, busy, error, loaded, readonly, load, save }
})
