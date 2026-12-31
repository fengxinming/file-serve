/**
 * 文件浏览与下载路由:
 * - GET /api/files:列出指定目录(文件夹在前、文件在后,均按名称排序);
 * - GET /api/download/*:下载单个文件;
 * - POST /api/download-batch:将多个文件/目录打包为临时 zip 文件,返回一次性下载地址;
 * - GET /api/download-batch/:id:按一次性地址发送临时 zip,连接关闭后即删除。
 */
import {
  readdirSync,
  statSync,
  lstatSync,
  realpathSync,
  existsSync,
  createWriteStream,
  mkdirSync,
  rmSync,
  unlinkSync,
} from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join, resolve, relative, basename, isAbsolute, sep } from 'node:path';
import { ZipArchive } from 'archiver';
import type { FastifyInstance } from 'fastify';
import type { FileItem, FileListResponse } from '../../shared/types.ts';
import type {
  DownloadBatchBody,
  DownloadBatchParams,
  DownloadOptions,
  DownloadPathParams,
  FileListQuery,
  FileRouteOptions,
  ResolvedTarget,
  ZipEntry,
} from '../types.ts';

// 下载统一走 @fastify/static 的 reply.download(自动判定 Content-Type 与 RFC 5987 中文名)。是否 gzip 由
// index.ts 中 --compress 开关注册的 @fastify/compress(global:true) 在 onSend 钩子里按 Content-Type 自动决策,
// 路由本身不再感知 compress 标志。

/**
 * 安全解析路径:确保结果仍位于 root 内,防止目录穿越(如 ../../etc/passwd)。
 * 只把「..」与「../」前缀视为越界,不误杀 ..foo 这类合法文件名。
 * @param root 服务根目录
 * @param target 目标相对路径
 * @returns 安全的绝对路径;若解析结果越出 root 则返回 null
 */
function safeResolve(root: string, target: string): string | null {
  const fullPath = resolve(root, target);
  const rel = relative(root, fullPath);
  const isInside = rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
  return isInside ? fullPath : null;
}

/**
 * 取 root 的真实路径:root 自身也可能是符号链接(macOS 的 /var → /private/var 即是),
 * 后续与真实路径比较时必须双方都解析过,否则会把合法路径误判为越界。
 * @param root 服务根目录
 * @returns 真实根目录;解析失败时回退为 resolve 结果
 */
function realRootOf(root: string): string {
  try {
    return realpathSync(root);
  } catch {
    return resolve(root);
  }
}

/**
 * 判断真实路径是否位于真实根目录之内。
 * @param rootReal 真实根目录
 * @param realPath 已解析符号链接的真实路径
 * @returns 是否位于 root 之内
 */
function isInsideReal(rootReal: string, realPath: string): boolean {
  const rel = relative(rootReal, realPath);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

/**
 * 解析目标路径:先做字面路径越界检查,再解析符号链接,确保最终目标仍在 root 之内。
 * @param root 服务根目录
 * @param rootReal 真实根目录
 * @param target 目标相对路径
 * @returns 字面路径与真实路径;字面越界 / 不存在 / 符号链接断链 / 链接指向 root 之外时返回 null
 */
function resolveTarget(root: string, rootReal: string, target: string): ResolvedTarget | null {
  const fullPath = safeResolve(root, target);
  if (!fullPath) {
    return null;
  }
  let realPath: string;
  try {
    realPath = realpathSync(fullPath);
  } catch {
    return null;
  }
  if (!isInsideReal(rootReal, realPath)) {
    return null;
  }
  return { fullPath, realPath };
}

/**
 * 注册文件浏览 / 下载 / 批量下载路由。
 * @param fastify Fastify 实例
 * @param options 路由选项(服务根目录、批量下载临时 zip 目录、临时 zip 存活时长)
 */
export async function setupFileRoutes(fastify: FastifyInstance, options: FileRouteOptions) {
  const { root } = options;
  // root 的真实路径:用于校验符号链接是否指向 root 之外
  const rootReal = realRootOf(root);
  // reply.download 不会自动读取 @fastify/static 注册时的 root(实测不传 root 直接 404),必须显式传入。
  // @fastify/static 的 SendOptions 类型未声明运行时会读取的 root,故用 DownloadOptions(精确交叉类型,不引入 as any)。
  const downloadOpts = { root } as DownloadOptions;

  // 批量下载临时 zip 目录:启动时清空,避免上次进程遗留文件占用磁盘;默认位于 root 下隐藏目录
  const zipDir = options.zipDir ?? resolve(root, '.zips');
  const zipTtlMs = options.zipTtlMs ?? 10 * 60 * 1000;
  rmSync(zipDir, { recursive: true, force: true });
  mkdirSync(zipDir, { recursive: true });
  const zipDownloadOpts = { root: zipDir } as DownloadOptions;
  // 一次性下载地址 → 临时 zip 文件(仅存内存,服务重启即失效)
  const zips = new Map<string, ZipEntry>();

  /**
   * 删除临时 zip 并移除一次性地址映射。幂等:重复调用或文件已不存在均不抛错。
   * @param id 一次性下载地址中的 id
   */
  function removeZip(id: string) {
    const entry = zips.get(id);
    if (!entry) {
      return;
    }
    clearTimeout(entry.timer);
    zips.delete(id);
    try {
      unlinkSync(join(zipDir, entry.fileName));
    } catch {
      // 文件已被删除(如连接关闭事件重复触发)时忽略
    }
  }

  // 文件列表:解析目录 → 过滤隐藏项 → 文件夹与文件分别排序后合并返回
  fastify.get<{ Querystring: FileListQuery }>('/api/files', async (req, reply) => {
    const dir = req.query.dir || '.';
    const fullPath = safeResolve(root, dir);
    // 路径越界(目录穿越)直接拒绝
    if (!fullPath) {
      return reply.status(400).send({ code: 'file.pathInvalid' });
    }
    // 被请求的目录本身可能是指向 root 之外的符号链接,按真实路径再校验一次
    let dirReal: string | null = null;
    try {
      dirReal = realpathSync(fullPath);
    } catch {
      dirReal = null; // 目录不存在:交由下面的 readdir 统一报 internalError
    }
    if (dirReal !== null && !isInsideReal(rootReal, dirReal)) {
      return reply.status(400).send({ code: 'file.pathInvalid' });
    }
    try {
      const entries = readdirSync(fullPath, { withFileTypes: true });
      const folders: FileItem[] = [];
      const files: FileItem[] = [];
      for (const entry of entries) {
        // 跳过隐藏项(除上级目录外的 . 开头条目)
        if (entry.name.startsWith('.') && entry.name !== '..') {
          continue;
        }
        const entryPath = join(fullPath, entry.name);
        // lstat 不跟随符号链接:断链的符号链接也不会抛错(旧实现用 statSync,断链会让整个列表 500)
        const linkStats = lstatSync(entryPath);
        let isDirectory = entry.isDirectory();
        let size = linkStats.size;
        let mtime = linkStats.mtime.getTime();
        if (linkStats.isSymbolicLink()) {
          // 符号链接:目标必须存在且仍位于 root 之内,否则跳过(断链 / 越界)
          let targetReal: string;
          try {
            targetReal = realpathSync(entryPath);
          } catch {
            continue;
          }
          if (!isInsideReal(rootReal, targetReal)) {
            continue;
          }
          const targetStats = statSync(entryPath);
          isDirectory = targetStats.isDirectory();
          size = targetStats.size;
          mtime = targetStats.mtime.getTime();
        }
        const item: FileItem = {
          name: entry.name,
          path: relative(root, entryPath),
          isDirectory,
          size,
          mtime,
        };
        // 文件夹与文件分组,便于前端展示时文件夹在前
        if (isDirectory) {
          folders.push(item);
        } else {
          files.push(item);
        }
      }
      // 分组内均按名称排序
      folders.sort((a, b) => a.name.localeCompare(b.name));
      files.sort((a, b) => a.name.localeCompare(b.name));
      const response: FileListResponse = {
        currentPath: dir,
        parentPath: dir === '.' ? null : dir.split('/').slice(0, -1).join('/') || '.',
        items: [...folders, ...files],
      };
      reply.send(response);
    } catch (err: any) {
      reply.status(500).send({ code: 'internalError', detail: err.message });
    }
  });

  // 单个文件下载:以流方式发送,目录不可下载
  fastify.get<{ Params: DownloadPathParams }>('/api/download/*', async (req, reply) => {
    const filePath = req.params['*'];
    const fullPath = safeResolve(root, filePath);
    if (!fullPath) {
      return reply.status(400).send({ code: 'file.pathInvalid' });
    }
    if (!existsSync(fullPath)) {
      return reply.status(404).send({ code: 'file.notFound' });
    }
    // 文件可能是指向 root 之外的符号链接,按真实路径再校验一次
    const resolved = resolveTarget(root, rootReal, filePath);
    if (!resolved) {
      return reply.status(400).send({ code: 'file.pathInvalid' });
    }
    const stats = statSync(resolved.realPath);
    if (stats.isDirectory()) {
      return reply.status(400).send({ code: 'file.isDirectory' });
    }
    const fileName = basename(filePath);
    // 统一由 @fastify/static 的 reply.download 发送:自动处理 Content-Disposition(RFC 5987 中文名)/
    // Content-Type/Content-Length,并按客户端 Accept-Encoding 由 index.ts 注册的 @fastify/compress(global:true)
    // 在 onSend 钩子自动 gzip。root 必须显式传入(见闭包顶部 downloadOpts)。
    return reply.download(filePath, fileName, downloadOpts);
  });

  // 批量下载:将选中的文件/目录打包为临时 zip 文件,完成后返回一次性下载地址
  fastify.post<{ Body: DownloadBatchBody }>('/api/download-batch', async (req, reply) => {
    const { files: filePaths } = req.body;
    if (!filePaths || filePaths.length === 0) {
      return reply.status(400).send({ code: 'download.empty' });
    }
    const id = randomUUID();
    const fileName = `${id}.zip`;
    const filePath = join(zipDir, fileName);
    const archive = new ZipArchive({ zlib: { level: 6 } });
    for (const item of filePaths) {
      // 逐个校验路径安全性与存在性,非法项(含指向 root 之外的符号链接)跳过
      const resolved = resolveTarget(root, rootReal, item);
      if (!resolved) {
        continue;
      }
      const stats = statSync(resolved.realPath);
      // 目录整体打包,文件单独入包
      if (stats.isDirectory()) {
        archive.directory(resolved.realPath, basename(item));
      } else {
        archive.file(resolved.realPath, { name: basename(item) });
      }
    }
    const output = createWriteStream(filePath);
    // 同时等待两个完成信号:archiver 写完(module end)与文件流真正 flush 到磁盘(finish)
    const flushed = new Promise<void>((resolveDone, reject) => {
      output.on('finish', resolveDone);
      output.on('error', reject);
      archive.on('error', reject);
    });
    archive.pipe(output);
    try {
      await Promise.all([archive.finalize(), flushed]);
    } catch (err: any) {
      // 打包失败:销毁输出流并清掉半截 zip,返回 JSON 错误(由前端错误条展示)
      output.destroy();
      try {
        unlinkSync(filePath);
      } catch {
        // 文件可能尚未创建
      }
      return reply.status(500).send({ code: 'internalError', detail: err.message });
    }
    // TTL 兜底:生成了地址但一直没被请求下载的 zip,到期后清理
    const timer = setTimeout(() => removeZip(id), zipTtlMs);
    timer.unref();
    zips.set(id, { fileName, timer });
    return reply.send({ url: `/api/download-batch/${id}` });
  });

  // 批量下载取文件:按一次性地址发送临时 zip;连接关闭(正常下完/中途取消/断网)即删除临时文件。
  // 显式关闭自动 HEAD 路由:避免 HEAD 探测走到本处理器触发 close 把 zip 误删
  fastify.get<{ Params: DownloadBatchParams }>(
    '/api/download-batch/:id',
    { exposeHeadRoute: false },
    async (req, reply) => {
      const { id } = req.params;
      const entry = zips.get(id);
      if (!entry || !existsSync(join(zipDir, entry.fileName))) {
        removeZip(id);
        return reply.status(404).send({ code: 'download.notFound' });
      }
      reply.raw.once('close', () => removeZip(id));
      return reply.download(entry.fileName, 'files.zip', zipDownloadOpts);
    },
  );
}
