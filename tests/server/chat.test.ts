import { afterEach, expect, test } from 'vitest';
import { createServer } from '../../src/server/index.ts';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import http from 'node:http';
import type { FastifyInstance } from 'fastify';

const roots: string[] = [];
const apps: FastifyInstance[] = [];

async function buildApp(compress = false): Promise<FastifyInstance> {
  const root = mkdtempSync(join(tmpdir(), 'fs-chat-'));
  roots.push(root);
  const app = await createServer({ root, compress });
  apps.push(app);
  return app;
}

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

test('发送消息时服务端从连接读取 IP,客户端无法伪造', async () => {
  const app = await buildApp();
  const res = await app.inject({
    method: 'POST',
    url: '/api/chat/messages',
    payload: { text: '  hello  ', ip: '1.2.3.4' },
    remoteAddress: '192.168.1.42',
  });
  expect(res.statusCode).toBe(201);
  const msg = res.json();
  expect(msg.text).toBe('hello');
  expect(msg.ip).toBe('192.168.1.42');
  expect(msg.id).toBe(1);
});

test('历史消息按发送顺序返回,并附带实例 epoch', async () => {
  const app = await buildApp();
  await app.inject({ method: 'POST', url: '/api/chat/messages', payload: { text: 'first' } });
  await app.inject({ method: 'POST', url: '/api/chat/messages', payload: { text: 'second' } });
  const res = await app.inject({ method: 'GET', url: '/api/chat/messages' });
  expect(res.statusCode).toBe(200);
  const { messages, epoch } = res.json();
  expect(messages.map((m: { text: string }) => m.text)).toEqual(['first', 'second']);
  expect(typeof epoch).toBe('string');
  expect(epoch.length).toBeGreaterThan(0);
});

test('同一实例 epoch 保持不变,不同实例 epoch 不同（用于客户端识别服务重启）', async () => {
  const appA = await buildApp();
  const appB = await buildApp();
  const a1 = (await appA.inject({ method: 'GET', url: '/api/chat/messages' })).json().epoch;
  const a2 = (await appA.inject({ method: 'GET', url: '/api/chat/messages' })).json().epoch;
  const b1 = (await appB.inject({ method: 'GET', url: '/api/chat/messages' })).json().epoch;
  expect(a2).toBe(a1);
  expect(b1).not.toBe(a1);
});

test('空文本被拒绝', async () => {
  const app = await buildApp();
  const res = await app.inject({ method: 'POST', url: '/api/chat/messages', payload: { text: '   ' } });
  expect(res.statusCode).toBe(400);
  expect(res.json().code).toBe('chat.empty');
});

test('开启全局压缩时 SSE 仍明文实时推送,且未被 gzip 缓冲', async () => {
  const app = await buildApp(true);
  await app.listen({ host: '127.0.0.1', port: 0 });
  const addr = app.server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;

  const received = await new Promise<{ headers: http.IncomingHttpHeaders; data: string }>((resolve, reject) => {
    const req = http.get(
      { host: '127.0.0.1', port, path: '/api/chat/stream', headers: { 'Accept-Encoding': 'gzip' } },
      (res) => {
        let buffer = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          buffer += chunk;
          const line = buffer.split('\n').find((l) => l.startsWith('data: '));
          if (line) {
            req.destroy();
            resolve({ headers: res.headers, data: line.slice(6) });
          }
        });
        res.on('error', reject);
      },
    );
    req.on('error', (err: NodeJS.ErrnoException) => {
      if (err.code !== 'ECONNRESET') {
        reject(err);
      }
    });
    // 等待 SSE 连接建立后再发消息
    setTimeout(() => {
      void app.inject({
        method: 'POST',
        url: '/api/chat/messages',
        payload: { text: 'realtime-msg' },
        remoteAddress: '10.0.0.8',
      });
    }, 100);
  });

  expect(received.headers['content-type']).toContain('text/event-stream');
  expect(received.headers['content-encoding']).toBeUndefined();
  const event = JSON.parse(received.data);
  expect(typeof event.epoch).toBe('string');
  expect(event.epoch.length).toBeGreaterThan(0);
  const msg = event.message;
  expect(msg.text).toBe('realtime-msg');
  expect(msg.ip).toBe('10.0.0.8');
});
