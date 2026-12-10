<script setup lang="ts">
import { onMounted, ref, watch } from 'vue';
import type { components } from '@campus/contracts/api';
import { useAdminApi, mergeItems, type Page } from './admin-api';

type Delivery = components['schemas']['NotificationDelivery'];
type Attempt = components['schemas']['NotificationDeliveryAttempt'];
const api = useAdminApi();
const items = ref<Delivery[]>([]);
const selected = ref<Delivery>();
const attempts = ref<Attempt[]>([]);
const status = ref('');
const cursor = ref<string | null>(null);
const statuses = ['', 'PENDING', 'PROCESSING', 'RETRY_WAIT', 'DELIVERED', 'DEAD'];

async function fetchItems(more = false) {
  const query = new URLSearchParams();
  if (status.value) query.set('status', status.value);
  if (more && cursor.value) query.set('cursor', cursor.value);
  const page = await api.read<Page<Delivery>>('/api/v1/notification-deliveries?' + query);
  items.value = more ? mergeItems(items.value, page.items) : page.items;
  cursor.value = page.nextCursor;
  if (selected.value) {
    const fresh = items.value.find((item) => item.id === selected.value?.id);
    if (fresh) selected.value = fresh;
  }
}

async function showAttempts(delivery: Delivery) {
  selected.value = delivery;
  attempts.value = (
    await api.read<{ deliveryId: string; items: Attempt[] }>(
      '/api/v1/notification-deliveries/' + delivery.id + '/attempts',
    )
  ).items;
}

watch(status, () => {
  cursor.value = null;
  selected.value = undefined;
  attempts.value = [];
});
api.onClear(() => {
  items.value = [];
  selected.value = undefined;
  attempts.value = [];
  cursor.value = null;
  status.value = '';
});
onMounted(() => void api.run(() => fetchItems()));
</script>

<template>
  <section class="panel admin-panel">
    <h2>通知投递</h2>
    <p class="muted">
      仅全域通知管理权限可查看。这里显示状态、尝试次数和受限错误码，不显示收件地址、租约令牌或消息正文。
    </p>
    <p v-if="api.error.value" role="alert" class="form-error">{{ api.error.value }}</p>
    <form class="booking-search" @submit.prevent="api.run(() => fetchItems())">
      <label
        >状态<select v-model="status" :disabled="api.busy.value">
          <option v-for="value in statuses" :key="value" :value="value">
            {{ value || '全部' }}
          </option>
        </select></label
      >
      <button class="primary-button" type="submit" :disabled="api.busy.value">查询</button>
    </form>
    <p v-if="!api.busy.value && !items.length" class="muted">当前条件下没有投递记录。</p>
    <article v-for="item in items" :key="item.id" class="booking-row">
      <div>
        <strong>{{ item.title }}</strong>
        <p>{{ item.status }} · 尝试 {{ item.attemptCount }} 次 · 用户 {{ item.userId }}</p>
        <p class="muted">事件：{{ item.eventKey }} · 投递编号：{{ item.id }}</p>
        <p v-if="item.lastErrorCode" class="form-error">错误码：{{ item.lastErrorCode }}</p>
      </div>
      <button
        class="secondary-button"
        :disabled="api.busy.value"
        @click="api.run(() => showAttempts(item))"
      >
        查看尝试
      </button>
    </article>
    <button
      v-if="cursor"
      class="secondary-button"
      :disabled="api.busy.value"
      @click="api.run(() => fetchItems(true))"
    >
      更多记录
    </button>
    <div v-if="selected" class="admin-detail">
      <h3>投递尝试</h3>
      <p class="muted">{{ selected.id }} · {{ selected.status }}</p>
      <p v-if="!attempts.length" class="muted">暂无尝试记录。</p>
      <p v-for="attempt in attempts" :key="attempt.id">
        第 {{ attempt.attempt }} 次 · {{ attempt.status
        }}<span v-if="attempt.errorCode"> · {{ attempt.errorCode }}</span>
      </p>
    </div>
  </section>
</template>
