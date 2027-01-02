import { expect, test } from '@playwright/test'
import { addMember, prepareOwner } from './support/api.ts'
import { drawSignature } from './support/signature.ts'
import { addDoor, answer, expectQuoteSaved, newConsult, newQuoteWithDoor, signIn } from './support/ui.ts'

test('작업 항목 → 견적 청구 → 시공자 필수 완료 → 현장 작업비 → 팀별·개인별 실적', async ({ page, browser }) => {
  const owner = await prepareOwner()
  const staff = await addMember(owner, 'staff', 'E2E 시공')
  const counselor = await addMember(owner, 'counselor', 'E2E 영업')
  await signIn(page, owner)

  // 1. 작업 항목 등록
  await page.getByRole('link', { name: '더보기', exact: true }).click()
  await page.getByRole('link', { name: '작업 항목', exact: true }).click()
  const add = async (name: string, amount: string, unit: string, billed: boolean) => {
    await page.getByLabel('항목 이름').fill(name)
    await page.getByLabel('금액(원)').fill(amount)
    await page.getByLabel('단위').selectOption({ label: unit })
    await page.getByLabel('작업', { exact: true }).selectOption({ label: '시공' })
    await page.getByLabel('고객에게 청구').setChecked(billed)
    await page.getByRole('button', { name: '저장', exact: true }).click()
    await expect(page.getByRole('button', { name: `${name} 삭제`, exact: true })).toBeVisible()
  }
  await add('철거비', '50000', '문당', true)
  await add('시공비', '100001', '현장당', false)
  // 다른 관리자가 먼저 바꾼 항목은 덮어쓰지 않고 지금 값을 보인다
  const tmp = '임시(1, "a")'
  await add(tmp, '1', '현장당', false)
  await page.getByRole('button', { name: `${tmp} 수정`, exact: true }).click()
  await page.getByLabel('금액(원)').fill('3')
  await owner.patch(`/rest/v1/work_items?name=eq.${encodeURIComponent(tmp)}`, { amount: 2 })
  await page.getByRole('button', { name: '저장', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('다른 사람이 먼저 고쳤습니다')
  await expect(page.getByLabel('금액(원)')).toHaveValue('2')
  await page.getByLabel('금액(원)').fill('4')
  await page.getByRole('button', { name: '저장', exact: true }).click()
  await expect(page.getByRole('listitem').filter({ hasText: tmp })).toContainText('4원')
  await page.getByRole('button', { name: `${tmp} 삭제`, exact: true }).click()
  await answer(page)
  await expect(page.getByRole('button', { name: `${tmp} 삭제`, exact: true })).toHaveCount(0)

  // 문당 항목은 문 종류마다 금액을 따로 둔다. 다시 열면 그대로 보이고, 고치고 지울 수 있다.
  await page.getByLabel('항목 이름').fill('문별 시공')
  await page.getByLabel('금액(원)').fill('1000')
  await page.getByLabel('단위').selectOption({ label: '문당' })
  const kinds = page.getByRole('group', { name: '문 종류별 금액' })
  await kinds.getByRole('textbox').first().fill('70000')
  await page.getByRole('button', { name: '저장', exact: true }).click()
  await expect(page.getByRole('listitem').filter({ hasText: '문별 시공' })).toContainText('문 종류별 금액')
  await page.reload()
  await page.getByRole('button', { name: '문별 시공 수정', exact: true }).click()
  await expect(kinds.getByRole('textbox').first()).toHaveValue('70000')
  await kinds.getByRole('textbox').first().fill('80000')
  await page.getByRole('button', { name: '저장', exact: true }).click()
  await expect(page.getByRole('heading', { name: '새 항목', exact: true })).toBeVisible()
  await page.getByRole('button', { name: '문별 시공 수정', exact: true }).click()
  await expect(kinds.getByRole('textbox').first()).toHaveValue('80000')
  await page.getByRole('button', { name: '문별 시공 삭제', exact: true }).click()
  await answer(page)
  await expect(page.getByRole('button', { name: '문별 시공 삭제', exact: true })).toHaveCount(0)

  // 옵션 이미지: 가격 설정에서 붙이면 견적에서 고른 옵션 옆에만 보인다
  const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
  await page.goto('/settings/pricing')
  await page.getByRole('tab', { name: '옵션', exact: true }).click()
  await page.getByLabel('E2E 고급 마감 이미지', { exact: true }).setInputFiles([{ name: 'a.png', mimeType: 'image/png', buffer: PNG }])
  await expect(page.getByRole('img', { name: 'E2E 고급 마감 이미지', exact: true })).toBeVisible()

  // 2. 상담 담당은 로그인한 사람으로 고정
  await page.goto('/consults')
  await page.getByRole('button', { name: '새 상담', exact: true }).click()
  await expect(page.getByLabel('담당', { exact: true })).toBeDisabled()
  await expect(page.getByLabel('담당', { exact: true })).toHaveValue(owner.userId)
  await page.getByRole('button', { name: '취소', exact: true }).click()
  const consultId = await newConsult(page, '작업비고객')

  // 3. 청구 항목은 문당이라 문 수를 따라간다
  await newQuoteWithDoor(page, owner)
  await page.getByRole('checkbox', { name: '철거비 (문당 50,000원)' }).check()
  await expect(page.getByLabel('수량', { exact: true })).toHaveValue('1')
  await addDoor(page)
  await expect(page.getByLabel('수량', { exact: true })).toHaveValue('2')
  await page.getByLabel('가로 실측', { exact: true }).last().fill('900')
  await page.getByLabel('세로 실측', { exact: true }).last().fill('2100')
  await expectQuoteSaved(page)

  // 청구 항목을 뺐다가 다시 넣어도 원가는 남는다(같은 화면, 새로 연 화면)
  const box = page.getByRole('checkbox', { name: '철거비 (문당 50,000원)' })
  const cost = page.getByLabel('원가', { exact: true })
  await cost.fill('12000')
  await cost.blur()
  await expectQuoteSaved(page)
  await box.uncheck()
  await expect(cost).toHaveCount(0)
  await box.check()
  await expect(cost).toHaveValue('12000')
  await expectQuoteSaved(page)
  await box.uncheck()
  await expectQuoteSaved(page)
  await page.reload()
  await box.check()
  await expect(cost).toHaveValue('12000')
  await expectQuoteSaved(page)
  // 직접 넣은 줄의 원가는 줄을 따라간다: 앞 줄을 지우고 새로 열어도 그 줄에 남는다
  const lines = page.locator('ol.lines > li')
  const addLine = async (name: string, value: string) => {
    await page.getByRole('button', { name: '직접 입력 추가', exact: true }).click()
    const line = lines.last()
    await line.getByLabel('이름', { exact: true }).fill(name)
    await line.getByLabel('이름', { exact: true }).blur()
    await expectQuoteSaved(page)
    await line.getByLabel('원가', { exact: true }).fill(value)
    await line.getByLabel('원가', { exact: true }).blur()
    await expectQuoteSaved(page)
  }
  const removeLine = async (index: number) => {
    await lines.nth(index).getByRole('button', { name: '삭제', exact: true }).click()
    await answer(page)
    await expectQuoteSaved(page)
  }
  await addLine('줄가', '111')
  await addLine('줄나', '222')
  await removeLine(1)
  await page.reload()
  await expect(lines.nth(1).getByLabel('이름', { exact: true })).toHaveValue('줄나')
  await expect(lines.nth(1).getByLabel('원가', { exact: true })).toHaveValue('222')
  await removeLine(1)
  // 옵션 그림은 고른 옵션 옆에만 보인다
  const image = page.getByRole('img', { name: 'E2E 고급 마감 이미지', exact: true })
  const pickOption = page.getByRole('combobox', { name: 'E2E 마감' }).first()
  await expect(image).toHaveCount(0)
  await page.getByRole('button', { name: /^문 1 E2E/ }).click()
  await pickOption.selectOption({ label: 'E2E 고급 마감' })
  await expect(image.first()).toBeVisible()
  await pickOption.selectOption('')
  await expect(image).toHaveCount(0)
  await expectQuoteSaved(page)
  // 결제 수단: 현금이면 부가세 줄이 사라지고, 새로 열어도 남는다
  await page.getByRole('radio', { name: '현금', exact: true }).check()
  await expectQuoteSaved(page)
  await page.reload()
  await expect(page.getByRole('radio', { name: '현금', exact: true })).toBeChecked()
  await expect(page.getByText('합계 (부가세 포함)')).toHaveCount(0)
  // 서명 화면의 합계 이름도 결제 수단을 따른다
  await page.getByRole('button', { name: '지금 서명받기', exact: true }).click()
  await expect(page.locator('.doc-col .sum .label')).toHaveText('합계')
  // '견적으로 돌아가기'는 고객 보기로 가므로 편집 화면 주소로 다시 연다
  await page.goto(new URL(page.url()).pathname.replace(/\/sign$/, ''))
  await page.getByRole('radio', { name: '카드 (부가세 포함)', exact: true }).check()
  await expectQuoteSaved(page)
  await page.getByRole('button', { name: '지금 서명받기', exact: true }).click()
  await page.getByLabel('서명자 이름', { exact: true }).fill('작업비고객')
  await drawSignature(page)
  await page.getByLabel('위 견적 내용과 합계에 동의합니다.').check()
  await page.getByRole('button', { name: '서명 완료', exact: true }).click()
  await page.waitForURL(/\/signed$/)

  // 4. 시공자 없이는 완료할 수 없다
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' }).format(Date.now())
  const schedule = { p_consult: consultId, p_kind: 'install', p_on: today, p_at: null, p_memo: '' }
  const scheduleId = await owner.rpc('schedule_save', { ...schedule, p_id: null, p_version: null, p_crew: [] })
  await page.goto(`/consults/${consultId}`)
  const schedules = page.getByRole('region', { name: '일정', exact: true })
  await expect(schedules.getByRole('button', { name: '시공 완료', exact: true })).toBeDisabled()
  await expect(schedules.getByText('시공자를 한 명 이상 정한 뒤 완료해 주세요.')).toBeVisible()
  await owner.rpc('schedule_save', { ...schedule, p_id: scheduleId, p_version: 1, p_crew: [staff.userId] })
  await page.reload()
  await expect(schedules.getByText('시공자 E2E 시공')).toBeVisible()
  await schedules.getByRole('button', { name: '시공 완료', exact: true }).click()
  await answer(page)

  // 5. 현장 작업비를 이 현장만 고친다
  const fees = page.getByRole('region', { name: '현장 작업비', exact: true })
  await expect(fees.getByLabel('철거비 (시공)')).toHaveValue('100000')
  await expect(fees.getByLabel('시공비 (시공)')).toHaveValue('100001')
  // 철거비를 적어 둔 사이 다른 관리자가 바꾼다. 다른 줄을 저장해 다시 읽어도 덮어쓰지 않는다.
  await fees.getByLabel('철거비 (시공)').fill('80000')
  const rows = await owner.rpc('consult_fees', { p_consult: consultId }) as { item: string; name: string; rev: string }[]
  const row = rows.find((f) => f.name === '철거비')
  await owner.rpc('consult_fee_set', { p_consult: consultId, p_item: row?.item, p_amount: 70000, p_rev: row?.rev })
  await fees.getByLabel('시공비 (시공)').fill('90000')
  await fees.getByRole('button', { name: '시공비 저장', exact: true }).click()
  await expect(fees).toContainText('합계 160,000원')
  await fees.getByRole('button', { name: '철거비 저장', exact: true }).click()
  await expect(fees.getByRole('alert')).not.toBeEmpty()
  await expect(fees.getByLabel('철거비 (시공)')).toHaveValue('70000')
  await fees.getByLabel('철거비 (시공)').fill('100000')
  await fees.getByRole('button', { name: '철거비 저장', exact: true }).click()
  await expect(fees).toContainText('합계 190,000원')
  // 적어 둔 작업비가 있으면 완료 취소 전에 알린다
  await fees.getByLabel('철거비 (시공)').fill('1')
  await schedules.getByRole('button', { name: '완료 취소', exact: true }).click()
  await expect(page.locator('.ask-dialog')).toContainText('저장하지 않은 작업비는 사라집니다')
  await answer(page, false)
  await fees.getByLabel('철거비 (시공)').fill('100000')

  // 6. 팀별·개인별 실적
  await page.goto(`/settlement?month=${today.slice(0, 7)}`)
  const persons = page.getByRole('region', { name: '개인별 실적', exact: true })
  await expect(persons.getByRole('row', { name: /E2E 시공/ })).toContainText('190,000원')
  await expect(page.getByRole('region', { name: '팀별 실적', exact: true }).getByRole('row', { name: /^시공팀/ })).toContainText('190,000원')

  // 7. 영업팀은 작업 항목 화면이 없다
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'ko-KR', timezoneId: 'Asia/Seoul' })
  const other = await context.newPage()
  await signIn(other, counselor)
  await other.goto('/settings/work-items')
  await other.waitForURL((url) => url.pathname === '/')

  // 8. 배정 권한이 없으면 배정된 일정의 종류·날짜를 못 바꾸고 취소 버튼이 없다
  await owner.rpc('member_set_perms', { p_user: counselor.userId, p_perms: { crew: false } })
  await other.reload()
  const lockedId = await newConsult(other, '배정고객')
  await owner.rpc('schedule_save',
    { p_consult: lockedId, p_kind: 'measure', p_on: today, p_at: null, p_memo: '', p_id: null, p_version: null, p_crew: [staff.userId] })
  await other.reload()
  const locked = other.getByRole('region', { name: '일정', exact: true })
  await locked.getByRole('button', { name: '일정 수정', exact: true }).click()
  await expect(locked.getByLabel('종류', { exact: true })).toBeDisabled()
  await expect(locked.getByLabel('날짜', { exact: true })).toBeDisabled()
  await expect(locked.getByLabel('시간', { exact: false })).toBeEnabled()
  await locked.getByRole('button', { name: '닫기', exact: true }).click()
  await expect(locked.getByRole('button', { name: '일정 취소', exact: true })).toHaveCount(0)
  await context.close()
})
