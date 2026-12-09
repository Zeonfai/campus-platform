<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue';
import { useRouter } from 'vue-router';
import type { components } from '@campus/contracts/api';
import { PublicApiError, useSession } from '../d/session';

type Policy = components['schemas']['ApprovalPolicy'];
type PolicyInput = components['schemas']['ApprovalPolicyInput'];
type PolicyStep = components['schemas']['ApprovalPolicyStep'];
type Role = components['schemas']['Role'];
type Scope = PolicyStep['scope'];
type DraftStep = { roleId: string; scope: Scope };

const session = useSession();
const router = useRouter();
const permissions = computed(() => session.user?.permissions ?? []);
const canRead = computed(
  () =>
    permissions.value.includes('m2.policies.read') ||
    permissions.value.includes('m2.policies.write'),
);
const canWrite = computed(() => permissions.value.includes('m2.policies.write'));
const canReadRoles = computed(() => permissions.value.includes('d.roles.read'));

const policies = ref<Policy[]>([]);
const roles = ref<Role[]>([]);
const cursor = ref<string | null>(null);
const listBusy = ref(false);
const saving = ref(false);
const error = ref('');
const notice = ref('');
const editingId = ref('');
const creating = ref(false);
const draftRevision = ref<number>();
const stale = ref(false);
const form = reactive({
  id: '',
  name: '',
  timeoutMinutes: 2880,
  steps: [] as DraftStep[],
});
const keys = new Map<string, string>();
let generation = 0;

const scopeOptions: { value: Scope; label: string }[] = [
  { value: 'DEPARTMENT', label: '申请人所属院系' },
  { value: 'MANAGED_ROOMS', label: '所管理的教室' },
  { value: 'ALL', label: '全部范围' },
];
const scopeLabel = (value: string): string =>
  scopeOptions.find((item) => item.value === value)?.label ?? value;
const roleOptions = computed(() => {
  const options = new Map(roles.value.map((role) => [role.id, role.name]));
  for (const step of form.steps) {
    if (step.roleId && !options.has(step.roleId)) options.set(step.roleId, step.roleId);
  }
  return [...options.entries()].map(([id, name]) => ({ id, name }));
});
const editorTitle = computed(() => {
  if (creating.value) return '新建审批政策';
  if (!editingId.value) return '选择政策';
  return `编辑政策 · 当前版本 v${draftRevision.value ?? '?'}`;
});
const canSave = computed(
  () =>
    canWrite.value &&
    !saving.value &&
    !stale.value &&
    Boolean(form.id.trim()) &&
    Boolean(form.name.trim()) &&
    Number.isInteger(form.timeoutMinutes) &&
    form.timeoutMinutes >= 1 &&
    form.timeoutMinutes <= 10080 &&
    form.steps.length >= 2 &&
    form.steps.length <= 10 &&
    form.steps.every((step) => Boolean(step.roleId.trim())),
);

function showError(failure: unknown): void {
  if (failure instanceof PublicApiError) {
    error.value =
      failure.status === 403
        ? '当前账号没有此政策的读取权限，或不在允许的管理范围内。'
        : failure.status === 409
          ? '政策已被其他人更新，请重新载入最新版本。'
          : failure.message;
  } else {
    error.value = '暂时无法连接服务，请刷新后重试。';
  }
}
function upsert(policy: Policy): void {
  const existing = policies.value.find((item) => item.id === policy.id);
  policies.value = existing
    ? policies.value.map((item) => (item.id === policy.id ? policy : item))
    : [...policies.value, policy];
}
function fill(policy: Policy): void {
  form.id = policy.id;
  form.name = policy.name;
  form.timeoutMinutes = policy.timeoutMinutes;
  form.steps = policy.steps.map((step) => ({ roleId: step.roleId, scope: step.scope }));
}
function resetForm(): void {
  editingId.value = '';
  creating.value = false;
  draftRevision.value = undefined;
  stale.value = false;
  form.id = '';
  form.name = '';
  form.timeoutMinutes = 2880;
  form.steps = [
    { roleId: '', scope: 'DEPARTMENT' },
    { roleId: '', scope: 'MANAGED_ROOMS' },
  ];
}
function startCreate(): void {
  resetForm();
  creating.value = true;
  notice.value = '';
  error.value = '';
}
function editPolicy(policy: Policy): void {
  if (!Number.isInteger(policy.revision) || policy.revision < 1) {
    error.value = '缺少政策版本，请刷新列表后重新选择。';
    return;
  }
  editingId.value = policy.id;
  creating.value = false;
  draftRevision.value = policy.revision;
  stale.value = false;
  fill(policy);
  error.value = '';
  notice.value = '';
}
function addStep(): void {
  if (form.steps.length >= 10) return;
  form.steps.push({
    roleId: '',
    scope: form.steps.length === 0 ? 'DEPARTMENT' : 'MANAGED_ROOMS',
  });
}
function removeStep(index: number): void {
  if (form.steps.length <= 2) return;
  form.steps.splice(index, 1);
}
function validate(): string {
  const id = form.id.trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(id) || id.includes('..'))
    return '政策编号只能使用字母、数字、点、下划线或连字符，且不能包含连续的点。';
  if (!form.name.trim() || form.name.trim().length > 200) return '政策名称需为 1–200 个字符。';
  if (
    !Number.isInteger(form.timeoutMinutes) ||
    form.timeoutMinutes < 1 ||
    form.timeoutMinutes > 10080
  )
    return '审批时限需为 1–10080 分钟的整数。';
  if (form.steps.length < 2 || form.steps.length > 10) return '审批步骤需为 2–10 级。';
  const seen = new Set<string>();
  for (const step of form.steps) {
    const roleId = step.roleId.trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(roleId) || roleId.includes('..'))
      return '每一级都需要填写合法的角色编号。';
    if (seen.has(roleId)) return '不同审批步骤不能使用同一个角色。';
    seen.add(roleId);
  }
  return '';
}
async function loadPolicies(more = false): Promise<void> {
  if (!canRead.value || listBusy.value) return;
  const version = generation;
  listBusy.value = true;
  try {
    const query = new URLSearchParams({ limit: '100' });
    if (more && cursor.value) query.set('cursor', cursor.value);
    const result = await session.request<components['schemas']['ApprovalPolicyPage']>(
      `/api/v1/approval-policies?${query}`,
    );
    if (version !== generation) return;
    policies.value = more
      ? [...new Map([...policies.value, ...result.items].map((item) => [item.id, item])).values()]
      : result.items;
    cursor.value = result.nextCursor;
  } catch (failure) {
    if (version === generation) showError(failure);
  } finally {
    if (version === generation) listBusy.value = false;
  }
}
async function loadRoles(): Promise<void> {
  if (!canReadRoles.value) return;
  try {
    const result = await session.request<{ items: Role[]; nextCursor: string | null }>(
      '/api/v1/roles?limit=100',
    );
    roles.value = result.items;
  } catch {
    // Role names are a convenience; the editor still accepts a role id.
  }
}
async function reloadLatest(): Promise<void> {
  const id = editingId.value;
  await loadPolicies();
  const latest = policies.value.find((item) => item.id === id);
  if (latest) {
    editPolicy(latest);
    notice.value = '已载入最新版本；刚才未保存的草稿已丢弃。';
  } else {
    resetForm();
    notice.value = '该政策已不在列表中，请重新选择。';
  }
}
async function save(): Promise<void> {
  if (!canSave.value) return;
  const problem = validate();
  if (problem) {
    error.value = problem;
    return;
  }
  const payload: PolicyInput = {
    id: form.id.trim(),
    name: form.name.trim(),
    timeoutMinutes: form.timeoutMinutes,
    steps: form.steps.map((step) => ({ roleId: step.roleId.trim(), scope: step.scope })),
    expectedRevision: draftRevision.value ?? 0,
  };
  const fingerprint = JSON.stringify(payload);
  let key = keys.get(fingerprint);
  if (!key) {
    key = crypto.randomUUID();
    keys.set(fingerprint, key);
  }
  const version = generation;
  saving.value = true;
  error.value = '';
  notice.value = '';
  try {
    const result = await session.request<Policy>(
      `/api/v1/approval-policies/${encodeURIComponent(payload.id)}`,
      {
        method: 'PUT',
        headers: { 'content-type': 'application/json', 'idempotency-key': key },
        body: JSON.stringify(payload),
      },
    );
    if (version !== generation) return;
    keys.delete(fingerprint);
    upsert(result);
    editingId.value = result.id;
    creating.value = false;
    draftRevision.value = result.revision;
    stale.value = false;
    fill(result);
    notice.value = `政策已保存为版本 v${result.revision}；只影响之后提交的申请，旧申请保留提交时的步骤快照。`;
  } catch (failure) {
    if (version !== generation) return;
    if (failure instanceof PublicApiError && failure.status === 409) {
      stale.value = true;
      draftRevision.value = undefined;
      error.value =
        '政策已被其他人更新，当前草稿已失效。请点击“重新载入最新版本”，确认最新内容后再编辑；系统不会把旧输入自动配到新版本。';
      await loadPolicies();
      return;
    }
    if (failure instanceof PublicApiError) {
      error.value =
        failure.status === 403
          ? '当前账号没有政策写入权限（需要 m2.policies.write，且范围为全部）。'
          : failure.status === 422
            ? '政策内容不符合后端规则（例如步骤角色重复或范围不合法），请检查后重试。'
            : failure.status === 400
              ? '政策编号或输入格式不合法。'
              : failure.status >= 500
                ? '保存结果尚未确认，请刷新列表；重试时保持相同内容。'
                : failure.message;
    } else {
      error.value = '保存结果尚未确认，请刷新列表；重试时保持相同内容。';
    }
  } finally {
    if (version === generation) saving.value = false;
  }
}
async function refresh(): Promise<void> {
  error.value = '';
  await loadPolicies();
}
onMounted(() => {
  if (!session.loggedIn) {
    void router.replace('/login');
    return;
  }
  if (!canRead.value) {
    error.value = '当前账号没有查看审批政策的权限。';
    return;
  }
  resetForm();
  void Promise.all([loadPolicies(), loadRoles()]);
});
onBeforeUnmount(() => {
  generation++;
  keys.clear();
});
</script>

<template>
  <header class="page-header">
    <p class="eyebrow">M2 · APPROVAL POLICY</p>
    <h1>审批政策</h1>
    <p>按版本维护整教室申请的审批级别、角色、范围和时限。</p>
  </header>
  <p class="notice">
    保存会追加新版本，不改写已提交申请的快照。新政策只影响之后提交的申请；旧申请仍按提交时的步骤执行。
  </p>
  <p v-if="error" class="form-error" role="alert">{{ error }}</p>
  <p v-if="notice" role="status">{{ notice }}</p>

  <section v-if="canRead" class="panel admin-panel">
    <div class="panel-heading">
      <h2>政策版本</h2>
      <button class="secondary-button" :disabled="listBusy || saving" @click="refresh">
        {{ listBusy ? '读取中…' : '刷新列表' }}
      </button>
    </div>
    <p v-if="!listBusy && !policies.length" class="muted">当前没有可显示的政策。</p>
    <article v-for="policy in policies" :key="policy.id" class="booking-row">
      <div>
        <strong>{{ policy.name }}</strong>
        <p>
          版本 v{{ policy.revision }} · 时限 {{ policy.timeoutMinutes }} 分钟 ·
          {{ policy.steps.length }} 级审批
        </p>
        <p class="muted">
          {{ policy.id }} ·
          {{ policy.steps.map((step) => scopeLabel(step.scope)).join(' → ') }}
        </p>
      </div>
      <button
        v-if="canWrite"
        class="secondary-button"
        :disabled="saving || listBusy"
        @click="editPolicy(policy)"
      >
        编辑
      </button>
    </article>
    <button
      v-if="cursor"
      class="secondary-button"
      :disabled="listBusy || saving"
      @click="loadPolicies(true)"
    >
      加载更多政策
    </button>
  </section>

  <section v-if="canWrite" class="panel admin-panel">
    <div class="panel-heading">
      <h2>{{ editorTitle }}</h2>
      <button class="secondary-button" :disabled="saving" @click="startCreate">新建政策</button>
    </div>
    <p v-if="stale" class="form-error">
      当前草稿基于旧版本，已不能保存。请先重新载入最新版本，再决定是否修改。
    </p>
    <p v-if="!editingId && !creating" class="muted">从上方列表选择一条政策，或新建一条政策。</p>
    <form v-if="editingId || creating" class="admin-form" @submit.prevent="save">
      <label>
        政策编号
        <input
          v-model="form.id"
          :disabled="Boolean(editingId) || saving"
          required
          maxlength="100"
          placeholder="例如 default"
        />
      </label>
      <label>
        政策名称
        <input v-model="form.name" :disabled="saving" required maxlength="200" />
      </label>
      <label>
        总时限（分钟）
        <input
          v-model.number="form.timeoutMinutes"
          type="number"
          min="1"
          max="10080"
          step="1"
          :disabled="saving"
          required
        />
      </label>
      <fieldset :disabled="saving">
        <legend>审批步骤（2–10 级，按顺序执行）</legend>
        <p class="muted">
          每一步的角色必须不同；部门和教室范围会在审批时重新核对，旧快照不会让被撤权的人继续操作。
        </p>
        <div v-for="(step, index) in form.steps" :key="index" class="policy-step-editor">
          <strong>第 {{ index + 1 }} 级</strong>
          <label v-if="canReadRoles && roleOptions.length">
            角色
            <select v-model="step.roleId" :disabled="saving" required>
              <option disabled value="">请选择角色</option>
              <option v-for="role in roleOptions" :key="role.id" :value="role.id">
                {{ role.name }} · {{ role.id }}
              </option>
            </select>
          </label>
          <label v-else>
            角色编号
            <input
              v-model="step.roleId"
              :disabled="saving"
              required
              maxlength="100"
              placeholder="例如 demo-role-department"
            />
          </label>
          <label>
            范围
            <select v-model="step.scope" :disabled="saving">
              <option v-for="option in scopeOptions" :key="option.value" :value="option.value">
                {{ option.label }}
              </option>
            </select>
          </label>
          <button
            class="secondary-button"
            type="button"
            :disabled="saving || form.steps.length <= 2"
            @click="removeStep(index)"
          >
            删除本级
          </button>
        </div>
        <button
          class="secondary-button"
          type="button"
          :disabled="saving || form.steps.length >= 10"
          @click="addStep"
        >
          增加一级
        </button>
      </fieldset>
      <div class="admin-actions">
        <button class="primary-button" type="submit" :disabled="!canSave">
          {{ saving ? '正在保存…' : '保存并追加版本' }}
        </button>
        <button
          v-if="stale"
          class="secondary-button"
          type="button"
          :disabled="saving || listBusy"
          @click="reloadLatest"
        >
          重新载入最新版本
        </button>
        <button
          v-if="creating"
          class="secondary-button"
          type="button"
          :disabled="saving"
          @click="resetForm"
        >
          取消新建
        </button>
      </div>
    </form>
  </section>
</template>

<style scoped>
.policy-step-editor {
  display: grid;
  grid-template-columns: 64px minmax(0, 1.4fr) minmax(0, 1fr) auto;
  gap: 12px;
  align-items: end;
  padding: 14px 0;
  border-top: 1px solid #e1e8ed;
}
.policy-step-editor strong {
  padding-bottom: 10px;
  font-size: 14px;
  color: #475569;
}
.policy-step-editor label {
  display: grid;
  gap: 6px;
  font-size: 14px;
}
.policy-step-editor input,
.policy-step-editor select {
  width: 100%;
  min-height: 42px;
  padding: 10px 12px;
  border: 1px solid #b7c8d0;
  border-radius: 6px;
  font: inherit;
}
.policy-step-editor .secondary-button {
  margin: 0;
}
@media (max-width: 720px) {
  .policy-step-editor {
    grid-template-columns: 1fr;
  }
  .policy-step-editor strong {
    padding-bottom: 0;
  }
}
</style>
