// AS 이력 읽기·쓰기. 권한과 상담 상태는 DB(RLS·트리거)가 정한다.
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
  if (error) throw error
  return ((data ?? []) as { id: string; served_on: string; content: string }[]).map((r) => ({ id: r.id, servedOn: r.served_on, content: r.content }))
}

export async function addService(consultId: string, servedOn: string, content: string): Promise<void> {
  const { error } = await supabase.from('consult_services').insert({ consult_id: consultId, served_on: servedOn, content: content.trim() })
  if (error) throw error
}

export async function removeService(id: string): Promise<void> {
  const { data, error } = await supabase.from('consult_services').delete().eq('id', id).select('id')
  if (error) throw error
  // 권한이 없으면 오류 없이 0행이다
  if ((data ?? []).length === 0) throw new Error('forbidden')
}
