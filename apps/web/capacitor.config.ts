import type { CapacitorConfig } from '@capacitor/cli'

const config: CapacitorConfig = {
  appId: 'com.munora.app',
  appName: 'MUNORA',
  webDir: 'dist',
  // 앱은 밝은 화면뿐이라 상태 표시줄 아이콘을 항상 어둡게 둔다
  plugins: {
    SystemBars: { style: 'LIGHT' },
    // 앱을 보고 있을 때 온 일정 알림도 띄운다
    PushNotifications: { presentationOptions: ['alert', 'sound'] },
  },
}

export default config
