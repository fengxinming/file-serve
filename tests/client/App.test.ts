// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import App from '../../src/app/App.vue';
import type { FileListResponse } from '../../src/shared/types.ts';

const now = Date.now();

function fileList(items: FileListResponse['items'], currentPath = '.', parentPath: string | null = null) {
  return { currentPath, parentPath, items } as FileListResponse;
}

function mockFetchOnce(body: unknown, ok = true, status = 200) {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue({
      ok,
      status,
      json: async () => body,
      blob: async () => new Blob(['zip']),
    }),
  );
}

function stubMatchMedia() {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
}

beforeEach(() => {
  stubMatchMedia();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('App 文件浏览', () => {
  it('渲染文件列表：文件名、大小、时间、目录图标', async () => {
    mockFetchOnce(
      fileList([
        { name: 'a.txt', path: 'a.txt', isDirectory: false, size: 1024, mtime: now },
        { name: 'sub', path: 'sub', isDirectory: true, size: 0, mtime: now },
      ]),
    );
    const wrapper = mount(App);
    await flushPromises();

    const text = wrapper.text();
    expect(text).toContain('a.txt');
    expect(text).toContain('1.0 KB'); // formatSize(1024)
    expect(text).toContain('sub');
    expect(wrapper.findAll('.file-row')).toHaveLength(2);
    expect(wrapper.find('.file-row__icon--parent').exists()).toBe(false);
  });

  it('当前路径与父目录行', async () => {
    mockFetchOnce(
      fileList([{ name: 'c.txt', path: 'sub/c.txt', isDirectory: false, size: 10, mtime: now }], 'sub', '.'),
    );
    const wrapper = mount(App);
    await flushPromises();

    expect(wrapper.find('.browser__path').text()).toBe('sub');
    expect(wrapper.find('.file-row--parent').exists()).toBe(true);
    expect(wrapper.find('.file-row--parent').text()).toContain('..');
  });

  it('下排操作按钮存在', async () => {
    mockFetchOnce(fileList([]));
    const wrapper = mount(App);
    await flushPromises();

    const actions = wrapper.find('.browser__actions').text();
    expect(actions).toContain('批量下载');
    expect(actions).toContain('上传');
  });

  it('空目录显示空态文案', async () => {
    mockFetchOnce(fileList([]));
    const wrapper = mount(App);
    await flushPromises();

    expect(wrapper.find('.file-list__empty').text()).toBe('空目录');
  });

  it('选中文件后计数与批量下载按钮可用', async () => {
    mockFetchOnce(
      fileList([{ name: 'a.txt', path: 'a.txt', isDirectory: false, size: 10, mtime: now }]),
    );
    const wrapper = mount(App);
    await flushPromises();

    expect(wrapper.find('.browser__selected').text()).toContain('已选 0 项');
    await wrapper.find('.file-row__check').setValue(true);
    expect(wrapper.find('.browser__selected').text()).toContain('已选 1 项');
  });

  it('接口失败时显示错误文案', async () => {
    mockFetchOnce({ code: 'internalError' }, false, 500);
    const wrapper = mount(App);
    await flushPromises();

    expect(wrapper.find('.browser__error').text()).toBe('服务器内部错误');
  });
});

describe('App 批量下载', () => {
  const oneFile = fileList([
    { name: 'a.txt', path: 'a.txt', isDirectory: false, size: 10, mtime: now },
  ]);

  /** 挂载页面、选中文件并点击批量下载按钮 */
  async function clickDownload(wrapper: ReturnType<typeof mount>) {
    await flushPromises();
    await wrapper.find('.file-row__check').setValue(true);
    const btn = wrapper.findAll('button').find((w) => w.text().includes('批量下载'))!;
    await btn.trigger('click');
    await flushPromises();
    return btn;
  }

  it('打包完成后用新标签打开一次性下载地址', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => oneFile })
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ url: '/api/download-batch/abc' }) });
    vi.stubGlobal('fetch', fetchMock);
    const clicked: HTMLAnchorElement[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      clicked.push(this);
    });

    const wrapper = mount(App);
    const btn = await clickDownload(wrapper);

    // 第二次请求为 POST /api/download-batch,携带选中路径
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenLastCalledWith(
      '/api/download-batch',
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ files: ['a.txt'] }) }),
    );
    // 新标签打开返回的下载地址,点击后从 DOM 移除
    expect(clicked).toHaveLength(1);
    expect(clicked[0].getAttribute('href')).toBe('/api/download-batch/abc');
    expect(clicked[0].getAttribute('target')).toBe('_blank');
    expect(document.body.querySelectorAll('a')).toHaveLength(0);
    expect(btn.attributes('disabled')).toBeUndefined();
    wrapper.unmount();
  });

  it('打包接口返回非 200 时显示错误文案', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => oneFile })
      .mockResolvedValueOnce({ ok: false, status: 400, json: async () => ({ code: 'download.empty' }) });
    vi.stubGlobal('fetch', fetchMock);

    const wrapper = mount(App);
    await clickDownload(wrapper);

    expect(wrapper.find('.browser__error').text()).toBe('请至少选择一个文件或文件夹');
    wrapper.unmount();
  });

  it('打包请求进行中禁用批量下载按钮,完成后恢复', async () => {
    let resolveBatch!: (value: unknown) => void;
    const batchPromise = new Promise((r) => {
      resolveBatch = r;
    });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => oneFile })
      .mockReturnValueOnce(batchPromise);
    vi.stubGlobal('fetch', fetchMock);
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    const wrapper = mount(App);
    await flushPromises();
    await wrapper.find('.file-row__check').setValue(true);
    const btn = wrapper.findAll('button').find((w) => w.text().includes('批量下载'))!;

    await btn.trigger('click');
    await flushPromises();
    expect(btn.attributes('disabled')).toBeDefined();

    resolveBatch({ ok: true, status: 200, json: async () => ({ url: '/api/download-batch/abc' }) });
    await flushPromises();
    expect(btn.attributes('disabled')).toBeUndefined();
    wrapper.unmount();
  });
});
