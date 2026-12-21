import { defineStore } from 'pinia'
import { ref } from 'vue'
import { idbBackend, type Draft, type DraftBackend, type DraftData } from '../lib/draftBackend'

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
  const seen = new Map<string, number>()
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

  function put(data: DraftData): Promise<'ok' | 'stale' | 'unavailable'> {
    // 호출 시점의 값을 평범한 객체로 붙잡는다(반응형 프록시는 저장이 실패하고, 나중에 바뀔 수 있다).
    const plain = JSON.parse(JSON.stringify(data)) as DraftData
    const key = keyOf(plain.userId, plain.head.id)
    const at = generation
    return run<'ok' | 'stale' | 'unavailable'>('unavailable', async (b) => {
      let stale = false
      let rev = 0
      await b.update(key, (prev) => {
        if (prev !== undefined && prev.rev !== seen.get(key)) {
          stale = true
          return undefined
        }
        rev = (prev?.rev ?? 0) + 1
        return { ...plain, rev, updatedAt: Date.now() }
      })
      if (stale) return 'stale'
      seen.set(key, rev)
      available.value = true
      if (at === generation) owner ??= { userId: plain.userId, tenantId: plain.tenantId }
      await reload(b)
      return 'ok'
    })
  }

  function get(userId: string, quoteId: string): Promise<Draft | null> {
    const key = keyOf(userId, quoteId)
    return run<Draft | null>(null, async (b) => {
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

  function refresh(userId: string, tenantId: string): Promise<Draft[]> {
    owner = { userId, tenantId }
    return run<Draft[]>([], reload)
  }

  function removeAll(userId: string): Promise<void> {
    return run<undefined>(undefined, async (b) => {
      for (const d of await b.all()) {
        if (d.userId !== userId) continue
        const key = keyOf(d.userId, d.head.id)
        await b.update(key, () => null)
        seen.delete(key)
      }
      await reload(b)
    })
  }

  // 업체와 상관없이 이 사용자의 올리지 못한 초안 수(로그아웃 확인에 쓴다)
  function count(userId: string): Promise<number> {
    return run<number>(0, async (b) => (await b.all()).filter((d) => d.userId === userId).length)
  }

  return { available, list, use, put, get, remove, refresh, removeAll, count, forget }
})
