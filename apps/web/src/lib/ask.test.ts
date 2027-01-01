import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ask, dismissAsk, tell } from './ask'

// DOM 없이 돌린다. 창마다 만든 버튼을 모아 두고 눌러 본다.
interface Fake { textContent: string; clicks: (() => void)[] }
let made: Fake[] = []
const element = () => {
  const el = {
    textContent: '',
    clicks: [] as (() => void)[],
    appendChild: <T>(child: T) => child,
    setAttribute: () => {},
    addEventListener: (type: string, run: () => void) => { if (type === 'click') el.clicks.push(run) },
    showModal: () => {},
    close: () => {},
    remove: () => {},
  }
  made.push(el)
  return el
}
const shown = (text: string) => made.some((e) => e.textContent === text)
const press = (label: string) => made.filter((e) => e.textContent === label).at(-1)?.clicks[0]?.()

beforeEach(() => {
  dismissAsk()
  made = []
  vi.stubGlobal('document', { createElement: element, body: { appendChild: () => {} } })
})

describe('ask·tell', () => {
  it('늦게 온 알림은 묻는 창을 닫지 않고, 답한 뒤에 뜬다', async () => {
    const answer = ask('지울까요?')
    const told = tell('인쇄에 실패했습니다.')
    await Promise.resolve()
    expect(shown('인쇄에 실패했습니다.')).toBe(false)
    press('확인')
    expect(await answer).toBe(true)
    await vi.waitFor(() => expect(shown('인쇄에 실패했습니다.')).toBe(true))
    press('확인')
    await told
  })

  it('화면이 바뀌면 묻던 일은 취소다', async () => {
    const answer = ask('나갈까요?')
    dismissAsk()
    expect(await answer).toBe(false)
  })
})
