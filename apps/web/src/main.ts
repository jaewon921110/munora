import '@fontsource/jua'
import { createPinia } from 'pinia'
import { createApp } from 'vue'
import { createWebHistory } from 'vue-router'
import App from './App.vue'
import { dismissAsk } from './lib/ask'
import { installBackButton } from './lib/backButton'
import { upgradeDrafts } from './lib/draftBackend'
import { installErrorReport } from './lib/errorReport'
import { cleanShared } from './lib/platform'
import { createAppRouter } from './router'

const app = createApp(App)
app.use(createPinia())
const router = createAppRouter(createWebHistory())
app.use(router)
// 화면이 바뀌면 열린 확인 창을 닫는다. 취소된 이동은 새 이동의 창을 닫지 않게 뺀다.
router.afterEach((_to, _from, failure) => {
  if (!failure) dismissAsk()
})
installErrorReport(app, router)
installBackButton()
// 3초가 지나도 저장소를 못 올리면 예전 화면 탭이 붙들고 있는 것이다
const waiting = setTimeout(() => {
  const notice = document.createElement('p')
  notice.setAttribute('role', 'status')
  notice.style.padding = '24px'
  notice.textContent = '이전 화면이 열린 다른 탭을 닫아 주세요. 닫으면 바로 시작합니다.'
  document.querySelector('#app')?.replaceChildren(notice)
}, 3000)
void upgradeDrafts().then(() => {
  clearTimeout(waiting)
  app.mount('#app')
})
void cleanShared()
