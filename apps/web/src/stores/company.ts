import { defineStore } from 'pinia'
import { computed, ref, watch } from 'vue'
import { supabase } from '../lib/supabase'
import { messageFor } from '../messages'
import { useSession } from './session'

export interface CompanyForm {
  name: string
  owner_name: string
  biz_no: string
  address: string
  phone: string
  footer: string
}

const EMPTY: CompanyForm = { name: '', owner_name: '', biz_no: '', address: '', phone: '', footer: '' }
const COLS = 'name, owner_name, biz_no, address, phone, footer'
const FIELD_KEYS = Object.keys(EMPTY) as (keyof CompanyForm)[]

export const useCompany = defineStore('company', () => {
  const session = useSession()
  const form = ref<CompanyForm>({ ...EMPTY })
  // 서버에서 마지막으로 읽었거나 쓴 값. 입력칸과 다르면 바뀐 것이다.
  const base = ref<CompanyForm>({ ...EMPTY })
  // 업체 행이 있는지. 없을 때만 저장이 insert로 간다.
  const exists = ref(false)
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
  async function load(): Promise<void> {
    const mine = epoch
    busy.value = true
    error.value = ''
    try {
      const res = await supabase.from('tenant_profiles').select(COLS).maybeSingle()
      if (res.error) throw res.error
      if (mine !== epoch) return
      const row = res.data as CompanyForm | null
      const next = { ...EMPTY, ...(row ?? {}) }
      exists.value = row !== null
      form.value = { ...next }
      base.value = { ...next }
    } catch (e) {
      if (mine === epoch) error.value = messageFor(e)
    } finally {
      if (mine === epoch) busy.value = false
    }
  }

  async function writeRow(values: CompanyForm, tenantId: string): Promise<void> {
    const { error: updateError } = await supabase.from('tenant_profiles').update(values).eq('tenant_id', tenantId)
    if (updateError) throw updateError
  }

  // 행이 없으면 insert하고, 다른 탭이 먼저 만들어 23505가 나면 같은 값으로 update한다(pricing의 saveSettings와 같다).
  // 실패하면 입력값은 그대로 두고 오류만 알린다.
  async function save(): Promise<boolean> {
    const tenantId = session.membership?.tenantId
    if (readonly.value || busy.value || !tenantId) return false
    const mine = epoch
    const values = { ...form.value }
    busy.value = true
    error.value = ''
    try {
      if (exists.value) {
        await writeRow(values, tenantId)
      } else {
        const { error: insertError } = await supabase.from('tenant_profiles').insert(values)
        if (insertError) {
          if (insertError.code !== '23505') throw insertError
          await writeRow(values, tenantId)
        }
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

  return { form, dirty, busy, error, readonly, load, save }
})
