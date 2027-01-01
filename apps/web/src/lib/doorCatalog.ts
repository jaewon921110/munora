import { ref } from 'vue'
import type { DoorCatalog } from './doorLook'
import { supabase } from './supabase'

// 옵션이 문의 어느 모양인지. 미리보기가 읽고, 문 카드가 아치 선택을 확인할 때 같이 쓴다
export const doorCatalog = ref<DoorCatalog | null>(null)

export async function readDoorCatalog(): Promise<void> {
  const { data } = await supabase.rpc('composite_catalog')
  if (data) doorCatalog.value = data as DoorCatalog
}
