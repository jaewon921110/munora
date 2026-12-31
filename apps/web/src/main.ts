import '@fontsource/jua'
import { createPinia } from 'pinia'
import { createApp } from 'vue'
import { createWebHistory } from 'vue-router'
import App from './App.vue'
import { installBackButton } from './lib/backButton'
import { installErrorReport } from './lib/errorReport'
import { cleanShared } from './lib/platform'
import { createAppRouter } from './router'

const app = createApp(App)
app.use(createPinia())
const router = createAppRouter(createWebHistory())
app.use(router)
installErrorReport(app, router)
installBackButton()
app.mount('#app')
void cleanShared()
