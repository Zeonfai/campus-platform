<script setup lang="ts">
import { ref, watch, onUnmounted } from 'vue';
import type { components } from '@campus/contracts/api';
import { PublicApiError, useSession } from '../d/session';
const session = useSession();
const roomId = ref('demo-room-a');
const day = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
const startsAt = ref(`${day}T08:00`),
  endsAt = ref(`${day}T22:00`);
const code = ref<components['schemas']['CheckInCode']>();
const reasons = ref<components['schemas']['ResourceReason'][]>([]);
const stats = ref<components['schemas']['BookingStatistics'][]>([]);
const reasonCursor = ref<string | null>(null),
  statCursor = ref<string | null>(null);
const error = ref(''),
  busy = ref(false);
let generation = 0;
function clear() {
  generation++;
  code.value = undefined;
  reasons.value = [];
  stats.value = [];
  reasonCursor.value = null;
  statCursor.value = null;
  error.value = '';
}
watch([roomId, startsAt, endsAt], clear);
watch(
  () => session.loggedIn,
  (value) => {
    if (!value) clear();
  },
);
const timer = setInterval(() => {
  if (
    code.value &&
    code.value.date !== new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10)
  )
    code.value = undefined;
}, 1000);
onUnmounted(() => {
  generation++;
  clearInterval(timer);
});
async function load(kind: 'code' | 'reasons' | 'stats', more = false) {
  if (busy.value) return;
  const version = generation;
  busy.value = true;
  error.value = '';
  try {
    if (kind === 'code') {
      code.value = undefined;
      const result = await session.request<components['schemas']['CheckInCode']>(
        `/api/v1/rooms/${encodeURIComponent(roomId.value)}/check-in-code`,
      );
      if (version === generation) code.value = result;
    } else {
      const params = new URLSearchParams({
        startsAt: `${startsAt.value}:00+08:00`,
        endsAt: `${endsAt.value}:00+08:00`,
      });
      const cursor = kind === 'reasons' ? reasonCursor.value : statCursor.value;
      if (more && cursor) params.set('cursor', cursor);
      if (kind === 'reasons') {
        const result = await session.request<components['schemas']['ResourceReasonPage']>(
          `/api/v1/rooms/${encodeURIComponent(roomId.value)}/resource-reasons?${params}`,
        );
        if (version !== generation) return;
        reasons.value = more ? [...reasons.value, ...result.items] : result.items;
        reasonCursor.value = result.nextCursor;
      } else {
        if (roomId.value.trim()) params.set('roomId', roomId.value.trim());
        const result = await session.request<components['schemas']['BookingStatisticsPage']>(
          `/api/v1/statistics/bookings?${params}`,
        );
        if (version !== generation) return;
        stats.value = more ? [...stats.value, ...result.items] : result.items;
        statCursor.value = result.nextCursor;
      }
    }
  } catch (failure) {
    if (version === generation)
      error.value = failure instanceof PublicApiError ? failure.message : '加载失败，请稍后重试';
  } finally {
    busy.value = false;
  }
}
const stateNames: Record<string, string> = {
  ACTIVE: '生效中',
  RELEASED: '已释放',
  BOOKED: '已预约',
  CHECKED_IN: '已签到',
  COMPLETED: '已完成',
  NO_SHOW: '未签到取消',
  CANCELLED: '已取消',
  DISABLED: '停用',
};
</script>
<template>
  <details class="panel" style="margin-top: 24px">
    <summary>教室管理：签到码、占用来源与预约统计</summary>
    <p>须具有对应管理权限。统计时间按北京时间，查询跨度最多 31 天。</p>
    <div class="booking-search">
      <label>教室编号（统计可留空）<input v-model="roomId" :disabled="busy" /></label>
      <label>开始时间<input v-model="startsAt" type="datetime-local" :disabled="busy" /></label>
      <label>结束时间<input v-model="endsAt" type="datetime-local" :disabled="busy" /></label>
    </div>
    <p v-if="error" class="form-error" role="alert">{{ error }}</p>
    <button class="secondary-button" :disabled="busy || !roomId" @click="load('code')">
      展示当日签到码
    </button>
    <button class="secondary-button" :disabled="busy || !roomId" @click="load('reasons')">
      查询占用来源
    </button>
    <button class="secondary-button" :disabled="busy" @click="load('stats')">查询预约统计</button>
    <div v-if="code" aria-live="polite">
      <p>{{ code.roomId }} · {{ code.date }} · 北京时间当日有效</p>
      <p style="font-size: 2rem; letter-spacing: 0.15em">{{ code.code }}</p>
      <button class="secondary-button" @click="code = undefined">隐藏签到码</button>
    </div>
    <article
      v-for="reason in reasons"
      :key="`${reason.sourceModule}:${reason.sourceId}`"
      class="booking-row"
    >
      <div>
        <strong>{{ reason.reason }} · {{ stateNames[reason.state] ?? reason.state }}</strong>
        <p>
          {{ reason.sourceModule }} / {{ reason.sourceId }}
          <span v-if="reason.revision">· 版本 {{ reason.revision }}</span>
        </p>
        <p v-if="reason.seatId">座位：{{ reason.seatId }}</p>
        <p v-if="reason.startsAt">
          {{ new Date(reason.startsAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' }) }} —
          {{
            reason.endsAt
              ? new Date(reason.endsAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })
              : '未设结束时间'
          }}
        </p>
      </div>
    </article>
    <button
      v-if="reasonCursor"
      class="secondary-button"
      :disabled="busy"
      @click="load('reasons', true)"
    >
      更多来源
    </button>
    <article v-for="item in stats" :key="item.roomId" class="panel">
      <h3>{{ item.roomId }} · {{ item.roomEnabled ? '启用' : '停用' }}</h3>
      <p>
        预约 {{ item.bookingCount }} 笔，取消 {{ item.cancelledCount }} 笔，违约
        {{ item.noShowCount }} 笔
      </p>
      <p>
        预约 {{ item.bookedHours.toFixed(2) }} 小时；已签到预约
        {{ item.checkedInHours.toFixed(2) }} 小时
      </p>
      <p>
        启用座位 {{ item.enabledSeatCount }}，停用座位 {{ item.disabledSeatCount }}；开放座位时长
        {{ item.openSeatHours.toFixed(2) }} 小时；利用率
        {{ item.utilization === null ? '无可用分母' : `${(item.utilization * 100).toFixed(1)}%` }}
      </p>
      <table>
        <thead>
          <tr>
            <th>座位</th>
            <th>预约小时</th>
            <th>签到预约小时</th>
            <th>违约</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="seat in item.seats" :key="seat.seatId">
            <td>{{ seat.seatId }}{{ seat.enabled ? '' : '（停用）' }}</td>
            <td>{{ seat.bookedHours.toFixed(2) }}</td>
            <td>{{ seat.checkedInHours.toFixed(2) }}</td>
            <td>{{ seat.noShowCount }}</td>
          </tr>
        </tbody>
      </table>
    </article>
    <p v-if="stats.length" class="muted">
      签到时长按已签到预约的计划时段计算。开放时长使用当前配置，配置变化可能使利用率超过
      100%；已释放来源仅作历史追溯。
    </p>
    <button
      v-if="statCursor"
      class="secondary-button"
      :disabled="busy"
      @click="load('stats', true)"
    >
      更多教室
    </button>
  </details>
</template>
