import type * as fastifyStatic from '@fastify/static';
import type { Lang } from '../shared/types.ts';

/** createServer 需要的最小参数集 */
export interface CreateServerOptions {
  root?: string;
  debug?: boolean;
  cors?: boolean;
  compress?: boolean;
  lang?: Lang;
}

/** startServer 在基础参数上扩展生产启动专属项 */
export interface ServerOptions extends CreateServerOptions {
  port?: number;
  listen?: string;
  open?: boolean;
}

/** 构建产物入口资源路径 */
export interface EntryAssets {
  /** 前端入口 JS 路径(相对站点根,如 /assets/index-xxx.js) */
  entryJs: string;
  /** 前端入口 CSS 路径(相对站点根,可能为空) */
  entryCss: string;
}

/** 模板渲染参数(与 index.pug 中使用的变量一一对应) */
export interface PageParams extends EntryAssets {
  /** 界面语言 */
  lang: Lang;
}

/** 解析后的目标路径:字面路径与经符号链接解析后的真实路径 */
export interface ResolvedTarget {
  fullPath: string;
  realPath: string;
}

/** 文件路由注册选项 */
export interface FileRouteOptions {
  root: string;
  zipDir?: string;
  zipTtlMs?: number;
}

/** 上传路由注册选项 */
export interface UploadRouteOptions {
  uploadDir: string;
  root: string;
}

/** 批量下载:一次性地址对应的临时 zip 文件与 TTL 定时器 */
export interface ZipEntry {
  fileName: string;
  timer: ReturnType<typeof setTimeout>;
}

/** reply.download 选项:显式携带 root(@fastify/static 类型未声明该字段) */
export type DownloadOptions = fastifyStatic.SendOptions & { root: string };

/** GET /api/files 查询参数 */
export interface FileListQuery {
  dir?: string;
}

/** GET /api/download/* 路径参数 */
export interface DownloadPathParams {
  '*': string;
}

/** POST /api/download-batch 请求体 */
export interface DownloadBatchBody {
  files: string[];
}

/** GET /api/download-batch/:id 路径参数 */
export interface DownloadBatchParams {
  id: string;
}

/** 上传任务路径参数(DELETE / GET /api/upload/:fileId) */
export interface UploadFileParams {
  fileId: string;
}

/** POST /api/chat/messages 请求体 */
export interface ChatSendBody {
  text?: unknown;
}
