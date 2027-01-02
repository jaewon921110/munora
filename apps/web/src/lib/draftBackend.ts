import type { QuoteInput } from '@munora/pricing'
import type { QuoteHead } from '../stores/quoteEditor'

// 서버에 아직 올라가지 않은 견적 한 건. 편집 스토어의 편집 기록(값 + 마지막 저장 기준선)을 그대로 담는다.
// 저장마다 새로 뽑는 번호. 같은지만 본다(예전에 남긴 초안은 숫자다).
export type DraftRev = number | string
export interface Draft {
  userId: string
  tenantId: string
  head: QuoteHead
  input: QuoteInput
  savedJson: string
  blocked: null | 'conflict' | 'locked' | 'deleted'
  // 2: 열림 방향을 아는 화면이 쓴 초안. 없으면 예전 화면의 초안이라 올릴 때 DB가 방향을 지키게 한다(0043)
  writer?: 2 | 3
  rev: DraftRev
  updatedAt: number
}

export type DraftData = Omit<Draft, 'rev' | 'updatedAt'>

export interface DraftBackend {
  get(key: string): Promise<Draft | undefined>
  all(): Promise<Draft[]>
  // 한 트랜잭션에서 읽고 쓴다. next가 undefined면 그대로, null이면 지운다.
  update(key: string, next: (prev: Draft | undefined) => Draft | null | undefined): Promise<void>
  // 한 트랜잭션에서 이 사용자의 초안을 모두 지운다. approved(키 → rev)와 다른 것이 하나라도 있으면
  // 아무것도 지우지 않고 false.
  removeExactly(userId: string, approved: Map<string, DraftRev>): Promise<boolean>
}

export function memoryBackend(): DraftBackend {
  const rows = new Map<string, Draft>()
  return {
    get: async (key) => structuredClone(rows.get(key)),
    all: async () => structuredClone([...rows.values()]),
    update: async (key, next) => {
      const value = next(structuredClone(rows.get(key)))
      if (value === null) rows.delete(key)
      else if (value !== undefined) rows.set(key, structuredClone(value))
    },
    removeExactly: async (userId, approved) => {
      const mine = [...rows].filter(([, d]) => d.userId === userId)
      if (mine.some(([key, d]) => approved.get(key) !== d.rev)) return false
      for (const [key] of mine) rows.delete(key)
      return true
    },
  }
}

const DB = 'doorflow-drafts'
const STORE = 'quotes'
// 예전 화면은 청구 표시를 모른 채 초안을 다시 쓴다. 버전을 올리면 낮은 버전으로 여는 예전 화면은 이 저장소를 열지 못한다.
// 3: 원가를 기기에 두지 않는다
const VERSION = 3

// 예전 초안에 남은 원가를 지운다. 못 올린 원가 수정은 버려진다.
export function withoutCosts(old: Draft): Draft {
  const next = { ...old, input: { ...old.input, custom: (old.input.custom ?? []).map((l) => ({ ...l })) } }
  for (const line of next.input.custom) delete line.cost
  for (const key of ['costs', 'savedCosts', 'savedCustom', 'items', 'savedItems']) Reflect.deleteProperty(next, key)
  return next
}

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, VERSION)
    req.onupgradeneeded = (event) => {
      if (!req.result.objectStoreNames.contains(STORE)) {
        req.result.createObjectStore(STORE)
        return
      }
      // 올리는 중에는 transaction이 있다
      const { transaction } = event.target as IDBOpenDBRequest
      const cursor = (transaction as IDBTransaction).objectStore(STORE).openCursor()
      cursor.onsuccess = () => {
        const at = cursor.result
        if (at === null) return
        at.update(withoutCosts(at.value as Draft))
        at.continue()
      }
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

// 앱은 저장소를 올린 뒤에 시작한다. 예전 화면 탭이 붙들고 있으면 그 탭이 닫힐 때까지 끝나지 않는다.
// 막힌 채 돌면 올리지 못한 수정이 빠진 견적을 보여 준다. 못 여는 환경은 바로 넘어간다.
export function upgradeDrafts(): Promise<void> {
  if (typeof indexedDB === 'undefined') return Promise.resolve()
  return open().then((db) => db.close(), () => undefined)
}

// indexedDB가 없으면 null. 열기·쓰기가 막히면 각 작업이 던진다.
export function idbBackend(): DraftBackend | null {
  if (typeof indexedDB === 'undefined') return null
  let db: Promise<IDBDatabase> | null = null

  // 트랜잭션 하나를 열고, 커밋된 뒤에 결과를 돌려준다.
  async function run<T>(mode: IDBTransactionMode, work: (s: IDBObjectStore) => () => T): Promise<T> {
    const opening = (db ??= open())
    // 끊긴 연결을 붙들고 있지 않게 버린다. 다음 작업이 새로 연다.
    const forget = () => {
      if (db === opening) db = null
    }
    const conn = await opening.catch((e: unknown) => {
      forget()
      throw e
    })
    conn.onclose = forget
    const fail = () => {
      forget()
      conn.close()
    }
    let tx: IDBTransaction
    try {
      tx = conn.transaction(STORE, mode)
    } catch (e) {
      fail()
      throw e
    }
    const result = work(tx.objectStore(STORE))
    return new Promise<T>((resolve, reject) => {
      tx.oncomplete = () => resolve(result())
      tx.onerror = () => reject(tx.error)
      tx.onabort = () => {
        fail()
        reject(tx.error)
      }
    })
  }

  return {
    get: (key) =>
      run('readonly', (s) => {
        const req = s.get(key)
        return () => req.result as Draft | undefined
      }),
    all: () =>
      run('readonly', (s) => {
        const req = s.getAll()
        return () => req.result as Draft[]
      }),
    update: (key, next) =>
      run('readwrite', (s) => {
        const req = s.get(key)
        req.onsuccess = () => {
          const value = next(req.result as Draft | undefined)
          if (value === null) s.delete(key)
          else if (value !== undefined) s.put(value, key)
        }
        return () => undefined
      }),
    removeExactly: (userId, approved) =>
      run('readwrite', (s) => {
        // 같은 트랜잭션의 요청은 차례로 끝나므로 values가 올 때 keys는 이미 있다
        const keys = s.getAllKeys()
        const values = s.getAll()
        let same = true
        values.onsuccess = () => {
          const mine = (values.result as Draft[])
            .map((d, i) => ({ key: String(keys.result[i]), d }))
            .filter(({ d }) => d.userId === userId)
          same = mine.every(({ key, d }) => approved.get(key) === d.rev)
          if (same) for (const { key } of mine) s.delete(key)
        }
        return () => same
      }),
  }
}
