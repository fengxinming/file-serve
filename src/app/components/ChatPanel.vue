<script setup lang="ts">
/**
 * 群聊面板(右侧抽屉):手机 / 电脑之间互传纯文本消息。
 * - 每条消息仅显示发送者 IP 与正文,IP 由服务端从连接读取;当前设备发送的消息气泡靠右;
 * - POST 发送,GET 拉取历史,SSE 实时接收新消息;
 * - 仅内存消息,服务停止即清空,无系统消息;
 * - 消息增量有序合并并只保留最近 MAX_MESSAGES 条;用户上翻查看历史时不被新消息强行拉回底部。
 */
import { ref, computed, watch, nextTick, onBeforeUnmount } from 'vue';
import { t } from '../i18n';
import type { ChatMessage, ChatHistoryResponse, ChatStreamEvent } from '../../shared/types.ts';
import type { ChatPanelEmits, ChatPanelProps } from '../types';

/** 客户端保留的最大消息条数(与服务端历史上限一致) */
const MAX_MESSAGES = 200;

/** 距底部多少像素内视为位于底部 */
const BOTTOM_TOLERANCE = 80;

/** 面板显隐状态:由父组件 modelValue 双向绑定 */
const props = defineProps<ChatPanelProps>();
const emit = defineEmits<ChatPanelEmits>();

const visible = computed({
  get: () => props.modelValue,
  set: (v: boolean) => emit('update:modelValue', v),
});

const messages = ref<ChatMessage[]>([]);
const draft = ref('');
const sending = ref(false);
const listEl = ref<HTMLElement | null>(null);
/** 用户当前是否停留在列表底部附近 */
const atBottom = ref(true);
/** 不在底部时是否收到了新消息(用于显示“有新消息”提示) */
const hasUnread = ref(false);
/** 当前访问者 IP,用于区分自己发送的消息 */
const clientIp = window.__FS_IP__ || '';
/** 服务端实例标识:变化说明服务重启过,需要清空旧消息 */
let epoch = '';
let source: EventSource | null = null;

/**
 * 判断消息是否由当前设备发送。
 * @param msg 群聊消息
 * @returns 是否为自己发送的消息
 */
function isSelf(msg: ChatMessage): boolean {
  return clientIp !== '' && msg.ip === clientIp;
}

/**
 * 服务端实例标识变化时清空旧消息(服务重启后 id 从 1 重排,旧消息无法与之共存)。
 * @param nextEpoch 响应携带的 epoch
 * @returns 是否发生了重置
 */
function ensureEpoch(nextEpoch: string): boolean {
  if (!nextEpoch) {
    return false;
  }
  const changed = epoch !== '' && epoch !== nextEpoch;
  epoch = nextEpoch;
  if (changed) {
    messages.value = [];
    hasUnread.value = false;
  }
  return changed;
}

/**
 * 增量有序合并消息(按 id 升序):
 * - 已存在的 id 直接跳过(SSE 广播与 POST 响应会重复到达同一条消息);
 * - id 大于末条时直接追加(正常推送路径,O(1));
 * - 落在中间/更早时按序插入(历史与实时消息乱序到达);
 * - 合并后只保留最近 MAX_MESSAGES 条,避免长会话 DOM 与内存无限增长。
 * @param incoming 待合并的消息列表
 * @returns 是否有新消息被加入
 */
function mergeMessages(incoming: ChatMessage[]): boolean {
  const list = messages.value;
  let added = false;
  for (const msg of incoming) {
    let idx = list.length - 1;
    while (idx >= 0 && list[idx].id > msg.id) {
      idx -= 1;
    }
    if (idx >= 0 && list[idx].id === msg.id) {
      continue;
    }
    list.splice(idx + 1, 0, msg);
    added = true;
  }
  if (list.length > MAX_MESSAGES) {
    list.splice(0, list.length - MAX_MESSAGES);
  }
  return added;
}

/** 滚动到消息列表底部,并清除未读提示 */
async function scrollToBottom() {
  await nextTick();
  const el = listEl.value;
  if (!el) {
    return;
  }
  el.scrollTop = el.scrollHeight;
  atBottom.value = true;
  hasUnread.value = false;
}

/** 列表滚动回调:更新是否位于底部,回到底部后清除未读提示 */
function onListScroll() {
  const el = listEl.value;
  if (!el) {
    return;
  }
  const near = el.scrollHeight - el.scrollTop - el.clientHeight <= BOTTOM_TOLERANCE;
  atBottom.value = near;
  if (near) {
    hasUnread.value = false;
  }
}

/**
 * 新消息到达后的滚动策略:位于底部则跟随滚动,已上翻查看历史时只显示“有新消息”提示。
 * @param hasNew 是否有新消息需要处理
 */
function notifyIncoming(hasNew: boolean) {
  if (!hasNew) {
    return;
  }
  if (atBottom.value) {
    void scrollToBottom();
  } else {
    hasUnread.value = true;
  }
}

/** 拉取历史消息(打开面板、SSE 重连后补漏时调用) */
async function loadHistory() {
  try {
    const resp = await fetch('/api/chat/messages');
    if (!resp.ok) {
      return;
    }
    const data = (await resp.json()) as ChatHistoryResponse;
    const reset = ensureEpoch(data.epoch || '');
    const added = mergeMessages(data.messages || []);
    notifyIncoming(reset || added);
  } catch {
    /* 历史拉取失败时仍可通过 SSE 接收新消息 */
  }
}

/** 建立 SSE 长连接;自动重连成功后重新拉取历史,补上断线期间的消息 */
function connectStream() {
  if (source || typeof EventSource === 'undefined') {
    return;
  }
  let connected = false;
  source = new EventSource('/api/chat/stream');
  source.onopen = () => {
    if (!connected) {
      connected = true;
      return;
    }
    void loadHistory();
  };
  source.onmessage = (e: MessageEvent) => {
    try {
      const event = JSON.parse(e.data) as ChatStreamEvent;
      const reset = ensureEpoch(event.epoch || '');
      const added = mergeMessages([event.message]);
      notifyIncoming(reset || added);
    } catch {
      /* 忽略无法解析的数据 */
    }
  };
}

function disconnectStream() {
  source?.close();
  source = null;
}

// 面板打开时拉取历史并订阅 SSE,关闭时断开连接
watch(
  () => props.modelValue,
  (open) => {
    if (open) {
      // 重新打开面板时默认定位到最新消息
      atBottom.value = true;
      hasUnread.value = false;
      void loadHistory();
      connectStream();
    } else {
      disconnectStream();
    }
  },
  { immediate: true },
);

onBeforeUnmount(disconnectStream);

/** 发送文本消息;消息本身由 SSE / POST 响应按 id 去重并入列表 */
async function send() {
  const text = draft.value.trim();
  if (!text || sending.value) {
    return;
  }
  sending.value = true;
  try {
    const resp = await fetch('/api/chat/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
    });
    if (!resp.ok) {
      throw new Error(t('chat.failed'));
    }
    const msg = (await resp.json()) as ChatMessage;
    mergeMessages([msg]);
    draft.value = '';
    await scrollToBottom();
  } catch (err: any) {
    showToast(err.message || t('chat.failed'));
  } finally {
    sending.value = false;
  }
}
</script>

<template>
  <van-popup v-model:show="visible" position="right" :style="{ width: '100%', height: '100%' }"
    :close-on-click-overlay="false">
    <div class="chat-panel">
      <div class="chat-panel__header">
        <span class="chat-panel__title">{{ t('chat.title') }}</span>
        <span class="chat-panel__close" @click="visible = false">✕</span>
      </div>

      <div class="chat-panel__scroll">
        <div ref="listEl" class="chat-panel__list" @scroll="onListScroll">
          <div v-if="messages.length === 0" class="chat-panel__empty">
            {{ t('chat.empty') }}
          </div>
          <div v-for="msg in messages" :key="msg.id" class="chat-message"
            :class="{ 'chat-message--self': isSelf(msg) }">
            <div class="chat-message__ip">{{ msg.ip }}</div>
            <div class="chat-message__text">{{ msg.text }}</div>
          </div>
        </div>
        <button v-if="hasUnread" type="button" class="chat-panel__jump" @click="scrollToBottom">
          {{ t('chat.newMessages') }}
        </button>
      </div>

      <div class="chat-panel__composer">
        <textarea v-model="draft" rows="3" class="chat-panel__input"
          :placeholder="t('chat.placeholder')" />
        <van-button size="small" type="primary" :disabled="!draft.trim() || sending"
          @click="send">
          {{ t('chat.send') }}
        </van-button>
      </div>
    </div>
  </van-popup>
</template>

<style scoped>
.chat-panel {
  display: flex;
  flex-direction: column;
  height: 100%;
  background: var(--fs-surface);
  color: var(--fs-text);
}

.chat-panel__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 14px 16px;
  padding-top: max(14px, env(safe-area-inset-top));
  border-bottom: 1px solid var(--fs-border);
  font-size: 16px;
  font-weight: 600;
}

.chat-panel__close {
  cursor: pointer;
  font-size: 16px;
  color: var(--fs-text-secondary);
  padding: 4px;
}

.chat-panel__close:hover {
  color: var(--fs-text);
}

.chat-panel__scroll {
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
}

.chat-panel__list {
  flex: 1;
  width: 100%;
  overflow-y: auto;
  padding: 8px 16px 12px;
}

.chat-panel__empty {
  padding: 48px 0;
  text-align: center;
  color: var(--fs-text-secondary);
  font-size: 13px;
}

.chat-message {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  margin: 10px 0;
}

.chat-message--self {
  align-items: flex-end;
}

.chat-message__ip {
  font-size: 11px;
  color: var(--fs-text-secondary);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  margin-bottom: 4px;
  padding: 0 2px;
}

.chat-message__text {
  max-width: 82%;
  padding: 9px 12px;
  border-radius: 12px;
  border: 1px solid var(--fs-border);
  background: var(--fs-bg);
  font-size: 14px;
  line-height: 1.55;
  white-space: pre-wrap;
  word-break: break-word;
}

.chat-message:not(.chat-message--self) .chat-message__text {
  border-top-left-radius: 4px;
}

.chat-message--self .chat-message__text {
  border-color: transparent;
  border-bottom-right-radius: 4px;
  background: var(--fs-primary);
  color: #fff;
}

.chat-panel__jump {
  position: absolute;
  right: 16px;
  bottom: 12px;
  padding: 6px 12px;
  border: none;
  border-radius: 999px;
  background: var(--fs-primary);
  color: #fff;
  font-size: 12px;
  line-height: 1.4;
  cursor: pointer;
  box-shadow: var(--fs-shadow);
}

.chat-panel__composer {
  display: flex;
  align-items: flex-end;
  gap: 8px;
  padding: 10px 16px;
  padding-bottom: calc(10px + env(safe-area-inset-bottom));
  border-top: 1px solid var(--fs-border);
}

.chat-panel__input {
  flex: 1;
  min-width: 0;
  resize: none;
  padding: 9px 10px;
  border: 1px solid var(--fs-border);
  border-radius: 10px;
  background: var(--fs-bg);
  color: var(--fs-text);
  font-size: 14px;
  font-family: inherit;
  outline: none;
}

.chat-panel__input:focus {
  border-color: var(--fs-primary);
}

@media (max-width: 640px) {
  .chat-panel__list {
    padding: 8px 12px 12px;
  }

  .chat-panel__header {
    padding: 12px 12px;
    padding-top: max(12px, env(safe-area-inset-top));
    font-size: 15px;
  }

  .chat-panel__composer {
    padding: 8px 12px;
    padding-bottom: calc(8px + env(safe-area-inset-bottom));
  }
}
</style>
