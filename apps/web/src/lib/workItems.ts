import { ref } from 'vue'
import { supabase } from './supabase'

// 작업비 칸에 저장하지 않은 값이 있다(완료를 취소하면 그 칸이 없어진다)
export const unsavedFees = ref(false)

// 작업 항목(0050). 사장·관리자는 전부, 나머지 구성원은 고객 청구 항목만 읽는다(RLS).
export interface WorkItem {
  id: string
  name: string
  amount: number
  unit: 'door' | 'site'
  work: 'measure' | 'install'
  billed: boolean
  // 문 종류(상품 id)마다 다른 문당 작업비. 없는 종류는 amount
  doorAmounts: Record<string, number>
}

export async function listDoorKinds(): Promise<{ id: string; name: string }[]> {
  const { data, error } = await supabase.from('products').select('id, name').eq('hidden', false).order('sort_order').order('name')
  if (error) throw error
  return data
}

const row = ({ doorAmounts, ...v }: Omit<WorkItem, 'id'>) => ({ ...v, door_amounts: doorAmounts })

export async function listWorkItems(): Promise<WorkItem[]> {
  const { data, error } = await supabase.from('work_items').select('id, name, amount, unit, work, billed, doorAmounts:door_amounts')
    .is('deleted_at', null).order('work').order('name')
  if (error) throw error
  return data as WorkItem[]
}

// was: 고치기 시작할 때의 내용. 그대로일 때만 쓴다(다른 관리자의 변경을 덮지 않게)
async function writeWorkItem(was: WorkItem, values: object): Promise<void> {
  const { id, name, amount, unit, work, billed } = was
  const { data, error } = await supabase.from('work_items').update(values)
    .match({ id, name, amount, unit, work, billed }).eq('door_amounts', JSON.stringify(was.doorAmounts))
    .is('deleted_at', null).select('id')
  if (error) throw error
  // 0행: 그 사이 바뀌었거나 지워졌거나 권한이 없어졌다
  if (data.length === 0) throw Object.assign(new Error('conflict'), { code: 'conflict' })
}

export async function saveWorkItem(was: WorkItem | null, values: Omit<WorkItem, 'id'>): Promise<void> {
  if (was !== null) return writeWorkItem(was, row(values))
  const { error } = await supabase.from('work_items').insert(row(values))
  if (error) throw error
}

// 지워도 행은 남는다(서명한 견적의 청구 줄이 가리킨다)
export async function removeWorkItem(was: WorkItem): Promise<void> {
  await writeWorkItem(was, { deleted_at: new Date().toISOString() })
}

// 완료한 현장의 작업비(사장·관리자). 금액은 마감한 달이 아니면 고칠 수 있다.
export interface ConsultFee {
  item: string
  name: string
  work: WorkItem['work']
  amount: number
  // 이 줄의 버전
  rev: string
  // 마감한 달
  locked: boolean
}

export async function listConsultFees(consultId: string): Promise<ConsultFee[]> {
  const { data, error } = await supabase.rpc('consult_fees', { p_consult: consultId })
  if (error) throw error
  return data as ConsultFee[]
}

export async function setConsultFee(consultId: string, item: string, amount: number, rev: string): Promise<void> {
  const { error } = await supabase.rpc('consult_fee_set', { p_consult: consultId, p_item: item, p_amount: amount, p_rev: rev })
  if (error) throw error
}
