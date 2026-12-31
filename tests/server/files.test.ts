import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, symlinkSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setupFileRoutes } from '../../src/server/routes/files.ts';

let root: string;
let outsideDir: string;
let zipDir: string;
let app: ReturnType<typeof Fastify>;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'fs-test-'));
  writeFileSync(join(root, 'a.txt'), 'hello');
  writeFileSync(join(root, 'b.log'), 'log content');
  mkdirSync(join(root, 'sub'));
  writeFileSync(join(root, 'sub', 'c.txt'), 'world');
  // 中文名文件:验证 Content-Disposition 非 ASCII 编码后下载不 500(回归 bug)
  writeFileSync(join(root, '歌曲.mp4'), 'chinese name content');
  // 以 .. 开头的合法文件名:不能被目录穿越校验误杀
  writeFileSync(join(root, '..foo'), 'dotdot prefix');
  // 符号链接三种情况:指向 root 之外 / 断链 / 指向 root 内部
  outsideDir = mkdtempSync(join(tmpdir(), 'fs-outside-'));
  writeFileSync(join(outsideDir, 'secret.txt'), 'secret');
  symlinkSync(join(outsideDir, 'secret.txt'), join(root, 'escape-link'));
  symlinkSync(join(root, 'no-such-target'), join(root, 'broken-link'));
  symlinkSync(join(root, 'a.txt'), join(root, 'inside-link'));

  // 预先放一个遗留临时 zip,验证 setupFileRoutes 启动时会清空临时目录
  zipDir = join(root, '.zips');
  mkdirSync(zipDir, { recursive: true });
  writeFileSync(join(zipDir, 'stale.zip'), 'stale');

  app = Fastify();
  // 提供 reply.download 装饰(serve:false 不抢路由),与 createServer 中 dev 场景的注册一致
  await app.register(fastifyStatic, { root, decorateReply: true, serve: false });
  await setupFileRoutes(app, { root, zipDir });
  await app.ready();
});

afterAll(async () => {
  await app.close();
  rmSync(root, { recursive: true, force: true });
  rmSync(outsideDir, { recursive: true, force: true });
});

describe('GET /api/files', () => {
  it('列出根目录', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/files?dir=.' });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.currentPath).toBe('.');
    const names = body.items.map((i: { name: string }) => i.name);
    expect(names).toContain('a.txt');
    expect(names).toContain('sub');
  });

  it('目录穿越返回 400 file.pathInvalid', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/files?dir=../../etc/passwd' });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ code: 'file.pathInvalid' });
  });

  it('不存在的目录返回 500 internalError', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/files?dir=not-exist' });
    expect(res.statusCode).toBe(500);
    expect(res.json().code).toBe('internalError');
  });

  it('断链符号链接不会让列表 500,越界链接被跳过', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/files?dir=.' });
    expect(res.statusCode).toBe(200);
    const names = res.json().items.map((i: { name: string }) => i.name);
    expect(names).not.toContain('broken-link');
    expect(names).not.toContain('escape-link');
    expect(names).toContain('inside-link');
  });
});

describe('GET /api/download/*', () => {
  it('下载存在的文件返回 200', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/download/a.txt' });
    expect(res.statusCode).toBe(200);
    expect(res.body).toBe('hello');
  });

  it('目录穿越（编码 %2F）返回 400 file.pathInvalid', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/download/..%2F..%2Fetc%2Fpasswd' });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ code: 'file.pathInvalid' });
  });

  it('字面 ../ 被 URL 规范化后由框架兜底拒绝', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/download/../../etc/passwd' });
    expect(res.statusCode).toBe(404);
  });

  it('不存在的文件返回 404 file.notFound', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/download/nope.txt' });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ code: 'file.notFound' });
  });

  it('下载目录返回 400 file.isDirectory', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/download/sub' });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ code: 'file.isDirectory' });
  });

  it('中文文件名下载返回 200 且内容完整(RFC 5987 编码)', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/download/' + encodeURIComponent('歌曲.mp4') });
    expect(res.statusCode).toBe(200);
    expect(res.body).toBe('chinese name content');
    // 中文名应以 filename*=UTF-8'' 形式编码,而非裸塞非 ASCII 进 header
    expect(res.headers['content-disposition']).toContain("filename*=UTF-8''");
  });

  it('以 .. 开头的合法文件名可正常下载(不被目录穿越校验误杀)', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/download/..foo' });
    expect(res.statusCode).toBe(200);
    expect(res.body).toBe('dotdot prefix');
  });

  it('指向 root 之外的符号链接拒绝下载', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/download/escape-link' });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ code: 'file.pathInvalid' });
  });

  it('指向 root 内部的符号链接可正常下载', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/download/inside-link' });
    expect(res.statusCode).toBe(200);
    expect(res.body).toBe('hello');
  });
});

describe('批量下载', () => {
  /** 发起打包请求,返回包含一次性下载地址的响应 */
  async function createPack(files: string[]) {
    return app.inject({
      method: 'POST',
      url: '/api/download-batch',
      payload: { files },
    });
  }

  /** 从一次性下载地址中取出 id */
  function idOf(url: string) {
    return url.split('/').pop()!;
  }

  it('启动时清空遗留的临时 zip', () => {
    expect(existsSync(join(zipDir, 'stale.zip'))).toBe(false);
  });

  it('空列表返回 400 download.empty', async () => {
    const res = await createPack([]);
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ code: 'download.empty' });
  });

  it('打包后返回一次性下载地址,GET 可下载 zip 且响应头完整(回归:曾整段丢失)', async () => {
    const res = await createPack(['a.txt']);
    expect(res.statusCode).toBe(200);
    const { url } = res.json();
    expect(url).toMatch(/^\/api\/download-batch\/[0-9a-f-]+$/);
    const download = await app.inject({ method: 'GET', url });
    expect(download.statusCode).toBe(200);
    expect(download.headers['content-type']).toContain('application/zip');
    expect(download.headers['content-disposition']).toContain('attachment');
    expect(download.headers['content-disposition']).toContain('files.zip');
    expect(download.rawPayload.subarray(0, 2).toString('latin1')).toBe('PK');
    expect(download.rawPayload.includes('a.txt')).toBe(true);
  });

  it('含目录穿越项时自动跳过并打包合法项', async () => {
    const res = await createPack(['a.txt', '../../etc/passwd', 'nope.txt']);
    expect(res.statusCode).toBe(200);
    const download = await app.inject({ method: 'GET', url: res.json().url });
    expect(download.statusCode).toBe(200);
    expect(download.rawPayload.includes('a.txt')).toBe(true);
    expect(download.rawPayload.includes('etc/passwd')).toBe(false);
  });

  it('指向 root 之外的符号链接不进入压缩包', async () => {
    const res = await createPack(['escape-link', 'a.txt']);
    expect(res.statusCode).toBe(200);
    const download = await app.inject({ method: 'GET', url: res.json().url });
    expect(download.statusCode).toBe(200);
    expect(download.rawPayload.includes('secret.txt')).toBe(false);
    expect(download.rawPayload.includes('a.txt')).toBe(true);
  });

  it('下载完成后临时 zip 被删除,同一地址再次访问返回 404', async () => {
    const res = await createPack(['a.txt']);
    const { url } = res.json();
    const zipFile = join(zipDir, `${idOf(url)}.zip`);
    expect(existsSync(zipFile)).toBe(true);

    const download = await app.inject({ method: 'GET', url });
    expect(download.statusCode).toBe(200);

    // 连接关闭后立即删除:zip 文件不存在,一次性地址失效
    expect(existsSync(zipFile)).toBe(false);
    const again = await app.inject({ method: 'GET', url });
    expect(again.statusCode).toBe(404);
    expect(again.json()).toEqual({ code: 'download.notFound' });
  });

  it('不存在的下载地址返回 404 download.notFound', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/download-batch/no-such-id' });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ code: 'download.notFound' });
  });

  it('HEAD 请求不会触发下载处理器(未暴露自动 HEAD 路由)', async () => {
    const res = await createPack(['a.txt']);
    const { url } = res.json();
    const zipFile = join(zipDir, `${idOf(url)}.zip`);
    const head = await app.inject({ method: 'HEAD', url });
    expect(head.statusCode).toBe(404);
    expect(existsSync(zipFile)).toBe(true);
    // 正常 GET 走完后清理
    await app.inject({ method: 'GET', url });
  });

  it('超过 TTL 未被下载的临时 zip 会被清理', async () => {
    const ttlRoot = mkdtempSync(join(tmpdir(), 'fs-zip-ttl-'));
    writeFileSync(join(ttlRoot, 'x.txt'), 'x');
    const ttlZipDir = join(ttlRoot, '.zips');
    const ttlApp = Fastify();
    await ttlApp.register(fastifyStatic, { root: ttlRoot, decorateReply: true, serve: false });
    await setupFileRoutes(ttlApp, { root: ttlRoot, zipDir: ttlZipDir, zipTtlMs: 30 });
    await ttlApp.ready();
    try {
      const res = await ttlApp.inject({
        method: 'POST',
        url: '/api/download-batch',
        payload: { files: ['x.txt'] },
      });
      const { url } = res.json();
      const zipFile = join(ttlZipDir, `${idOf(url)}.zip`);
      expect(existsSync(zipFile)).toBe(true);

      await new Promise((r) => setTimeout(r, 80));
      expect(existsSync(zipFile)).toBe(false);
      const get = await ttlApp.inject({ method: 'GET', url });
      expect(get.statusCode).toBe(404);
    } finally {
      await ttlApp.close();
      rmSync(ttlRoot, { recursive: true, force: true });
    }
  });
});
