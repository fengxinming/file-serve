// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { defineComponent } from 'vue';
import ChatPanel from '../../src/app/components/ChatPanel.vue';

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  onmessage: ((e: MessageEvent) => void) | null = null;
  onopen: (() => void) | null = null;
  closed = false;
  url: string;
  constructor(url: string) {
    this.url = url;
    FakeEventSource.instances.push(this);
  }
  close() {
    this.closed = true;
  }
  open() {
    this.onopen?.();
  }
  emit(data: unknown) {
    this.onmessage?.({ data: JSON.stringify(data) } as MessageEvent);
  }
}

function stubFetch(messages: unknown[] = [], epoch = 'epoch-1') {
  const post = vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ id: 2, ip: '192.168.1.5', text: 'sent-text', time: 2 }),
  });
  const get = vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ epoch, messages }),
  });
  vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => (init?.method === 'POST' ? post(url, init) : get(url))));
  return { post, get };
}

function mountPanel(modelValue = true) {
  return mount(ChatPanel, {
    props: { modelValue },
    global: {
      stubs: {
        'van-popup': defineComponent({
          props: ['show'],
          template: '<div class="van-popup-stub"><slot /></div>',
        }),
      },
    },
    attachTo: document.body,
  });
}

beforeEach(() => {
  FakeEventSource.instances = [];
  vi.stubGlobal('EventSource', FakeEventSource);
  document.body.innerHTML = '';
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  document.body.innerHTML = '';
  delete window.__FS_IP__;
});

describe('ChatPanel 群聊面板', () => {
  it('按 IP 与正文展示历史消息,无名称字段', async () => {
    stubFetch([{ id: 1, ip: '192.168.1.10', text: 'hello from phone', time: 1 }]);
    const wrapper = mountPanel();
    await flushPromises();

    expect(wrapper.find('.chat-message__ip').text()).toBe('192.168.1.10');
    expect(wrapper.find('.chat-message__text').text()).toBe('hello from phone');
    expect(FakeEventSource.instances[0].url).toBe('/api/chat/stream');
    wrapper.unmount();
  });

  it('输入文本并发送 POST,成功后清空输入框', async () => {
    const { post } = stubFetch();
    const wrapper = mountPanel();
    await flushPromises();

    await wrapper.find('.chat-panel__input').setValue('sent-text');
    await wrapper.find('.chat-panel__composer button').trigger('click');
    await flushPromises();

    expect(post).toHaveBeenCalledWith('/api/chat/messages', expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ text: 'sent-text' }),
    }));
    expect((wrapper.find('.chat-panel__input').element as HTMLTextAreaElement).value).toBe('');
    wrapper.unmount();
  });

  it('SSE 推送的新消息追加并按 id 去重', async () => {
    stubFetch([{ id: 1, ip: '192.168.1.10', text: 'first', time: 1 }]);
    const wrapper = mountPanel();
    await flushPromises();

    const es = FakeEventSource.instances[0];
    const message = { id: 2, ip: '192.168.1.11', text: 'second', time: 2 };
    es.emit({ epoch: 'epoch-1', message });
    es.emit({ epoch: 'epoch-1', message });
    await flushPromises();

    expect(wrapper.findAll('.chat-message')).toHaveLength(2);
    expect(wrapper.findAll('.chat-message__text').map((w) => w.text())).toEqual(['first', 'second']);
    wrapper.unmount();
  });

  it('SSE 推送乱序到达时仍按 id 升序排列', async () => {
    stubFetch([{ id: 1, ip: '192.168.1.10', text: 'one', time: 1 }]);
    const wrapper = mountPanel();
    await flushPromises();

    const es = FakeEventSource.instances[0];
    es.emit({ epoch: 'epoch-1', message: { id: 3, ip: '192.168.1.10', text: 'three', time: 3 } });
    es.emit({ epoch: 'epoch-1', message: { id: 2, ip: '192.168.1.10', text: 'two', time: 2 } });
    await flushPromises();

    expect(wrapper.findAll('.chat-message__text').map((w) => w.text())).toEqual(['one', 'two', 'three']);
    wrapper.unmount();
  });

  it('客户端最多保留最近 200 条消息', async () => {
    stubFetch([]);
    const wrapper = mountPanel();
    await flushPromises();

    const es = FakeEventSource.instances[0];
    for (let i = 1; i <= 205; i += 1) {
      es.emit({ epoch: 'epoch-1', message: { id: i, ip: '192.168.1.10', text: `m${i}`, time: i } });
    }
    await flushPromises();

    const texts = wrapper.findAll('.chat-message__text').map((w) => w.text());
    expect(texts).toHaveLength(200);
    expect(texts[0]).toBe('m6');
    expect(texts[199]).toBe('m205');
    wrapper.unmount();
  });

  it('服务重启（epoch 变化）时清空旧消息', async () => {
    stubFetch([{ id: 1, ip: '192.168.1.10', text: 'old', time: 1 }], 'epoch-1');
    const wrapper = mountPanel();
    await flushPromises();

    const es = FakeEventSource.instances[0];
    es.emit({ epoch: 'epoch-2', message: { id: 1, ip: '192.168.1.11', text: 'new', time: 2 } });
    await flushPromises();

    expect(wrapper.findAll('.chat-message__text').map((w) => w.text())).toEqual(['new']);
    wrapper.unmount();
  });

  it('SSE 自动重连成功后重新拉取历史补漏', async () => {
    const { get } = stubFetch();
    const wrapper = mountPanel();
    await flushPromises();
    expect(get).toHaveBeenCalledTimes(1);

    const es = FakeEventSource.instances[0];
    es.open(); // 首次连接，不重复拉取
    expect(get).toHaveBeenCalledTimes(1);
    es.open(); // 断开后的自动重连，补拉历史
    await flushPromises();
    expect(get).toHaveBeenCalledTimes(2);
    wrapper.unmount();
  });

  it('上翻查看历史时不强制滚底，新消息显示提示，点击后回到底部', async () => {
    stubFetch([]);
    const wrapper = mountPanel();
    await flushPromises();

    const list = wrapper.find('.chat-panel__list').element as HTMLElement;
    Object.defineProperty(list, 'clientHeight', { value: 100, configurable: true });
    Object.defineProperty(list, 'scrollHeight', { value: 500, configurable: true });
    list.scrollTop = 0;
    await wrapper.find('.chat-panel__list').trigger('scroll');

    const es = FakeEventSource.instances[0];
    es.emit({ epoch: 'epoch-1', message: { id: 1, ip: '192.168.1.10', text: 'hi', time: 1 } });
    await flushPromises();

    expect(wrapper.find('.chat-panel__jump').exists()).toBe(true);
    expect(list.scrollTop).toBe(0);

    await wrapper.find('.chat-panel__jump').trigger('click');
    await flushPromises();
    expect(list.scrollTop).toBeGreaterThan(0);
    expect(wrapper.find('.chat-panel__jump').exists()).toBe(false);
    wrapper.unmount();
  });

  it('当前设备发送的消息气泡靠右（chat-message--self）', async () => {
    window.__FS_IP__ = '192.168.1.10';
    stubFetch([
      { id: 1, ip: '192.168.1.10', text: 'mine', time: 1 },
      { id: 2, ip: '192.168.1.11', text: 'other', time: 2 },
    ]);
    const wrapper = mountPanel();
    await flushPromises();

    const rows = wrapper.findAll('.chat-message');
    expect(rows[0].classes()).toContain('chat-message--self');
    expect(rows[1].classes()).not.toContain('chat-message--self');
    wrapper.unmount();
  });

  it('关闭面板时断开 SSE 连接', async () => {
    stubFetch();
    const wrapper = mountPanel();
    await flushPromises();
    await wrapper.setProps({ modelValue: false });
    expect(FakeEventSource.instances[0].closed).toBe(true);
    wrapper.unmount();
  });
});
