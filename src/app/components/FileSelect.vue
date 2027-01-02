<script setup lang="ts">
/**
 * 公共文件选择组件(实现方式参考 Vant Uploader)。
 * - 把透明的 <input type="file"> 铺在插槽内容上方,用户点击时直接命中 input 原生弹出选择器,
 *   不依赖 JS 调用 input.click(),避免部分移动端浏览器在页面恢复后丢弃合成点击;
 * - 选完立即清空 input.value,保证连续选择同一文件也能再次触发 change。
 */
import { ref } from 'vue';
import type { FileSelectEmits, FileSelectProps } from '../types';

const props = withDefaults(defineProps<FileSelectProps>(), {
  multiple: false,
  disabled: false,
});

const emit = defineEmits<FileSelectEmits>();

/** 真实文件输入框:透明覆盖在插槽内容上 */
const inputRef = ref<HTMLInputElement | null>(null);

/**
 * 输入框 change 回调:取出文件后重置 value,再把文件数组交给父组件。
 * @param e change 事件
 */
function onChange(e: Event) {
  const input = e.target as HTMLInputElement;
  const files = Array.from(input.files || []);
  input.value = '';
  if (files.length > 0) {
    emit('select', files);
  }
}

/** 命令式打开选择器(等价于用户点击,供需要由外部事件触发的场景使用) */
function chooseFile() {
  if (!props.disabled) {
    inputRef.value?.click();
  }
}

defineExpose({ chooseFile });
</script>

<template>
  <div class="file-select">
    <slot />
    <input
      ref="inputRef"
      type="file"
      class="file-select__input"
      :accept="accept"
      :multiple="multiple"
      :disabled="disabled"
      @change="onChange"
    />
  </div>
</template>

<style scoped>
.file-select {
  position: relative;
  display: inline-block;
}

/* 覆盖在插槽内容上方:必须保持可点击(opacity:0 而非 display:none / visibility:hidden) */
.file-select__input {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  overflow: hidden;
  opacity: 0;
  cursor: pointer;
}

.file-select__input:disabled {
  cursor: not-allowed;
}

/* 触摸命中的是覆盖的 input(与按钮是兄弟节点),按钮自身不会进入 :active,补回 Vant 按钮的按压反馈 */
.file-select:active :deep(.van-button::before) {
  opacity: 0.1;
}
</style>
