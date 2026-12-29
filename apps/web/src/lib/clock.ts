import { ref } from 'vue'

// '오늘'과 링크 기한 판정에 쓰는 시각. 앱을 다시 볼 때 새로 잡는다(어제 켜 둔 화면이 어제로 남지 않게).
export const clock = ref(new Date())
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') clock.value = new Date()
  })
}
