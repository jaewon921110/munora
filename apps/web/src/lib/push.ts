// 일정 알림. 기기 등록은 앱에만 있고, google-services.json 없이 만든 빌드에서는 켜지 않는다(등록을 부르면 앱이 죽는다).
import { PushNotifications } from '@capacitor/push-notifications'
import { isApp } from './platform'
import { supabase } from './supabase'

const enabled = isApp && import.meta.env.VITE_PUSH === '1'
// 서버에 올린 기기 토큰. 앱을 다시 켜 등록 이벤트가 오기 전에도 지울 수 있게 남긴다
const KEY = 'munora.pushToken'
// 로그아웃·세션 종료마다 올라간다. 그 전에 시작한 등록은 버린다
let generation = 0
// 끝내지 못한 등록이나 해제. 연결이 돌아오면 다시 한다
let redo: (() => Promise<void>) | null = null
// 등록과 해제는 부른 순서대로 한다. 늦게 끝난 저장이 지운 등록을 되살리지 않고, 앞 계정의 해제가 새 등록을 지우지 않는다
let queue: Promise<unknown> = Promise.resolve()
function inOrder(task: () => Promise<void>): Promise<void> {
  const next = queue.then(task)
  queue = next.catch(() => {})
  return next
}

// 로그인한 뒤에 부른다. open은 알림을 눌렀을 때.
export async function startPush(open: () => void): Promise<void> {
  if (!enabled) return
  const mine = ++generation
  redo = null
  const failed = () => {
    if (mine === generation) redo = () => startPush(open)
  }
  try {
    await inOrder(async () => {
      if (mine !== generation) return
      await PushNotifications.removeAllListeners()
      await PushNotifications.addListener('registration', ({ value }) => inOrder(async () => {
        if (mine !== generation) return
        try {
          localStorage.setItem(KEY, value)
        } catch {
          // 못 남겨도 등록은 한다. 로그아웃하면 세션이 끝나 서버가 이 등록을 쓰지 않는다
        }
        try {
          const { error } = await supabase.rpc('push_token_save', { p_token: value })
          if (!error) return
          console.error(`push_token_save: ${error.code}`)
        } catch {
          // 아래에서 다시 할 일로 남긴다
        }
        failed()
      }))
      await PushNotifications.addListener('registrationError', failed)
      await PushNotifications.addListener('pushNotificationActionPerformed', open)
    })
    // 권한 창은 대기열 밖에서 기다린다(로그아웃이 막히지 않게)
    let { receive } = await PushNotifications.checkPermissions()
    if (receive === 'prompt' || receive === 'prompt-with-rationale') ({ receive } = await PushNotifications.requestPermissions())
    if (receive !== 'granted') return
    await inOrder(async () => {
      if (mine === generation) await PushNotifications.register()
    })
  } catch (error) {
    failed()
    throw error
  }
}

// 로그아웃 전과 세션이 끝난 뒤에 부른다. 기기 토큰을 버리고, 서버의 등록도 지운다
// (서버에서 못 지워도 세션이 끝난 등록에는 보내지 않는다). 어느 단계가 실패해도 나머지는 하고 로그아웃은 막지 않는다. 기기 토큰을 못 버렸으면 남겨 두고 다시 한다.
export async function stopPush(): Promise<void> {
  if (!enabled) return
  const mine = ++generation
  redo = null
  await inOrder(async () => {
    const attempt = async (step: () => unknown) => {
      try {
        await step()
      } catch {
        // 위의 설명대로
      }
    }
    await attempt(() => PushNotifications.removeAllListeners())
    let token: string | null = null
    await attempt(() => (token = localStorage.getItem(KEY)))
    // 서버를 먼저 지운다(끊겼으면 바로 실패한다). 남겨 둔 토큰이 없어도(옛 판에서 등록한 기기) 기기의 토큰은 버린다
    await attempt(async () => {
      if (token === null) return
      const { error } = await supabase.rpc('push_token_drop', { p_token: token })
      if (error) console.error(`push_token_drop: ${error.code}`)
    })
    try {
      await PushNotifications.unregister()
    } catch {
      if (mine === generation) redo = stopPush
      return
    }
    await attempt(() => localStorage.removeItem(KEY))
  })
}

// 연결이 돌아오거나 앱을 다시 볼 때 부른다. 끝내지 못한 것이 없으면 아무것도 하지 않는다
export async function retryPush(): Promise<void> {
  await redo?.().catch(() => {})
}

// 남은 일정 알림을 보내라고 알린다. 저장·취소한 뒤, 앱을 켜거나 다시 볼 때, 연결이 돌아올 때 부른다(그 밖에는 서버가 5분마다 보낸다).
// 받는 사람과 내용은 서버가 저장할 때 정했다. 웹에서 불러도 보내고, 실패해도 저장 결과에 영향이 없다.
export function flushNotices(): void {
  void (async () => supabase.functions.invoke('push-schedule', { body: {} }))().catch(() => {})
}
