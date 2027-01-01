import type { CapacitorConfig } from '@capacitor/cli'

const config: CapacitorConfig = {
  appId: 'com.munora.app',
  appName: 'MUNORA',
  webDir: 'dist',
  // 앱은 밝은 화면뿐이라 상태 표시줄 아이콘을 항상 어둡게 둔다
  plugins: { SystemBars: { style: 'LIGHT' } },
}

export default config
