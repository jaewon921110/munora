<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import type { Role } from '@munora/schema'
import { ROLE_LABELS, UI } from '../messages'
import { canShowControls, manageableRoles, useMembers, type Member, type PendingInvite } from '../stores/members'
import { useSession } from '../stores/session'

type Tab = 'members' | 'invites'

const session = useSession()
const store = useMembers()

const tab = ref<Tab>('members')
const notice = ref('')
const inviteEmail = ref('')
const heading = ref<HTMLElement | null>(null)
// 역할 select에서 골랐지만 아직 확인·적용하지 않은 값(구성원 userId -> 역할)
const staged = ref<Record<string, Role>>({})

const suspended = computed(() => session.membership?.suspended === true)
// 변경 컨트롤을 그릴 역할 목록. 고를 역할이 없으면 초대 폼을 그리지 않는다. 중지 여부는 여기서 보지 않는다.
const actorRoles = computed<Role[]>(() => manageableRoles(session.membership))
// 초대 역할의 기본값은 가장 낮은 권한(시공팀)이다. 초대를 만들 수 있는 사람은 모두 시공팀을 고를 수 있다.
const INVITE_DEFAULT_ROLE: Role = 'staff'
const inviteRole = ref<Role>(INVITE_DEFAULT_ROLE)
// 초대 폼·링크 복사 등 변경을 막을 때 쓴다. 중지 업체나 처리 중이면 모두 끈다.
const changesOff = computed(() => store.busy || suspended.value)

// 탭을 바꾸면 이전 탭의 성공 안내와 아직 적용하지 않은 역할 선택을 버린다.
watch(tab, () => {
  notice.value = ''
  staged.value = {}
})

function nameOf(m: Member): string {
  return m.displayName ?? m.email
}

// 포커스를 되돌릴 요소의 id. 행 안의 조작 요소마다 고유하다.
function roleId(m: Member): string {
  return `member-role-${m.userId}`
}
function removeId(m: Member): string {
  return `member-remove-${m.userId}`
}
function revokeId(i: PendingInvite): string {
  return `invite-revoke-${i.id}`
}

// 본인 행과 고를 수 없는 역할의 행에는 변경 컨트롤을 그리지 않는다.
function showControls(target: { role: Role; userId?: string }): boolean {
  return canShowControls(session.membership, target, session.user?.id)
}

function stagedRole(m: Member): Role {
  return staged.value[m.userId] ?? m.role
}

function unstage(userId: string): void {
  staged.value = Object.fromEntries(Object.entries(staged.value).filter(([id]) => id !== userId))
}

// 역할 select는 값만 기억한다. 방향키를 누를 때마다 확인 창이 뜨지 않도록 확인은 변경 버튼에서 한다.
function stageRole(m: Member, event: Event): void {
  const next = (event.target as HTMLSelectElement).value as Role
  if (next === m.role) {
    unstage(m.userId)
  } else {
    staged.value = { ...staged.value, [m.userId]: next }
  }
}

// 같은 안내를 다시 내도 읽히도록, 먼저 지우고 DOM이 바뀐 뒤에 적는다.
async function clearNotice(): Promise<void> {
  notice.value = ''
  await nextTick()
}

// 처리 중에는 요소가 비활성화돼 포커스가 body로 떨어진다. 다시 그려진 뒤 지정한 요소로 옮기고, 없으면 제목으로 간다.
async function focusAfter(id: string | null): Promise<void> {
  await nextTick()
  const el = id === null ? null : document.getElementById(id)
  if (el !== null) el.focus()
  else heading.value?.focus()
}

// 처리 뒤 안내와 포커스를 정한다. 실패 안내는 스토어의 error가 이미 보여 준다.
async function settle(act: () => Promise<void>, done: string, onSuccess: string | null, onFailure: string): Promise<void> {
  await clearNotice()
  await act()
  const ok = store.error === ''
  notice.value = ok ? done : ''
  await focusAfter(ok ? onSuccess : onFailure)
}

async function applyRole(m: Member): Promise<void> {
  const next = staged.value[m.userId]
  if (next === undefined) return
  if (!window.confirm(UI.members.confirmRole(nameOf(m), ROLE_LABELS[next]))) {
    unstage(m.userId)
    await focusAfter(roleId(m))
    return
  }
  await settle(
    async () => {
      await store.setRole(m.userId, next)
      unstage(m.userId)
    },
    UI.members.roleChanged,
    roleId(m),
    roleId(m),
  )
}

// 사진 일괄 내려받기 허용. 사장·관리자는 늘 가능해 체크 칸을 두지 않는다
function canToggleDownload(m: Member): boolean {
  // 관리자는 역할로 켜져 있다. 꺼 둔 채 승격한 관리자만 다시 켤 수 있게 보인다
  const adjustable = m.role === 'counselor' || m.role === 'staff' || (m.role === 'admin' && !store.downloaders.has(m.userId))
  // 읽기 전에는 켜짐·꺼짐을 알 수 없어 보이지 않는다
  return showControls(m) && adjustable && store.downloadersLoaded && session.membership?.can.download === true
}
onMounted(() => void store.readDownloaders())

async function toggleDownload(m: Member, event: Event): Promise<void> {
  const on = (event.target as HTMLInputElement).checked
  await settle(() => store.setDownload(m.userId, on), UI.members.downloadChanged, null, roleId(m))
}

async function removeMember(m: Member): Promise<void> {
  if (!window.confirm(UI.members.confirmRemove(nameOf(m)))) return
  await settle(() => store.remove(m.userId), UI.members.removed, null, removeId(m))
}

async function submitInvite(): Promise<void> {
  const address = inviteEmail.value.trim()
  if (address === '' || changesOff.value) return
  await settle(
    async () => {
      await store.invite(address, inviteRole.value)
      if (store.error === '') {
        inviteEmail.value = ''
        inviteRole.value = INVITE_DEFAULT_ROLE
      }
    },
    UI.members.inviteCreated,
    'invite-link',
    'invite-email',
  )
}

async function revokeInvite(i: PendingInvite): Promise<void> {
  if (!window.confirm(UI.members.confirmRevoke(i.email))) return
  await settle(() => store.revoke(i.id), UI.members.revoked, null, revokeId(i))
}

async function copyLink(): Promise<void> {
  await clearNotice()
  let text: string
  try {
    await navigator.clipboard.writeText(store.inviteLink)
    text = UI.members.copied
  } catch {
    text = UI.members.copyFailed
  }
  notice.value = text
}

// 링크를 포커스 받으면 전체를 선택해, 복사 버튼이 실패해도 직접 복사할 수 있게 한다.
function selectAll(event: FocusEvent): void {
  const input = event.target as HTMLInputElement
  input.select()
}

onMounted(() => {
  void store.load()
})

// 평문 초대 링크는 이 화면을 떠나면 남기지 않는다.
onUnmounted(() => {
  store.clearInviteLink()
})
</script>

<template>
  <main class="screen">
    <section class="card">
      <div class="row">
        <h1
          ref="heading"
          tabindex="-1"
        >
          {{ UI.members.heading }}
        </h1>
        <RouterLink
          class="button-link"
          to="/"
        >
          {{ UI.members.home }}
        </RouterLink>
      </div>

      <div
        class="segmented"
        role="group"
        :aria-label="UI.members.tabGroup"
      >
        <button
          type="button"
          :aria-pressed="tab === 'members'"
          @click="tab = 'members'"
        >
          {{ UI.members.tabMembers }}
        </button>
        <button
          type="button"
          :aria-pressed="tab === 'invites'"
          @click="tab = 'invites'"
        >
          {{ UI.members.tabInvites }}
        </button>
      </div>

      <p
        v-if="suspended"
        class="notice"
      >
        {{ UI.members.suspended }}
      </p>

      <div role="status">
        <p v-if="store.loading">
          {{ UI.members.loading }}
        </p>
        <p v-if="store.busy">
          {{ UI.common.processing }}
        </p>
        <p v-if="notice">
          {{ notice }}
        </p>
      </div>
      <div role="alert">
        <p
          v-if="store.error"
          class="alert"
        >
          {{ store.error }}
        </p>
        <p
          v-if="store.downloadersError"
          class="alert"
        >
          {{ store.downloadersError }}
          <button
            type="button"
            class="secondary"
            @click="store.readDownloaders()"
          >
            {{ UI.members.retryLoad }}
          </button>
        </p>
      </div>

      <template v-if="tab === 'members'">
        <ul
          v-if="store.members.length > 0"
          class="list"
        >
          <li
            v-for="m in store.members"
            :key="m.userId"
            class="row"
          >
            <div class="row-main">
              <p class="row-title">
                {{ nameOf(m) }}
                <span v-if="m.userId === session.user?.id">{{ UI.members.me }}</span>
              </p>
              <p
                v-if="m.displayName"
                class="row-sub"
              >
                {{ m.email }}
              </p>
            </div>
            <div
              v-if="showControls(m)"
              class="row-actions"
            >
              <select
                :id="roleId(m)"
                :value="stagedRole(m)"
                :aria-label="UI.members.roleSelectLabel(nameOf(m))"
                :disabled="changesOff || !store.canEdit(m.role, m.userId)"
                @change="stageRole(m, $event)"
              >
                <option
                  v-for="r in actorRoles"
                  :key="r"
                  :value="r"
                >
                  {{ ROLE_LABELS[r] }}
                </option>
              </select>
              <button
                v-if="stagedRole(m) !== m.role"
                type="button"
                class="secondary"
                :aria-label="UI.members.roleApplyLabel(nameOf(m))"
                :disabled="changesOff || !store.canEdit(m.role, m.userId)"
                @click="applyRole(m)"
              >
                {{ UI.members.roleApply }}
              </button>
              <label v-if="canToggleDownload(m)">
                <input
                  type="checkbox"
                  :checked="store.downloaders.has(m.userId)"
                  :disabled="changesOff || !store.canEdit(m.role, m.userId)"
                  @change="toggleDownload(m, $event)"
                >
                {{ UI.members.download }}
              </label>
              <p
                v-if="canToggleDownload(m)"
                class="hint"
              >
                {{ UI.members.downloadHint }}
              </p>
              <button
                :id="removeId(m)"
                type="button"
                class="secondary"
                :aria-label="UI.members.removeLabel(nameOf(m))"
                :disabled="changesOff || !store.canEdit(m.role, m.userId)"
                @click="removeMember(m)"
              >
                {{ UI.members.remove }}
              </button>
            </div>
            <span
              v-else
              class="row-role"
            >
              {{ ROLE_LABELS[m.role] }}
            </span>
          </li>
        </ul>
        <p v-else-if="!store.loading && !store.error">
          {{ UI.members.emptyMembers }}
        </p>
      </template>

      <template v-else>
        <form
          v-if="actorRoles.length > 0"
          class="invite-form"
          @submit.prevent="submitInvite"
        >
          <div class="field">
            <label for="invite-email">{{ UI.common.email }}</label>
            <input
              id="invite-email"
              v-model="inviteEmail"
              type="email"
              autocomplete="off"
              required
              :disabled="changesOff"
            >
          </div>
          <div class="field">
            <label for="invite-role">{{ UI.members.roleLabel }}</label>
            <select
              id="invite-role"
              v-model="inviteRole"
              :disabled="changesOff"
            >
              <option
                v-for="r in actorRoles"
                :key="r"
                :value="r"
              >
                {{ ROLE_LABELS[r] }}
              </option>
            </select>
          </div>
          <button
            type="submit"
            class="primary"
            :disabled="changesOff"
            :aria-busy="store.busy"
          >
            {{ store.busy ? UI.common.processing : UI.members.inviteSubmit }}
          </button>
        </form>

        <div
          v-if="store.inviteLink"
          class="field invite-link"
        >
          <label for="invite-link">{{ UI.members.linkLabel }}</label>
          <input
            id="invite-link"
            :value="store.inviteLink"
            readonly
            @focus="selectAll"
          >
          <button
            type="button"
            class="secondary"
            @click="copyLink"
          >
            {{ UI.members.copy }}
          </button>
        </div>

        <p>
          {{ UI.members.pendingCount(store.invites.length) }}
        </p>
        <ul
          v-if="store.invites.length > 0"
          class="list"
        >
          <li
            v-for="i in store.invites"
            :key="i.id"
            class="row"
          >
            <div class="row-main">
              <p class="row-title">
                {{ i.email }}
              </p>
              <p class="row-sub">
                {{ ROLE_LABELS[i.role] }} · {{ UI.members.expiresUntil(i.expiresAt) }}
              </p>
            </div>
            <button
              v-if="showControls(i)"
              :id="revokeId(i)"
              type="button"
              class="secondary"
              :aria-label="UI.members.revokeLabel(i.email)"
              :disabled="changesOff"
              @click="revokeInvite(i)"
            >
              {{ UI.members.revoke }}
            </button>
          </li>
        </ul>
        <p v-else-if="!store.loading && !store.error">
          {{ UI.members.emptyInvites }}
        </p>
      </template>
    </section>
  </main>
</template>

<style scoped>
/* 초대 만들기 버튼과 초대 링크 사이를 띄운다 */
.invite-link {
  margin-top: 16px;
}
</style>
