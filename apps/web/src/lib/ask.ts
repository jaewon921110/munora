// 앱 모양의 확인·알림 창. window.confirm·alert 대신 쓴다(기본 창은 앱과 모양이 다르고 버튼이 영어일 수 있다).
import { UI } from '../messages'

let close: ((ok: boolean) => void) | null = null
let shown: Promise<boolean> = Promise.resolve(false)

// 열린 창을 '취소'로 닫는다. 화면이 바뀌면 묻던 일은 더는 맞지 않는다.
export function dismissAsk(): boolean {
  const open = close !== null
  close?.(false)
  return open
}

function show(message: string, choice: boolean): Promise<boolean> {
  dismissAsk()
  shown = new Promise((resolve) => {
    const dialog = document.createElement('dialog')
    dialog.className = 'ask-dialog'
    dialog.setAttribute('role', 'alertdialog')
    dialog.setAttribute('aria-labelledby', 'ask-message')
    const mark = dialog.appendChild(document.createElement('img'))
    mark.src = '/munora-symbol.svg'
    mark.alt = ''
    const text = dialog.appendChild(document.createElement('p'))
    text.id = 'ask-message'
    text.textContent = message
    const row = dialog.appendChild(document.createElement('div'))
    const done = (ok: boolean) => {
      close = null
      dialog.close()
      dialog.remove()
      resolve(ok)
    }
    const button = (label: string, kind: string, ok: boolean) => {
      const b = row.appendChild(document.createElement('button'))
      b.type = 'button'
      b.className = kind
      b.textContent = label
      b.addEventListener('click', () => done(ok))
    }
    if (choice) button(UI.common.cancel, 'secondary', false)
    button(UI.common.ok, 'primary', true)
    // Esc와 안드로이드 뒤로 가기(lib/backButton)는 cancel 이벤트로 온다
    dialog.addEventListener('cancel', (e) => {
      e.preventDefault()
      done(false)
    })
    close = done
    document.body.appendChild(dialog)
    dialog.showModal()
  })
  return shown
}

export const ask = (message: string): Promise<boolean> => show(message, true)

export async function tell(message: string): Promise<void> {
  // 늦게 도착한 알림이 묻고 있는 창을 닫지 않게, 열린 창이 닫힌 뒤에 띄운다
  while (close !== null) await shown
  await show(message, false)
}
