import { describe, expect, it, vi } from 'vitest'
import { onBack } from './backButton'

function run(dialogs: unknown[], canGoBack: boolean) {
  const back = vi.fn()
  const minimize = vi.fn()
  onBack(canGoBack, { querySelectorAll: () => dialogs } as unknown as Document, back, minimize)
  return { back, minimize }
}
const dialog = (allow: boolean) => ({ dispatchEvent: vi.fn(() => allow), close: vi.fn() })

describe('onBack', () => {
  it('맨 위 창만 닫고 화면은 그대로 둔다', () => {
    const under = dialog(true)
    const top = dialog(true)
    const { back } = run([under, top], true)
    expect(top.close).toHaveBeenCalled()
    expect(under.close).not.toHaveBeenCalled()
    expect(back).not.toHaveBeenCalled()
  })

  it('cancel을 막은 창은 닫지 않는다', () => {
    const d = dialog(false)
    run([d], true)
    expect(d.close).not.toHaveBeenCalled()
  })

  it('창이 없으면 뒤로, 갈 곳이 없으면 내린다', () => {
    expect(run([], true).back).toHaveBeenCalled()
    expect(run([], false).minimize).toHaveBeenCalled()
  })
})
