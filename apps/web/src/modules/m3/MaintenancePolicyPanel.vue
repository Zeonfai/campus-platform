<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import type { components } from '@campus/contracts/api';
import { PublicApiError, useSession } from '../d/session';

type Policy = components['schemas']['MaintenancePolicy'];
type PolicyInput = components['schemas']['MaintenancePolicyInput'];

const props = defineProps<{
  policies: Policy[];
  cursor: string | null;
  busy: boolean;
  canWrite: boolean;
}>();

const emit = defineEmits<{
  refresh: [];
  loadMore: [];
  saved: [];
}>();

const session = useSession();
const mode = ref<'create' | 'edit'>('create');
const policyId = ref('');
const name = ref('');
const responseMinutes = ref(1440);
const repairMinutes = ref(2880);
const acceptanceMinutes = ref(1440);
const draftRevision = ref<number | undefined>();
const draftStale = ref(false);
const saving = ref(false);
const error = ref('');
const notice = ref('');
const keys = new Map<string, string>();
let generation = 0;

const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const draftReady = computed(
  () => mode.value === 'create' || (draftRevision.value !== undefined && !draftStale.value),
);

function formatDuration(minutes: number): string {
  if (!Number.isFinite(minutes) || minutes < 1) return '';
  if (minutes % 1440 === 0) return `${minutes} 分钟（${minutes / 1440} 天）`;
  if (minutes % 60 === 0) return `${minutes} 分钟（${minutes / 60} 小时）`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return hours > 0 ? `${minutes} 分钟（${hours} 小时 ${rest} 分钟）` : `${minutes} 分钟`;
}

function beginEdit(item: Policy): void {
  mode.value = 'edit';
  policyId.value = item.id;
  name.value = item.name;
  responseMinutes.value = item.responseMinutes;
  repairMinutes.value = item.repairMinutes;
  acceptanceMinutes.value = item.acceptanceMinutes;
  draftRevision.value = item.revision;
  draftStale.value = false;
  error.value = '';
  notice.value = '';
}

function resetCreate(): void {
  mode.value = 'create';
  policyId.value = '';
  name.value = '';
  responseMinutes.value = 1440;
  repairMinutes.value = 2880;
  acceptanceMinutes.value = 1440;
  draftRevision.value = undefined;
  draftStale.value = false;
  error.value = '';
}

function validateMinutes(label: string, value: number): string | null {
  if (!Number.isInteger(value) || value < 1 || value > 43200) {
    return `${label}须为 1 至 43200 分钟之间的整数（最长 30 天）`;
  }
  return null;
}

async function savePolicy(): Promise<void> {
  if (saving.value || !props.canWrite) return;
  if (mode.value === 'edit' && !draftReady.value) {
    error.value = '编辑草稿版本已失效，请从最新列表重新点击“编辑”载入最新数据后再保存。';
    return;
  }
  const cleanId = policyId.value.trim();
  const cleanName = name.value.trim();
  if (!SAFE_ID.test(cleanId) || cleanId.includes('..')) {
    error.value = '政策编号须以字母或数字开头，仅允许字母、数字、点、下划线和短横线（不含 ..）';
    return;
  }
  if (!cleanName || cleanName.length > 200) {
    error.value = '请填写 1 至 200 字符的政策名称';
    return;
  }
  for (const [label, value] of [
    ['响应派单时限', Number(responseMinutes.value)],
    ['维修处理时限', Number(repairMinutes.value)],
    ['完工验收时限', Number(acceptanceMinutes.value)],
  ] as const) {
    const issue = validateMinutes(label, value);
    if (issue) {
      error.value = issue;
      return;
    }
  }
  const expectedRevision = mode.value === 'edit' ? (draftRevision.value ?? 0) : 0;
  const payload: PolicyInput = {
    id: cleanId,
    name: cleanName,
    responseMinutes: Number(responseMinutes.value),
    repairMinutes: Number(repairMinutes.value),
    acceptanceMinutes: Number(acceptanceMinutes.value),
    expectedRevision,
  };
  const fingerprint = JSON.stringify([cleanId, payload]);
  const key = keys.get(fingerprint) ?? crypto.randomUUID();
  keys.set(fingerprint, key);

  const version = generation;
  saving.value = true;
  error.value = '';
  notice.value = '';
  try {
    const result = await session.request<Policy>(
      `/api/v1/maintenance-policies/${encodeURIComponent(cleanId)}`,
      {
        method: 'PUT',
        headers: { 'content-type': 'application/json', 'idempotency-key': key },
        body: JSON.stringify(payload),
      },
    );
    if (version !== generation) return;
    keys.delete(fingerprint);
    beginEdit(result);
    notice.value = `政策“${result.name}”已保存为版本 v${result.revision}；仅对之后新建的报修工单生效，已有工单保持原政策快照。`;
    emit('saved');
  } catch (failure) {
    if (version !== generation) return;
    if (failure instanceof PublicApiError) {
      if (failure.status === 409) {
        if (mode.value === 'edit') draftStale.value = true;
        error.value =
          mode.value === 'edit'
            ? '政策版本已变更或存在冲突。当前输入已保留供对照，保存已停用；请刷新并在列表重新点击“编辑”载入最新版本后再提交。'
            : '政策编号已存在或发生冲突，请检查列表并更换编号，或从列表中选择已有政策编辑。';
        emit('refresh');
      } else if (failure.status === 403) {
        error.value = '当前账号没有全域维护政策编辑权限（需 ALL 范围的 m3.policies.write）。';
      } else {
        error.value = failure.message;
      }
    } else {
      error.value = '保存结果尚未确认，请刷新政策列表；如确认未生效请保持原内容重试。';
    }
  } finally {
    if (version === generation) saving.value = false;
  }
}

watch(
  () => session.loggedIn,
  (loggedIn) => {
    if (!loggedIn) {
      generation++;
      keys.clear();
      resetCreate();
      notice.value = '';
    }
  },
);

onBeforeUnmount(() => {
  generation++;
  keys.clear();
});
</script>

<template>
  <section class="panel work-order-panel" aria-label="维修 SLA 处理政策">
    <div class="panel-heading">
      <h2>维修 SLA 处理政策</h2>
      <div class="policy-head-actions">
        <button
          v-if="canWrite && mode === 'edit'"
          type="button"
          class="secondary-button"
          :disabled="saving || busy"
          @click="resetCreate"
        >
          新建政策
        </button>
        <button
          type="button"
          class="secondary-button"
          :disabled="busy || saving"
          @click="emit('refresh')"
        >
          {{ busy ? '刷新中…' : '刷新政策' }}
        </button>
      </div>
    </div>
    <p class="muted">
      每次更新政策都会创建新的不可变版本，仅影响之后新建的报修工单；已提交工单继续按提交时的政策快照执行，超时升级记录保留在工单历史中且已接入站内通知。
    </p>
    <p v-if="error" class="form-error" role="alert">{{ error }}</p>
    <p v-if="notice" class="notice" role="status">{{ notice }}</p>
    <p v-if="!busy && !policies.length" class="muted">暂无可查看的处理政策。</p>

    <article v-for="policy in policies" :key="policy.id" class="booking-row">
      <div>
        <strong>{{ policy.name }}</strong>
        <p class="muted">编号：{{ policy.id }} · 当前版本 v{{ policy.revision }}</p>
        <p>
          响应派单 {{ formatDuration(policy.responseMinutes) }} · 维修处理
          {{ formatDuration(policy.repairMinutes) }} · 完工验收
          {{ formatDuration(policy.acceptanceMinutes) }}
        </p>
      </div>
      <button
        v-if="canWrite"
        type="button"
        class="secondary-button"
        :disabled="saving || busy"
        @click="beginEdit(policy)"
      >
        编辑
      </button>
    </article>

    <button
      v-if="cursor"
      type="button"
      class="secondary-button"
      :disabled="busy || saving"
      @click="emit('loadMore')"
    >
      加载更多政策
    </button>

    <form v-if="canWrite" class="policy-editor" @submit.prevent="savePolicy">
      <h3>
        {{ mode === 'edit' ? `编辑维护政策（基于版本 v${draftRevision}）` : '新建维护政策' }}
      </h3>
      <p v-if="draftStale" class="form-error" role="alert">
        编辑草稿已因并发版本冲突失效；下方输入仅保留供对照，保存按钮已停用，请先从上方最新列表重新点击“编辑”。
      </p>
      <div class="policy-grid">
        <label>
          政策编号
          <input
            v-model="policyId"
            maxlength="100"
            required
            :disabled="saving || mode === 'edit'"
            placeholder="如 urgent-electrical"
            autocomplete="off"
          />
          <small class="muted">
            {{
              mode === 'edit'
                ? '编辑既有政策时编号固定，保存将生成新版本号'
                : '仅允许字母、数字、.、_、-，创建后固定'
            }}
          </small>
        </label>
        <label>
          政策名称
          <input
            v-model="name"
            maxlength="200"
            required
            :disabled="saving"
            placeholder="如 强电紧急维修 SLA"
          />
        </label>
        <label>
          响应派单时限（分钟）
          <input
            v-model.number="responseMinutes"
            type="number"
            min="1"
            max="43200"
            step="1"
            required
            :disabled="saving"
          />
          <small class="muted">{{
            formatDuration(Number(responseMinutes)) || '1～43200 分钟'
          }}</small>
        </label>
        <label>
          维修处理时限（分钟）
          <input
            v-model.number="repairMinutes"
            type="number"
            min="1"
            max="43200"
            step="1"
            required
            :disabled="saving"
          />
          <small class="muted">{{
            formatDuration(Number(repairMinutes)) || '1～43200 分钟'
          }}</small>
        </label>
        <label>
          完工验收时限（分钟）
          <input
            v-model.number="acceptanceMinutes"
            type="number"
            min="1"
            max="43200"
            step="1"
            required
            :disabled="saving"
          />
          <small class="muted">
            {{ formatDuration(Number(acceptanceMinutes)) || '1～43200 分钟' }}
          </small>
        </label>
      </div>
      <div class="policy-actions">
        <button
          class="primary-button"
          type="submit"
          :disabled="saving || busy || (mode === 'edit' && !draftReady)"
        >
          {{ saving ? '正在保存…' : mode === 'edit' ? '保存为新版本' : '创建政策' }}
        </button>
        <button
          v-if="mode === 'edit'"
          type="button"
          class="secondary-button"
          :disabled="saving"
          @click="resetCreate"
        >
          改为新建
        </button>
      </div>
    </form>
  </section>
</template>

<style scoped>
.policy-head-actions,
.policy-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
}
.policy-actions .primary-button {
  margin-top: 0;
}
.policy-editor {
  margin-top: 22px;
  padding-top: 18px;
  border-top: 1px solid #e1e8ed;
  display: grid;
  gap: 14px;
}
.policy-editor h3 {
  margin: 0;
}
.policy-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
}
.policy-grid label {
  display: grid;
  gap: 6px;
  font-size: 14px;
}
.policy-grid input {
  width: 100%;
  min-height: 42px;
  padding: 10px 12px;
  border: 1px solid #b7c8d0;
  border-radius: 6px;
  font: inherit;
}
.policy-grid small {
  font-size: 12px;
}
@media (max-width: 600px) {
  .policy-grid {
    grid-template-columns: 1fr;
  }
}
</style>
