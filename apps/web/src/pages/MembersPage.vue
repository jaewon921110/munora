<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import type { Role } from '@munora/schema'
import { ROLE_LABELS, UI } from '../messages'
import { assignableRoles, canShowControls, useMembers, type Member, type PendingInvite } from '../stores/members'
import { useSession } from '../stores/session'

type Tab = 'members' | 'invites'

const session = useSession()
const store = useMembers()

const tab = ref<Tab>('members')
const notice = ref('')
const inviteEmail = ref('')

const suspended = computed(() => session.membership?.suspended === true)
// 변경 컨트롤을 그릴 역할 목록. 중지 여부는 여기서 보지 않는다. 중지되면 컨트롤만 비활성화한다.
const actorRoles = computed<Role[]>(() => {
  const me = session.membership
  if (me === null || !me.canManageMembers) return []
  return assignableRoles(me.role)
})
// 초대 역할의 기본값은 가장 낮은 권한(시공팀)이다. 초대를 만들 수 있는 사람은 모두 시공팀을 고를 수 있다.
const INVITE_DEFAULT_ROLE: Role = 'staff'
const inviteRole = ref<Role>(INVITE_DEFAULT_ROLE)
// 초대 폼·링크 복사 등 변경을 막을 때 쓴다. 중지 업체나 처리 중이면 모두 끈다.
const changesOff = computed(() => store.busy || suspended.value)

function nameOf(m: Member): string {
  return m.displayName ?? m.email
}

// 본인 행과 고를 수 없는 역할의 행에는 변경 컨트롤을 그리지 않는다.
function showControls(target: { role: Role; userId?: string }): boolean {
  return canShowControls(session.membership, target, session.user?.id)
}

function memberRoleNow(userId: string, fallback: Role): Role {
  return store.members.find((x) => x.userId === userId)?.role ?? fallback
}

// 처리 뒤 안내를 정한다. 실패 안내는 스토어의 error가 이미 보여 준다.
async function settle(action: Promise<void>, done: string): Promise<void> {
  await action
  notice.value = store.error === '' ? done : ''
}

async function changeRole(m: Member, event: Event): Promise<void> {
  const select = event.target as HTMLSelectElement
  const next = select.value as Role
  if (next === m.role) return
  if (!window.confirm(UI.members.confirmRole(nameOf(m), ROLE_LABELS[next]))) {
    select.value = m.role
    return
  }
  await settle(store.setRole(m.userId, next), UI.members.roleChanged)
  // 실패하면 목록의 역할로 되돌린다. 성공하면 새 역할이 그대로 남는다.
  select.value = memberRoleNow(m.userId, m.role)
}

async function removeMember(m: Member): Promise<void> {
  if (!window.confirm(UI.members.confirmRemove(nameOf(m)))) return
  await settle(store.remove(m.userId), UI.members.removed)
}

async function submitInvite(): Promise<void> {
  const address = inviteEmail.value.trim()
  if (address === '' || changesOff.value) return
  notice.value = ''
  await store.invite(address, inviteRole.value)
  if (store.error === '') {
    inviteEmail.value = ''
    inviteRole.value = INVITE_DEFAULT_ROLE
    notice.value = UI.members.inviteCreated
  }
}

async function revokeInvite(i: PendingInvite): Promise<void> {
  if (!window.confirm(UI.members.confirmRevoke(i.email))) return
  await settle(store.revoke(i.id), UI.members.revoked)
}

async function copyLink(): Promise<void> {
  try {
    await navigator.clipboard.writeText(store.inviteLink)
    notice.value = UI.members.copied
  } catch {
    notice.value = UI.members.copyFailed
  }
}

// 링크를 포커스 받으면 전체를 선택해, 복사 버튼이 실패해도 직접 복사할 수 있게 한다.
function selectAll(event: FocusEvent): void {
  const input = event.target as HTMLInputElement
  input.select()
}

onMounted(() => {
  void store.load()
})
</script>

<template>
  <main class="screen">
    <section class="card">
      <div class="row">
        <h1 tabindex="-1">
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
                :value="m.role"
                :aria-label="UI.members.roleSelectLabel(nameOf(m))"
                :disabled="changesOff || !store.canEdit(m.role, m.userId)"
                @change="changeRole(m, $event)"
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
          class="field"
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
