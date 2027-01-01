// 일정 알림. 기기 등록은 앱에만 있고, google-services.json 없이 만든 빌드에서는 켜지 않는다(등록을 부르면 앱이 죽는다).
import { PushNotifications } from '@capacitor/push-notifications'
import { isApp } from './platform'
import { supabase } from './supabase'

const enabled = isApp && import.meta.env.VITE_PUSH === '1'
let token: string | null = null

// 로그인한 뒤에 부른다. open은 알림을 눌렀을 때.
export async function startPush(open: () => void): Promise<void> {
  if (!enabled) return
  await PushNotifications.removeAllListeners()
  await PushNotifications.addListener('registration', async ({ value }) => {
    token = value
    await supabase.rpc('push_token_save', { p_token: value })
  })
  await PushNotifications.addListener('pushNotificationActionPerformed', open)
  let { receive } = await PushNotifications.checkPermissions()
  if (receive === 'prompt' || receive === 'prompt-with-rationale') ({ receive } = await PushNotifications.requestPermissions())
  if (receive === 'granted') await PushNotifications.register()
}

// 로그아웃 전에 부른다(서버에서 지우려면 로그인이 필요하다). 실패해도 로그아웃은 막지 않는다.
export async function stopPush(): Promise<void> {
  if (!enabled) return
  try {
    if (token !== null) await supabase.rpc('push_token_drop', { p_token: token })
    await PushNotifications.unregister()
  } catch {
    // 남은 토큰은 다음 로그인 때 새 사람의 것이 된다
  }
  token = null
}

// 일정을 저장·취소한 뒤 담당자에게 알린다. 웹에서 고쳐도 보낸다. 알림 실패는 저장 결과에 영향이 없다.
export function notifySchedule(scheduleId: string, removed: string[]): void {
  void (async () => supabase.functions.invoke('push-schedule', { body: { scheduleId, removed } }))().catch(() => {})
}
