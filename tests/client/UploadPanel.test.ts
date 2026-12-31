// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { defineComponent } from 'vue';
import UploadPanel from '../../src/app/components/UploadPanel.vue';

// 记录每次创建的上传实例及回调,测试中可手动触发 onSuccess/onError 模拟上传结束
const { uploadInstances } = vi.hoisted(() => ({
  uploadInstances: [] as Array<{
    start: ReturnType<typeof vi.fn>;
    abort: ReturnType<typeof vi.fn>;
    opts: { onSuccess?: () => void; onError?: (err: Error) => void };
  }>,
}));

// tus 上传在测试中不真正发起网络请求
vi.mock('tus-js-client', () => ({
  // 用普通函数而非箭头函数:`new tus.Upload()` 要求构造器可被 new
  Upload: vi.fn(function (
    _file: File,
    opts: { onSuccess?: () => void; onError?: (err: Error) => void },
  ) {
    const instance = {
      start: vi.fn(),
      abort: vi.fn(() => Promise.resolve()),
      opts,
    };
    uploadInstances.push(instance);
    return instance;
  }),
}));

function mountPanel() {
  return mount(UploadPanel, {
    props: { modelValue: true },
    global: {
      stubs: {
        // van-popup 默认 teleport 到 body，stub 为普通容器以便断言内部内容
        'van-popup': defineComponent({
          props: ['show'],
          template: '<div class="van-popup-stub"><slot /></div>',
        }),
      },
    },
    attachTo: document.body,
  });
}

function selectFiles(wrapper: ReturnType<typeof mountPanel>, names: string[]) {
  const input = wrapper.find('input[type="file"]').element as HTMLInputElement;
  Object.defineProperty(input, 'files', {
    value: names.map(
      (n) => new File([n], n, { type: 'text/plain' }),
    ),
    configurable: true,
  });
  return input.dispatchEvent(new Event('change'));
}

beforeEach(() => {
  document.body.innerHTML = '';
});

afterEach(() => {
  document.body.innerHTML = '';
  uploadInstances.length = 0;
  vi.clearAllMocks();
});

/** 点击第 index 个任务的「上传 / 暂停 / 继续」主按钮 */
async function clickPrimary(
  wrapper: ReturnType<typeof mountPanel>,
  index: number,
) {
  const task = wrapper.findAll('.upload-task')[index];
  await task.findAll('button')[0].trigger('click');
  await flushPromises();
}

/** 统计当前处于某状态的任务数 */
function countByStatus(wrapper: ReturnType<typeof mountPanel>, status: string) {
  return wrapper.findAll(`.upload-task__status--${status}`).length;
}

describe('UploadPanel 上传面板', () => {
  it('初始为空态，显示空文案', async () => {
    const wrapper = mountPanel();
    expect(wrapper.find('.upload-panel__empty').text()).toBe('尚未选择文件');
    wrapper.unmount();
  });

  it('选择文件后渲染任务列表（文件名/大小/待上传）', async () => {
    const wrapper = mountPanel();
    selectFiles(wrapper, ['a.txt', 'b.txt']);
    await flushPromises();

    const taskNames = wrapper.findAll('.upload-task__name').map((w) => w.text());
    expect(taskNames).toEqual(['a.txt', 'b.txt']);
    // 状态为待上传
    expect(wrapper.findAll('.upload-task__status')[0].text()).toBe('待上传');
    wrapper.unmount();
  });

  it('选择文件后“全部上传”按钮可用', async () => {
    const wrapper = mountPanel();
    selectFiles(wrapper, ['a.txt']);
    await flushPromises();

    const startBtn = wrapper
      .findAll('button')
      .find((w) => w.text().includes('全部上传'))!;
    expect(startBtn.attributes('disabled')).toBeUndefined();
    wrapper.unmount();
  });

  it('未选文件时“全部上传”按钮禁用', async () => {
    const wrapper = mountPanel();
    await flushPromises();

    const startBtn = wrapper
      .findAll('button')
      .find((w) => w.text().includes('全部上传'))!;
    expect(startBtn.attributes('disabled')).toBeDefined();
    wrapper.unmount();
  });

  it('并发数填 0 时任务仍能启动（不会被冻结在等待中）', async () => {
    const wrapper = mountPanel();
    selectFiles(wrapper, ['a.txt']);
    await flushPromises();

    const input = wrapper.find('.upload-panel__num').element as HTMLInputElement;
    input.value = '0';
    input.dispatchEvent(new Event('input'));
    await flushPromises();

    const startBtn = wrapper
      .findAll('button')
      .find((w) => w.text().includes('全部上传'))!;
    await startBtn.trigger('click');
    await flushPromises();

    expect(wrapper.find('.upload-task__status--uploading').exists()).toBe(true);
    wrapper.unmount();
  });

  it('并发数失焦时回写为归一化后的有效值', async () => {
    const wrapper = mountPanel();
    const input = wrapper.find('.upload-panel__num').element as HTMLInputElement;

    input.value = '0';
    input.dispatchEvent(new Event('input'));
    await flushPromises();
    input.dispatchEvent(new Event('change'));
    await flushPromises();

    expect((wrapper.find('.upload-panel__num').element as HTMLInputElement).value).toBe('1');
    wrapper.unmount();
  });

  it('单个上传暂停 / 恢复只影响自己，不拉起其它 waiting 任务', async () => {
    const wrapper = mountPanel();
    selectFiles(wrapper, ['a.txt', 'b.txt', 'c.txt']);
    await flushPromises();

    // 只点 a 的「上传」：其余两个保持等待
    await clickPrimary(wrapper, 0);
    expect(countByStatus(wrapper, 'uploading')).toBe(1);
    expect(countByStatus(wrapper, 'waiting')).toBe(2);
    expect(uploadInstances).toHaveLength(1);

    // 暂停 a：其它文件不应被自动启动
    await clickPrimary(wrapper, 0);
    expect(countByStatus(wrapper, 'paused')).toBe(1);
    expect(countByStatus(wrapper, 'uploading')).toBe(0);
    expect(countByStatus(wrapper, 'waiting')).toBe(2);
    expect(uploadInstances).toHaveLength(1);

    // 恢复 a：仍只启动 a 自己
    await clickPrimary(wrapper, 0);
    expect(countByStatus(wrapper, 'uploading')).toBe(1);
    expect(countByStatus(wrapper, 'waiting')).toBe(2);
    expect(uploadInstances).toHaveLength(1);
    wrapper.unmount();
  });

  it('单个上传完成后不自动启动其它 waiting 任务', async () => {
    const wrapper = mountPanel();
    selectFiles(wrapper, ['a.txt', 'b.txt']);
    await flushPromises();
    await clickPrimary(wrapper, 0);

    uploadInstances[0].opts.onSuccess?.();
    await flushPromises();
    expect(countByStatus(wrapper, 'completed')).toBe(1);
    expect(countByStatus(wrapper, 'uploading')).toBe(0);
    expect(countByStatus(wrapper, 'waiting')).toBe(1);
    expect(uploadInstances).toHaveLength(1);
    wrapper.unmount();
  });

  it('全部上传按并发数启动任务，并在完成后自动补位', async () => {
    const wrapper = mountPanel();
    const numInput = wrapper.find('.upload-panel__num').element as HTMLInputElement;
    numInput.value = '2';
    numInput.dispatchEvent(new Event('input'));
    await flushPromises();
    selectFiles(wrapper, ['a.txt', 'b.txt', 'c.txt']);
    await flushPromises();

    const startAllBtn = wrapper
      .findAll('button')
      .find((w) => w.text().includes('全部上传'))!;
    await startAllBtn.trigger('click');
    await flushPromises();
    // 并发 2：同时启动 2 个，第三个等待
    expect(countByStatus(wrapper, 'uploading')).toBe(2);
    expect(countByStatus(wrapper, 'waiting')).toBe(1);

    // 一个完成 → 自动补位启动第三个
    uploadInstances[0].opts.onSuccess?.();
    await flushPromises();
    expect(countByStatus(wrapper, 'completed')).toBe(1);
    expect(countByStatus(wrapper, 'uploading')).toBe(2);
    expect(countByStatus(wrapper, 'waiting')).toBe(0);
    wrapper.unmount();
  });

  it('全部上传后暂停一个任务不补位，其它 waiting 保持不动', async () => {
    const wrapper = mountPanel();
    selectFiles(wrapper, ['a.txt', 'b.txt', 'c.txt', 'd.txt', 'e.txt', 'f.txt']);
    await flushPromises();

    // 默认并发 5：启动 5 个，剩 1 个 waiting
    const startAllBtn = wrapper
      .findAll('button')
      .find((w) => w.text().includes('全部上传'))!;
    await startAllBtn.trigger('click');
    await flushPromises();
    expect(countByStatus(wrapper, 'uploading')).toBe(5);
    expect(countByStatus(wrapper, 'waiting')).toBe(1);

    // 暂停一个：空出的额度不自动补位
    await clickPrimary(wrapper, 0);
    expect(countByStatus(wrapper, 'paused')).toBe(1);
    expect(countByStatus(wrapper, 'uploading')).toBe(4);
    expect(countByStatus(wrapper, 'waiting')).toBe(1);

    // 其它队列任务完成后只补位 waiting,手动暂停的任务不会被自动恢复
    uploadInstances[1].opts.onSuccess?.();
    await flushPromises();
    expect(countByStatus(wrapper, 'completed')).toBe(1);
    expect(countByStatus(wrapper, 'paused')).toBe(1);
    expect(countByStatus(wrapper, 'uploading')).toBe(4);
    expect(countByStatus(wrapper, 'waiting')).toBe(0);
    wrapper.unmount();
  });

  it('失败任务重试复用原上传实例（不从头上传、不新建会话）', async () => {
    const wrapper = mountPanel();
    selectFiles(wrapper, ['a.txt']);
    await flushPromises();
    await clickPrimary(wrapper, 0);
    expect(uploadInstances).toHaveLength(1);
    expect(uploadInstances[0].start).toHaveBeenCalledTimes(1);

    // 模拟上传失败
    uploadInstances[0].opts.onError?.(new Error('boom'));
    await flushPromises();
    expect(countByStatus(wrapper, 'error')).toBe(1);

    // 点击「重试」：应复用同一 tus 实例再次 start，而不是 new 一个新会话
    await clickPrimary(wrapper, 0);
    expect(uploadInstances).toHaveLength(1);
    expect(uploadInstances[0].start).toHaveBeenCalledTimes(2);
    expect(countByStatus(wrapper, 'uploading')).toBe(1);
    wrapper.unmount();
  });

  it('全部上传时超出并发的暂停任务，有额度后自动续传且复用原实例', async () => {
    const wrapper = mountPanel();
    // 默认并发 5：5 个文件全部启动
    selectFiles(wrapper, ['a.txt', 'b.txt', 'c.txt', 'd.txt', 'e.txt']);
    await flushPromises();

    const startAllBtn = wrapper
      .findAll('button')
      .find((w) => w.text().includes('全部上传'))!;
    await startAllBtn.trigger('click');
    await flushPromises();
    expect(countByStatus(wrapper, 'uploading')).toBe(5);

    // 暂停全部 5 个
    await clickPrimary(wrapper, 0);
    await clickPrimary(wrapper, 1);
    await clickPrimary(wrapper, 2);
    await clickPrimary(wrapper, 3);
    await clickPrimary(wrapper, 4);
    expect(countByStatus(wrapper, 'paused')).toBe(5);

    // 把并发降为 2
    const numInput = wrapper.find('.upload-panel__num').element as HTMLInputElement;
    numInput.value = '2';
    numInput.dispatchEvent(new Event('input'));
    await flushPromises();

    // 全部上传：只恢复 2 个，其余 3 个保持暂停且在队列中
    await startAllBtn.trigger('click');
    await flushPromises();
    expect(countByStatus(wrapper, 'uploading')).toBe(2);
    expect(countByStatus(wrapper, 'paused')).toBe(3);

    // 一个完成 → 自动续传一个暂停任务（复用原实例，不新建）
    const beforeCount = uploadInstances.length;
    uploadInstances[0].opts.onSuccess?.();
    await flushPromises();
    expect(countByStatus(wrapper, 'completed')).toBe(1);
    expect(countByStatus(wrapper, 'uploading')).toBe(2);
    expect(countByStatus(wrapper, 'paused')).toBe(2);
    expect(uploadInstances).toHaveLength(beforeCount);
    wrapper.unmount();
  });
});
