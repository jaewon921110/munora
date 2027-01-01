import '@fontsource/jua'
import { createPinia } from 'pinia'
import { createApp } from 'vue'
import { createWebHistory } from 'vue-router'
import App from './App.vue'
import { dismissAsk } from './lib/ask'
import { installBackButton } from './lib/backButton'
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
app.mount('#app')
void cleanShared()
