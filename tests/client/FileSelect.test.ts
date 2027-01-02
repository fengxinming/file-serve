// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import FileSelect from '../../src/app/components/FileSelect.vue';

/** 给 input 写入文件列表并触发 change */
function selectFiles(input: HTMLInputElement, names: string[]) {
  Object.defineProperty(input, 'files', {
    value: names.map((n) => new File([n], n, { type: 'text/plain' })),
    configurable: true,
  });
  input.dispatchEvent(new Event('change'));
}

afterEach(() => {
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

describe('FileSelect 文件选择组件', () => {
  it('选择文件后 emit select 并清空 value（可重复选择同一文件）', () => {
    const wrapper = mount(FileSelect);
    const input = wrapper.find('input[type="file"]').element as HTMLInputElement;

    selectFiles(input, ['a.txt', 'b.txt']);

    expect(wrapper.emitted('select')).toHaveLength(1);
    const files = wrapper.emitted('select')![0][0] as File[];
    expect(files.map((f) => f.name)).toEqual(['a.txt', 'b.txt']);
    expect(input.value).toBe('');
    wrapper.unmount();
  });

  it('未选到文件时不触发 select', () => {
    const wrapper = mount(FileSelect);
    const input = wrapper.find('input[type="file"]').element as HTMLInputElement;

    selectFiles(input, []);

    expect(wrapper.emitted('select')).toBeUndefined();
    wrapper.unmount();
  });

  it('multiple / accept 透传到 input', () => {
    const wrapper = mount(FileSelect, {
      props: { multiple: true, accept: 'image/*' },
    });
    const input = wrapper.find('input[type="file"]');
    expect((input.element as HTMLInputElement).multiple).toBe(true);
    expect(input.attributes('accept')).toBe('image/*');
    wrapper.unmount();
  });

  it('disabled 时 input 禁用且 chooseFile 不触发 click', () => {
    const wrapper = mount(FileSelect, { props: { disabled: true } });
    const input = wrapper.find('input[type="file"]').element as HTMLInputElement;
    const clickSpy = vi.spyOn(input, 'click').mockImplementation(() => {});

    expect(input.disabled).toBe(true);
    (wrapper.vm as unknown as { chooseFile: () => void }).chooseFile();
    expect(clickSpy).not.toHaveBeenCalled();
    wrapper.unmount();
  });

  it('暴露 chooseFile 可命令式打开选择器', () => {
    const wrapper = mount(FileSelect);
    const input = wrapper.find('input[type="file"]').element as HTMLInputElement;
    const clickSpy = vi.spyOn(input, 'click').mockImplementation(() => {});

    (wrapper.vm as unknown as { chooseFile: () => void }).chooseFile();
    expect(clickSpy).toHaveBeenCalledTimes(1);
    wrapper.unmount();
  });
});
