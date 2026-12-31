// AS 이력 읽기·쓰기. 권한과 상담 상태는 DB(RLS·트리거)가 정한다.
import { ERROR_MESSAGES, messageFor } from '../messages'
import { supabase } from './supabase'

export interface Service {
  id: string
  servedOn: string
  content: string
}

export async function listServices(consultId: string): Promise<Service[]> {
  const { data, error } = await supabase
    .from('consult_services')
    .select('id, served_on, content')
    .eq('consult_id', consultId)
    .order('served_on', { ascending: false })
    .order('created_at', { ascending: false })
  if (error) throw new Error(messageFor(error))
  return ((data ?? []) as { id: string; served_on: string; content: string }[]).map((r) => ({ id: r.id, servedOn: r.served_on, content: r.content }))
}

export async function addService(consultId: string, servedOn: string, content: string): Promise<void> {
  const { error } = await supabase.from('consult_services').insert({ consult_id: consultId, served_on: servedOn, content: content.trim() })
  if (error) throw new Error(messageFor(error))
}

// 보존 기간이 지나 AS를 받지 않는 상담인지. 확인하지 못하면 던진다(모르는 채로 파일을 올리지 않는다)
export async function retentionClosed(consultId: string, signal: AbortSignal): Promise<boolean> {
  const { data, error } = await supabase.rpc('consult_retention_closed', { p_consult: consultId }).abortSignal(signal)
  if (error) throw error
  return data === true
}

export async function removeService(id: string): Promise<void> {
  const { data, error } = await supabase.from('consult_services').delete().eq('id', id).select('id')
  if (error) throw new Error(messageFor(error))
  // 권한이 없으면 오류 없이 0행이다
  if ((data ?? []).length === 0) throw new Error(ERROR_MESSAGES.forbidden)
}
