import { defineStore } from 'pinia'
import { ref } from 'vue'
import { idbBackend, type Draft, type DraftBackend, type DraftData, type DraftRev } from '../lib/draftBackend'

// 부르는 쪽이 마지막으로 남긴 초안의 번호를 담는다
export interface DraftMark { rev?: DraftRev }

const keyOf = (userId: string, quoteId: string) => `${userId}:${quoteId}`

export const useDrafts = defineStore('drafts', () => {
  let backend: DraftBackend | null = idbBackend()
  // 이 기기에 초안을 보관할 수 있는가. 한 번 실패하면 꺼지고, 쓰기가 다시 되면 켜진다.
  const available = ref(backend !== null)
  // 마지막으로 refresh한 사용자·업체의 초안
  const list = ref<Draft[]>([])
  let owner: { userId: string; tenantId: string } | null = null
  // forget()마다 올라간다. 그 전에 부른 쓰기는 주인을 되살리지 않는다.
  let generation = 0
  // 이 탭이 본 rev. get과 성공한 put만 기록한다(refresh는 다른 탭의 쓰기를 가리지 않는다).
  const seen = new Map<string, DraftRev>()
  // 모든 작업은 호출 순서대로 하나씩 돈다.
  let chain: Promise<unknown> = Promise.resolve()

  function use(next: DraftBackend | null): void {
    backend = next
    available.value = next !== null
    seen.clear()
    list.value = []
  }

  function run<T>(fallback: T, task: (b: DraftBackend) => Promise<T>): Promise<T> {
    const next = chain.then(async () => {
      if (backend === null) return fallback
      try {
        return await task(backend)
      } catch {
        available.value = false
        return fallback
      }
    })
    chain = next
    return next
  }

  async function reload(b: DraftBackend): Promise<Draft[]> {
    const o = owner
    const mine = o === null ? [] : (await b.all()).filter((d) => d.userId === o.userId && d.tenantId === o.tenantId)
    // 읽는 동안 주인이 바뀌었으면 버린다
    if (o === owner) list.value = mine
    return list.value
  }

  // 사용자나 업체가 바뀌었다. 기기의 초안은 두고 화면에 보이던 것만 비운다.
  function forget(): void {
    generation += 1
    owner = null
    list.value = []
    seen.clear()
  }

  function put(data: DraftData, mark?: DraftMark): Promise<'ok' | 'stale' | 'unavailable'> {
    // 호출 시점의 값을 평범한 객체로 붙잡는다(반응형 프록시는 저장이 실패하고, 나중에 바뀔 수 있다).
    const plain = JSON.parse(JSON.stringify(data)) as DraftData
    const key = keyOf(plain.userId, plain.head.id)
    const at = generation
    return run<'ok' | 'stale' | 'unavailable'>('unavailable', async (b) => {
      let stale = false
      // 지운 뒤 다시 만든 초안이 옛 번호와 겹치지 않게 저장마다 새로 뽑는다
      const rev = crypto.randomUUID()
      await b.update(key, (prev) => {
        // 기록이 번호를 주면 그 번호로 본다. 다시 읽었다고 옛 편집 기록이 남의 초안을 덮을 수 있게 되지 않는다.
        if (prev !== undefined && prev.rev !== (mark ? mark.rev : seen.get(key))) {
          stale = true
          return undefined
        }
        return { ...plain, rev, updatedAt: Date.now() }
      })
      if (stale) return 'stale'
      seen.set(key, rev)
      if (mark) mark.rev = rev
      available.value = true
      if (at === generation) owner ??= { userId: plain.userId, tenantId: plain.tenantId }
      await reload(b)
      return 'ok'
    })
  }

  // 원가 필드만 지운다. 번호는 두어, 이 초안을 열고 있는 화면의 다음 저장이 남의 쓰기로 보이지 않는다.
  function stripCosts(userId: string, quoteId: string): Promise<void> {
    return run<undefined>(undefined, async (b) => {
      await b.update(keyOf(userId, quoteId), (prev) => {
        if (prev === undefined) return undefined
        const kept = [prev.costs, prev.savedCosts, Object.keys(prev.items ?? {}), Object.keys(prev.savedItems ?? {})]
        return kept.some((v) => v.length > 0) ? { ...prev, costs: [], savedCosts: [], items: {}, savedItems: {} } : undefined
      })
      await reload(b)
    })
  }

  // 읽은 그 초안(rev)에 표시만 붙인다. 읽어 둔 초안을 통째로 다시 쓰면 그사이 지운 원가가 되살아난다.
  function block(userId: string, quoteId: string, rev: DraftRev, blocked: Draft['blocked']): Promise<void> {
    const key = keyOf(userId, quoteId)
    return run<undefined>(undefined, async (b) => {
      const next = crypto.randomUUID()
      let done = false
      await b.update(key, (prev) => {
        if (prev?.rev !== rev) return undefined
        done = true
        return { ...prev, blocked, rev: next, updatedAt: Date.now() }
      })
      if (done) seen.set(key, next)
      await reload(b)
    })
  }

  // null: 초안 없음(또는 저장소 없는 환경). undefined: 저장소는 있는데 읽지 못했다
  function get(userId: string, quoteId: string): Promise<Draft | null | undefined> {
    if (backend === null) return Promise.resolve(null)
    const key = keyOf(userId, quoteId)
    return run<Draft | null | undefined>(undefined, async (b) => {
      const d = await b.get(key)
      if (d === undefined) seen.delete(key)
      else seen.set(key, d.rev)
      return d ?? null
    })
  }

  function remove(userId: string, quoteId: string): Promise<void> {
    const key = keyOf(userId, quoteId)
    return run<undefined>(undefined, async (b) => {
      await b.update(key, () => null)
      seen.delete(key)
      await reload(b)
    })
  }

  // 올릴 것이 없어졌을 때의 자동 삭제. 서버에 반영한 그 초안(mark)만 지우고, 그 뒤에 쓴 초안은 남긴다.
  function removeIfUnchanged(userId: string, quoteId: string, mark?: DraftMark): Promise<void> {
    const key = keyOf(userId, quoteId)
    return run<undefined>(undefined, async (b) => {
      let removed = false
      await b.update(key, (prev) => {
        // 앞서 줄 선 쓰기까지 반영한 값이어야 하므로 여기서 읽는다
        if (prev !== undefined && prev.rev !== (mark ? mark.rev : seen.get(key))) return undefined
        removed = true
        return null
      })
      if (removed) seen.delete(key)
      await reload(b)
    })
  }

  function refresh(userId: string, tenantId: string): Promise<Draft[]> {
    owner = { userId, tenantId }
    return run<Draft[]>([], reload)
  }

  // 사용자의 초안이 approved(revs의 결과) 그대로일 때만 한꺼번에 지운다. 그사이 새로 생기거나 고친 것이 있으면
  // 'changed', 저장소가 실패하면 'failed'. 둘 다 아무것도 지우지 않는다.
  function removeAll(userId: string, approved: Map<string, DraftRev>): Promise<'ok' | 'changed' | 'failed'> {
    return run<'ok' | 'changed' | 'failed'>('failed', async (b) => {
      if (!(await b.removeExactly(userId, approved))) return 'changed'
      for (const key of approved.keys()) seen.delete(key)
      // 화면의 목록만 다시 읽는다. 지우기는 이미 끝났으므로 실패해도 결과는 같다.
      await reload(b).catch(() => undefined)
      return 'ok'
    })
  }

  // 업체와 상관없이 이 사용자의 올리지 못한 초안과 그 번호(로그아웃 확인에 쓴다)
  // 읽지 못하면 null(초안이 없는 것과 다르다). 저장소를 아예 못 쓰는 환경은 초안도 없다.
  function revs(userId: string): Promise<Map<string, DraftRev> | null> {
    if (backend === null) return Promise.resolve(new Map())
    return run<Map<string, DraftRev> | null>(null, async (b) => new Map((await b.all())
      .filter((d) => d.userId === userId).map((d) => [keyOf(d.userId, d.head.id), d.rev])))
  }

  return { available, list, use, put, get, block, stripCosts, remove, removeIfUnchanged, refresh, removeAll, revs, forget }
})
