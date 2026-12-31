/**
 * 共享类型定义:客户端与服务端共用的类型集中在此,实现文件只引用不定义。
 */
import type { LANGS } from './i18n.ts';

/** 界面语言,由 LANGS 派生,保证单一数据源 */
export type Lang = (typeof LANGS)[number];

/** 文案表:语言 → 文案 key → 文案文本 */
export type Messages = Record<string, string>;

/** 文案集合:按语言分组,需覆盖 LANGS 中的每种语言 */
export type MessageSet = Record<Lang, Messages>;

/** i18n 实例接口 */
export interface I18n {
  /** 当前语言(只读) */
  readonly lang: Lang;

  /** 切换当前语言 */
  setLang(lang: Lang): void;

  /**
   * 按 key 取文案。
   * 查找顺序:当前语言 → 默认语言(zh-CN) → 原样返回 key。
   * @param key 文案 key,如 'log.title'
   * @param params 可选插值参数,文案中的 {name} 会被替换为对应值
   * @returns 文案文本
   */
  t(key: string, params?: Record<string, string | number>): string;
}

/** 文件列表条目 */
export interface FileItem {
  name: string;
  path: string;
  isDirectory: boolean;
  size: number;
  mtime: number;
}

/** 文件列表接口响应 */
export interface FileListResponse {
  currentPath: string;
  parentPath: string | null;
  items: FileItem[];
}

/** 群聊消息 */
export interface ChatMessage {
  id: number;
  ip: string;
  text: string;
  time: number;
}

/** 群聊历史接口响应;epoch 标识服务进程实例,服务重启后变化 */
export interface ChatHistoryResponse {
  epoch: string;
  messages: ChatMessage[];
}

/** 群聊 SSE 推送事件 */
export interface ChatStreamEvent {
  epoch: string;
  message: ChatMessage;
}
