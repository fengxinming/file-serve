import type { Upload } from 'tus-js-client';

/** 上传任务状态 */
export type UploadTaskStatus = 'waiting' | 'uploading' | 'paused' | 'completed' | 'error';

/** 上传任务 */
export interface UploadTask {
  id: number;
  file: File;
  upload: Upload | null;
  status: UploadTaskStatus;
  /** 是否已加入“全部上传”队列:只有入队任务的完成/失败才会自动调度下一个 waiting 任务 */
  queued: boolean;
  progress: number;
  error: string;
}

/** 批量下载打包接口响应 */
export interface DownloadBatchResponse {
  /** 临时 zip 的一次性下载地址,连接关闭后服务端即删除对应文件 */
  url: string;
}

/** 公共文件选择组件 props */
export interface FileSelectProps {
  multiple?: boolean;
  accept?: string;
  disabled?: boolean;
}

/** 公共文件选择组件事件 */
export interface FileSelectEmits {
  (e: 'select', files: File[]): void;
}

/** 群聊面板 props */
export interface ChatPanelProps {
  modelValue: boolean;
}

/** 群聊面板事件 */
export interface ChatPanelEmits {
  (e: 'update:modelValue', value: boolean): void;
}

/** 上传面板 props */
export interface UploadPanelProps {
  modelValue: boolean;
}

/** 上传面板事件 */
export interface UploadPanelEmits {
  (e: 'update:modelValue', value: boolean): void;
  (e: 'uploaded'): void;
}

declare global {
  interface Window {
    __FS_IP__?: string;
    __FS_LANG__?: string;
  }
}
