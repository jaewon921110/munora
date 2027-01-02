import type { PriceList, When } from '@munora/pricing'
import { defineStore } from 'pinia'
import { computed, ref, watch, type Ref } from 'vue'
import { DEFAULT_SETTINGS, publishErrorText, type CatalogKind, type SettingsRow } from '../lib/pricing'
import { supabase } from '../lib/supabase'
import { messageFor } from '../messages'
import { useSession } from './session'

export interface ProductRow {
  id: string
  name: string
  price: number
  cost: number | null
  leaves: number
  auto: boolean
  template_key: string | null
  // 실측이 기본 치수를 넘을 때 100mm당 추가금. 기본 치수가 null이면 없다
  width_base_mm: number | null
  width_step_price: number | null
  width_step_cost: number | null
  height_base_mm: number | null
  height_step_price: number | null
  height_step_cost: number | null
  sort_order: number
  hidden: boolean
}

export interface GroupRow {
  id: string
  name: string
  select_mode: 'single' | 'multi'
  required: boolean
  unit: 'fixed' | 'per_qty' | 'per_length' | 'percent' | 'per_count'
  qty_basis: string | null
  sort_order: number
  hidden: boolean
}

export interface OptionRow {
  id: string
  group_id: string
  name: string
  price: number
  cost: number | null
  attrs: Record<string, unknown>
  sort_order: number
  hidden: boolean
}

export interface AutoItemRow {
  id: string
  name: string
  price: number
  cost: number | null
  unit: 'fixed' | 'per_qty' | 'per_length' | 'percent'
  qty_basis: string | null
  when: When
  sort_order: number
  hidden: boolean
}

export interface PromoRow {
  id: string
  name: string
  kind: 'amount' | 'percent'
  amount_won: number | null
  percent: number | null
  when: When
  sort_order: number
  hidden: boolean
}

export interface AreaRow {
  id: string
  name: string
  fee: number
  keywords: string[]
  sort_order: number
}

export type SaveStatus = 'saving' | 'saved' | 'error'

// 열 목록은 화면이 쓰는 열만 읽는다.
const COLS: Record<CatalogKind, string> = {
  products: 'id, name, price, cost, leaves, auto, template_key, width_base_mm, width_step_price, width_step_cost, height_base_mm, height_step_price, height_step_cost, sort_order, hidden',
  option_groups: 'id, name, select_mode, required, unit, qty_basis, sort_order, hidden',
  options: 'id, group_id, name, price, cost, attrs, sort_order, hidden',
  auto_items: 'id, name, price, cost, unit, qty_basis, when, sort_order, hidden',
  promo_rules: 'id, name, kind, amount_won, percent, when, sort_order, hidden',
  service_areas: 'id, name, fee, keywords, sort_order',
}

const SETTINGS_COLS = 'vat_rate_pct, vat_display, max_discount_pct, discount_warn_pct, cost_estimate_pct'

// 순서·추가·삭제가 공통으로 보는 최소 모양
interface Sortable {
  id: string
  sort_order: number
  group_id?: string
}

// 응답의 오류를 던지고, 아니면 데이터를 돌려준다.
function unwrap<T>(res: { data: T | null; error: unknown }): T | null {
  if (res.error) throw res.error
  return res.data
}

export const usePricing = defineStore('pricing', () => {
  const session = useSession()
  const products = ref<ProductRow[]>([])
  const groups = ref<GroupRow[]>([])
  const options = ref<OptionRow[]>([])
  const autoItems = ref<AutoItemRow[]>([])
  const promos = ref<PromoRow[]>([])
  const areas = ref<AreaRow[]>([])
  const links = ref<{ product_id: string; group_id: string }[]>([])
  const disabled = ref<{ product_id: string; option_id: string }[]>([])
  const settings = ref<SettingsRow | null>(null)
  const published = ref<PriceList | null>(null)
  // 적용된 가격표의 번호(seq). 없거나 다시 읽지 못하면 null이다.
  const publishedSeq = ref<number | null>(null)
  const pending = ref<number | null>(null)
  const loading = ref(false)
  const publishing = ref(false)
  const loadError = ref('')
  const publishError = ref('')
  const status = ref<Record<string, SaveStatus>>({})
  const announce = ref('')
  const alertText = ref('')
  // 지금 실패 알림을 낸 쓰기의 상태 키(키 없는 쓰기면 null). 같은 키가 다시 성공하면 알림을 지운다.
  let alertKey: string | null = null
  // 알림을 다시 알리려고 비운 뒤 적는 예약. 나중 호출이 이긴다.
  let sayTimer: ReturnType<typeof setTimeout> | null = null
  // 실패 알림도 같은 방식이지만 자기 예약을 따로 쓴다. 성공 알림이 실패 알림을 지우지 않게 하려고다.
  let tellTimer: ReturnType<typeof setTimeout> | null = null

  function cancelSay(): void {
    if (sayTimer !== null) clearTimeout(sayTimer)
    sayTimer = null
  }

  function cancelTell(): void {
    if (tellTimer !== null) clearTimeout(tellTimer)
    tellTimer = null
  }

  // 실패 문구는 바로 보인다. 같은 문구가 이미 보이고 있으면 비웠다가 다시 적는다.
  function tell(text: string, key: string | null): void {
    cancelTell()
    alertKey = key
    if (alertText.value !== text) {
      alertText.value = text
      return
    }
    alertText.value = ''
    tellTimer = setTimeout(() => {
      tellTimer = null
      alertText.value = text
    }, 100)
  }

  // 같은 문구를 다시 알리려면 먼저 비우고, 렌더가 한 번 지난 뒤 다시 적는다(화면 낭독기가 바뀜을 읽도록).
  function say(text: string): void {
    cancelSay()
    announce.value = ''
    sayTimer = setTimeout(() => {
      sayTimer = null
      announce.value = text
    }, 100)
  }

  // 멤버십이 없거나, 가격 권한이 없거나, 중지 업체면 읽기 전용이다. 진짜 차단은 서버다.
  const readonly = computed(() => {
    const me = session.membership
    return me === null || !me.canEditPricing || me.suspended
  })

  // 쓰기와 적용은 이 사슬 위에서 한 줄로 차례대로 간다.
  let queue: Promise<void> = Promise.resolve()
  // 행(상태 키)별로 아직 끝나지 않은 쓰기 수와, 마지막으로 실제로 끝난 결과
  const pendingByKey = new Map<string, number>()
  const settled = new Map<string, SaveStatus>()
  // 사용자나 업체가 바뀔 때마다 올라간다. 바뀌기 전에 시작한 작업은 로컬 상태를 건드리지 못한다.
  let epoch = 0
  // 마지막으로 본 업체. 일시적인 null은 업체 변경이 아니므로 무시한다(members 스토어와 같다).
  let tenantSeen: string | null = session.membership?.tenantId ?? null

  function reset(): void {
    epoch += 1
    products.value = []
    groups.value = []
    options.value = []
    autoItems.value = []
    promos.value = []
    areas.value = []
    links.value = []
    disabled.value = []
    settings.value = null
    published.value = null
    publishedSeq.value = null
    pending.value = null
    loading.value = false
    publishing.value = false
    loadError.value = ''
    publishError.value = ''
    status.value = {}
    settled.clear()
    cancelSay()
    cancelTell()
    alertKey = null
    announce.value = ''
    alertText.value = ''
  }

  watch(
    () => session.user?.id,
    () => {
      tenantSeen = null
      reset()
    },
    { flush: 'sync' },
  )

  watch(
    () => session.membership?.tenantId,
    (tenant) => {
      if (tenant === undefined) return
      if (tenantSeen !== null && tenant !== tenantSeen) reset()
      tenantSeen = tenant
    },
    { flush: 'sync' },
  )

  // 볼 수 없게 되면 읽어 둔 원가·가격표를 버린다. 가격 설정 화면을 떠난 뒤에도 남지 않게 여기서 본다
  watch(
    () => session.seePricing,
    (see) => {
      if (!see) reset()
    },
    { flush: 'sync' },
  )

  // 상태 표시 한 줄을 지운다(동적 키 delete 대신 다시 만든다)
  function clearStatus(key: string): void {
    status.value = Object.fromEntries(Object.entries(status.value).filter(([k]) => k !== key))
  }

  // 한 쓰기가 끝났다. 같은 행에 남은 쓰기가 있으면 '저장 중'을 유지하고, 없으면 마지막 실제 결과를 보인다.
  // 바뀌지 않은 쓰기(outcome null)는 결과를 남기지 않는다.
  function release(key: string, mine: number, outcome: SaveStatus | null): void {
    const left = (pendingByKey.get(key) ?? 1) - 1
    if (left > 0) pendingByKey.set(key, left)
    else pendingByKey.delete(key)
    if (mine !== epoch) return
    if (outcome !== null) settled.set(key, outcome)
    if (left > 0) {
      status.value[key] = 'saving'
      return
    }
    const last = settled.get(key)
    if (last === undefined) clearStatus(key)
    else status.value[key] = last
  }

  function enqueue<T>(task: () => Promise<T>): Promise<T> {
    const next = queue.then(task)
    queue = next.then(() => undefined, () => undefined)
    return next
  }

  // 대기열이 빌 때까지 기다린다. 기다리는 동안 새로 들어온 쓰기도 기다린다.
  async function idle(): Promise<void> {
    let tail: Promise<void>
    do {
      tail = queue
      await tail
    } while (tail !== queue)
  }

  function listOf(kind: CatalogKind): Ref<Sortable[]> {
    const lists: Record<CatalogKind, unknown> = {
      products,
      option_groups: groups,
      options,
      auto_items: autoItems,
      promo_rules: promos,
      service_areas: areas,
    }
    return lists[kind] as Ref<Sortable[]>
  }

  // 서버는 한 번에 1,000행까지만 준다. 바뀌지 않는 키(id, 연결 표는 두 키) 다음부터 이어 읽어,
  // 읽는 사이 앞에서 지우거나 더하거나 순서를 바꿔도 행이 빠지거나 겹치지 않는다. 표시 순서는 다 읽고 맞춘다.
  async function selectRows<T>(table: string, cols: string, sorted: boolean): Promise<T[]> {
    const [a, b] = sorted ? ['id'] : cols.split(', ')
    const rows: Record<string, string>[] = []
    for (;;) {
      let q = supabase.from(table).select(cols).order(a)
      if (b !== undefined) q = q.order(b)
      const last = rows.at(-1)
      if (last) q = b === undefined ? q.gt(a, last[a]) : q.or(`${a}.gt.${last[a]},and(${a}.eq.${last[a]},${b}.gt.${last[b]})`)
      const page = (unwrap(await q) ?? []) as unknown as Record<string, string>[]
      if (page.length === 0) break
      rows.push(...page)
    }
    if (sorted) (rows as unknown as Sortable[]).sort((x, y) => x.sort_order - y.sort_order || (x.id < y.id ? -1 : 1))
    return rows as unknown as T[]
  }

  // 업체 행 하나를 읽는다. tenantId를 주면 그 업체로 거른다(없으면 RLS에 맡긴다).
  async function readSettingsRow(tenantId?: string): Promise<SettingsRow | null> {
    const base = supabase.from('pricing_settings').select(SETTINGS_COLS)
    const res = await (tenantId === undefined ? base : base.eq('tenant_id', tenantId)).maybeSingle()
    return unwrap(res) as SettingsRow | null
  }

  async function readPublishedDoc(): Promise<{ doc: PriceList | null; seq: number | null; pending: number }> {
    const [cur, pend] = await Promise.all([supabase.rpc('price_list_current'), supabase.rpc('price_list_pending')])
    const current = unwrap(cur) as { doc: PriceList; seq: number } | null
    return { doc: current?.doc ?? null, seq: current?.seq ?? null, pending: Number(unwrap(pend) ?? 0) }
  }

  async function readPending(mine: number): Promise<void> {
    const count = unwrap(await supabase.rpc('price_list_pending'))
    if (mine === epoch) pending.value = Number(count ?? 0)
  }

  // 표 전부와 적용된 문서·변경 수를 다시 읽는다. 대기열 안에서만 부른다.
  async function readAll(mine: number): Promise<void> {
    const [p, g, o, a, r, ar, pog, pdo, st, pub] = await Promise.all([
      selectRows<ProductRow>('products', COLS.products, true),
      selectRows<GroupRow>('option_groups', COLS.option_groups, true),
      selectRows<OptionRow>('options', COLS.options, true),
      selectRows<AutoItemRow>('auto_items', COLS.auto_items, true),
      selectRows<PromoRow>('promo_rules', COLS.promo_rules, true),
      selectRows<AreaRow>('service_areas', COLS.service_areas, true),
      selectRows<{ product_id: string; group_id: string }>('product_option_groups', 'product_id, group_id', false),
      selectRows<{ product_id: string; option_id: string }>('product_disabled_options', 'product_id, option_id', false),
      readSettingsRow(),
      readPublishedDoc(),
    ])
    if (mine !== epoch) return
    products.value = p
    groups.value = g
    options.value = o
    autoItems.value = a
    promos.value = r
    areas.value = ar
    links.value = pog
    disabled.value = pdo
    settings.value = st
    published.value = pub.doc
    publishedSeq.value = pub.seq
    pending.value = pub.pending
  }

  async function load(): Promise<void> {
    const mine = epoch
    loading.value = true
    loadError.value = ''
    try {
      await enqueue(() => readAll(mine))
    } catch (e) {
      if (mine === epoch) loadError.value = messageFor(e)
    } finally {
      if (mine === epoch) loading.value = false
    }
  }

  // 쓰기 한 건을 대기열에 넣는다. action이 true를 돌려주면 서버가 바꾼 것이므로 변경 수를 다시 읽는다.
  // 실패하면 로컬은 그대로 두고 상태와 안내 문구만 바꾼다.
  function queued(key: string | null, action: () => Promise<boolean>): Promise<boolean> {
    if (readonly.value) return Promise.resolve(false)
    const mine = epoch
    // 줄에 넣을 때마다 대기 수를 올리고 '저장 중'으로 둔다. 마지막 쓰기가 끝나면 그 행의 실제 결과로 정한다.
    if (key !== null) {
      pendingByKey.set(key, (pendingByKey.get(key) ?? 0) + 1)
      status.value[key] = 'saving'
    }
    return enqueue(async () => {
      if (mine !== epoch) {
        if (key !== null) release(key, mine, null)
        return false
      }
      let changed = false
      let outcome: SaveStatus | null
      try {
        changed = await action()
        outcome = changed ? 'saved' : null
      } catch (e) {
        outcome = 'error'
        if (mine === epoch) tell(messageFor(e), key)
      }
      if (key !== null) release(key, mine, outcome)
      if (!changed || mine !== epoch) return false
      // 쓰기가 성공했으면 묵은 적용 실패 알림은 더 이상 맞지 않는다
      publishError.value = ''
      // 같은 칸의 실패 알림도 그 칸이 고쳐졌으니 지운다. 다른 칸의 성공은 건드리지 않는다.
      if (key !== null && key === alertKey) {
        cancelTell()
        alertKey = null
        alertText.value = ''
      }
      // 저장은 이미 끝났다. 변경 수를 못 읽으면 모름(null)으로만 둔다.
      try {
        await readPending(mine)
      } catch {
        if (mine === epoch) pending.value = null
      }
      return true
    })
  }

  function update(kind: CatalogKind, id: string, patch: Record<string, unknown>): Promise<boolean> {
    const mine = epoch
    // 옵션 금액은 입력할 때 본 단위(비율인지)가 그대로일 때만 저장한다. 부른 순간에 잡는다.
    let percent: boolean | null = null
    if (kind === 'options' && ('price' in patch || 'cost' in patch)) {
      const groupId = (listOf('options').value as OptionRow[]).find((o) => o.id === id)?.group_id
      const unit = (listOf('option_groups').value as GroupRow[]).find((g) => g.id === groupId)?.unit
      if (unit !== undefined) percent = unit === 'percent'
    }
    return queued(`${kind}:${id}`, async () => {
      let write = supabase.from(kind).update(patch).eq('id', id)
      if (percent !== null) write = write.eq('option_is_percent', percent)
      const { data, error } = await write.select('id')
      if (error) throw error
      // 0행이면 저장된 것이 없다(다른 곳에서 지웠거나 단위를 바꿨거나 권한을 잃었다). data가 없으면 응답 모양을 알 수 없으니 넘긴다.
      if (Array.isArray(data) && data.length === 0) {
        if (percent !== null) {
          await readAll(mine)
          if (listOf(kind).value.some((r) => r.id === id)) throw Object.assign(new Error('conflict'), { code: 'P0001' })
        }
        throw Object.assign(new Error('not_found'), { code: 'not_found' })
      }
      if (mine === epoch) {
        const row = listOf(kind).value.find((r) => r.id === id)
        if (row) Object.assign(row, patch)
      }
      return true
    })
  }

  // 단위 변경. 비율 경계를 넘으면 옵션 금액 초기화까지 서버가 한 번에 한다(하나만 적용되지 않는다).
  // 화면이 본 단위를 같이 보내, 다른 곳에서 먼저 바꿨으면 거절하고 다시 읽는다.
  function switchGroupUnit(id: string, unit: string, qtyBasis: string | null): Promise<boolean> {
    const mine = epoch
    // 확인 창이 본 단위와 금액을 부른 순간에 잡는다. 화면은 idle() 뒤에 묻고 곧바로 부른다.
    const from = (listOf('option_groups').value.find((r) => r.id === id) as GroupRow | undefined)?.unit
    const seen = (listOf('options').value as OptionRow[])
      .filter((o) => o.group_id === id)
      .sort((a, b) => (a.id < b.id ? -1 : 1))
      .map((o) => [o.id, o.price, o.cost])
    return queued(`option_groups:${id}`, async () => {
      const { error } = await supabase.rpc('option_group_set_unit', { p_group: id, p_from: from, p_unit: unit, p_qty_basis: qtyBasis, p_seen: seen })
      if (error) {
        if (error.message === 'conflict') await readAll(mine)
        throw error
      }
      if (mine === epoch) {
        if ((from === 'percent') !== (unit === 'percent')) {
          for (const o of listOf('options').value) if ((o as OptionRow).group_id === id) Object.assign(o, { price: 0, cost: null })
        }
        const g = listOf('option_groups').value.find((r) => r.id === id)
        if (g) Object.assign(g, { unit, qty_basis: qtyBasis })
      }
      return true
    })
  }

  // 새 행은 같은 범위(옵션은 같은 그룹, 그 밖은 표 전체)의 최댓값 + 1 순서로 들어간다.
  function add(kind: CatalogKind, values: Record<string, unknown>): Promise<string | null> {
    const mine = epoch
    let created: string | null = null
    return queued(null, async () => {
      const list = listOf(kind)
      const scope = kind === 'options' ? list.value.filter((r) => r.group_id === values.group_id) : list.value
      const sort_order = Math.max(0, ...scope.map((r) => r.sort_order)) + 1
      const { data, error } = await supabase.from(kind).insert({ ...values, sort_order }).select(COLS[kind]).single()
      if (error) throw error
      const row = data as unknown as Sortable
      created = row.id
      if (mine === epoch) {
        list.value.push(row)
        status.value[`${kind}:${row.id}`] = 'saved'
      }
      return true
    }).then((ok) => (ok ? created : null))
  }

  // 로컬에서 딸린 행도 함께 뺀다. DB의 on delete cascade와 같은 범위다.
  function dropLocal(kind: CatalogKind, id: string): void {
    const list = listOf(kind)
    list.value = list.value.filter((r) => r.id !== id)
    if (kind === 'products') {
      links.value = links.value.filter((l) => l.product_id !== id)
      disabled.value = disabled.value.filter((d) => d.product_id !== id)
    } else if (kind === 'option_groups') {
      const gone = new Set(options.value.filter((o) => o.group_id === id).map((o) => o.id))
      options.value = options.value.filter((o) => o.group_id !== id)
      links.value = links.value.filter((l) => l.group_id !== id)
      disabled.value = disabled.value.filter((d) => !gone.has(d.option_id))
    } else if (kind === 'options') {
      disabled.value = disabled.value.filter((d) => d.option_id !== id)
    }
  }

  function remove(kind: CatalogKind, id: string): Promise<boolean> {
    const mine = epoch
    const key = `${kind}:${id}`
    return queued(key, async () => {
      const { error } = await supabase.from(kind).delete().eq('id', id)
      if (error) throw error
      if (mine === epoch) dropLocal(kind, id)
      return true
    }).then((ok) => {
      // 지운 행은 더 보이지 않으므로 상태 표시와 마지막 결과도 지운다
      if (ok && mine === epoch) {
        clearStatus(key)
        settled.delete(key)
      }
      return ok
    })
  }

  function setLink(productId: string, groupId: string, on: boolean): Promise<boolean> {
    const mine = epoch
    return queued(`products:${productId}`, async () => {
      if (on) {
        const { error } = await supabase.from('product_option_groups').insert({ product_id: productId, group_id: groupId })
        if (error) throw error
        if (mine === epoch) links.value = [...links.value, { product_id: productId, group_id: groupId }]
      } else {
        const { error } = await supabase.from('product_option_groups').delete().eq('product_id', productId).eq('group_id', groupId)
        if (error) throw error
        if (mine === epoch) {
          links.value = links.value.filter((l) => !(l.product_id === productId && l.group_id === groupId))
        }
      }
      return true
    })
  }

  function setDisabled(productId: string, optionId: string, off: boolean): Promise<boolean> {
    const mine = epoch
    return queued(`products:${productId}`, async () => {
      if (off) {
        const { error } = await supabase.from('product_disabled_options').insert({ product_id: productId, option_id: optionId })
        if (error) throw error
        if (mine === epoch) disabled.value = [...disabled.value, { product_id: productId, option_id: optionId }]
      } else {
        const { error } = await supabase.from('product_disabled_options').delete().eq('product_id', productId).eq('option_id', optionId)
        if (error) throw error
        if (mine === epoch) {
          disabled.value = disabled.value.filter((d) => !(d.product_id === productId && d.option_id === optionId))
        }
      }
      return true
    })
  }

  // 순서 옮기기(판정 9). 값이 서로 다르면 두 행의 값을 맞바꾸고, 같으면 먼저 현재 보이는 순서대로 1..n을 매긴다.
  // 실제로 바뀐 행만 보내며, 보내는 순서는 옮긴 뒤의 보이는 순서다.
  function move(kind: CatalogKind, id: string, dir: -1 | 1): Promise<boolean> {
    const mine = epoch
    return queued(`${kind}:${id}`, async () => {
      const list = listOf(kind)
      const row = list.value.find((r) => r.id === id)
      if (row === undefined) return false
      const inScope = (r: Sortable) => kind !== 'options' || r.group_id === row.group_id
      const scope = list.value.filter(inScope)
      const at = scope.indexOf(row)
      const to = at + dir
      if (to < 0 || to >= scope.length) return false

      const distinct = new Set(scope.map((r) => r.sort_order)).size === scope.length
      const values = new Map<string, number>(scope.map((r, i) => [r.id, distinct ? r.sort_order : i + 1]))
      const va = values.get(scope[at].id) ?? 0
      const vb = values.get(scope[to].id) ?? 0
      values.set(scope[at].id, vb)
      values.set(scope[to].id, va)
      const order = [...scope]
      order[at] = scope[to]
      order[to] = scope[at]

      const changes = order.filter((r) => values.get(r.id) !== r.sort_order)
      try {
        for (const r of changes) {
          const sort_order = values.get(r.id) ?? 0
          const { data, error } = await supabase.from(kind).update({ sort_order }).eq('id', r.id).select('id')
          if (error) throw error
          if ((data ?? []).length === 0) throw Object.assign(new Error('not_found'), { code: 'not_found' })
          r.sort_order = sort_order
        }
      } catch (e) {
        // 일부만 보냈을 수 있으므로 서버 기준으로 다시 맞춘다
        if (mine === epoch) await readAll(mine).catch(() => undefined)
        throw e
      }

      if (mine === epoch) {
        const copy = [...list.value]
        const slots = copy.flatMap((r, i) => (inScope(r) ? [i] : []))
        slots.forEach((slot, k) => {
          copy[slot] = order[k]
        })
        list.value = copy
      }
      return true
    })
  }

  function saveSettings(patch: Partial<SettingsRow>): Promise<boolean> {
    const mine = epoch
    return queued(null, async () => {
      const tenantId = session.membership?.tenantId
      if (!tenantId) return false
      if (settings.value === null) {
        // 행이 없을 때만 insert한다. tenant_id는 DB 기본값이 채운다.
        const { error } = await supabase.from('pricing_settings').insert({ ...patch })
        if (error) {
          if (error.code !== '23505') throw error
          // 행이 이미 있다(다른 탭이 먼저 만들었다). 같은 patch로 고치고 서버 값을 다시 읽는다.
          const { error: updateError } = await supabase.from('pricing_settings').update(patch).eq('tenant_id', tenantId)
          if (updateError) throw updateError
          // 쓰기는 끝났다. 다시 읽기만 실패하면 저장 실패가 아니라 읽기 실패로 알린다.
          try {
            const row = await readSettingsRow(tenantId)
            if (mine === epoch) settings.value = row
          } catch (e) {
            if (mine === epoch) loadError.value = messageFor(e)
          }
        } else if (mine === epoch) {
          settings.value = { ...DEFAULT_SETTINGS, ...patch }
        }
      } else {
        const { data, error } = await supabase.from('pricing_settings').update(patch).eq('tenant_id', tenantId).select('tenant_id')
        if (error) throw error
        if ((data ?? []).length === 0) throw Object.assign(new Error('not_found'), { code: 'not_found' })
        if (mine === epoch && settings.value !== null) settings.value = { ...settings.value, ...patch }
      }
      return true
    })
  }

  function nameOf(id: string): string | undefined {
    return [...products.value, ...groups.value, ...options.value, ...autoItems.value, ...promos.value].find((r) => r.id === id)?.name
  }

  // 이 옵션을 조건으로 쓰는 자동 항목·프로모션 이름
  function usersOf(optionId: string): string {
    return [...autoItems.value, ...promos.value]
      .filter((r) => r.when.conds.some((c) => c.type === 'option' && c.optionId === optionId))
      .map((r) => r.name)
      .join(', ')
  }

  // 대기열이 빈 뒤 적용한다. 적용도 대기열에 있으므로 쓰기와 겹치지 않는다.
  function publish(): Promise<boolean> {
    // 적용 중에 또 누르면 두 번째 요청을 만들지 않는다
    if (readonly.value || publishing.value) return Promise.resolve(false)
    const mine = epoch
    publishError.value = ''
    publishing.value = true
    return enqueue(async () => {
      if (mine !== epoch || readonly.value) {
        if (mine === epoch) publishing.value = false
        return false
      }
      try {
        const { error } = await supabase.rpc('price_list_publish')
        if (error) {
          publishError.value = publishErrorText(error, nameOf, usersOf)
          return false
        }
      } catch (e) {
        if (mine === epoch) publishError.value = messageFor(e)
        return false
      } finally {
        if (mine === epoch) publishing.value = false
      }
      // 적용은 끝났다. 뒤따른 읽기가 실패해도 성공으로 두고 번호와 변경 수만 모름(null)으로 한다.
      try {
        const next = await readPublishedDoc()
        if (mine === epoch) {
          published.value = next.doc
          publishedSeq.value = next.seq
          pending.value = next.pending
        }
      } catch {
        if (mine === epoch) {
          publishedSeq.value = null
          pending.value = null
        }
      }
      return true
    })
  }

  return {
    products,
    groups,
    options,
    autoItems,
    promos,
    areas,
    links,
    disabled,
    settings,
    published,
    publishedSeq,
    pending,
    loading,
    publishing,
    loadError,
    publishError,
    status,
    announce,
    alertText,
    say,
    readonly,
    load,
    update,
    add,
    remove,
    setLink,
    setDisabled,
    move,
    saveSettings,
    switchGroupUnit,
    publish,
    idle,
    reset,
  }
})
