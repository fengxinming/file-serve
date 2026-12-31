/**
 * 群聊路由:手机 / 电脑之间互传纯文本消息。
 * - GET  /api/chat/messages:拉取内存中的历史消息;
 * - POST /api/chat/messages:发送文本,发送者 IP 由服务端从连接读取并随消息广播;
 * - GET  /api/chat/stream:SSE 长连接,实时推送新消息。
 *
 * 消息仅保存在内存,服务停止即清空;不落盘、不产生文件。无系统消息。
 */
import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ServerResponse } from 'node:http';
import type { ChatMessage, ChatHistoryResponse, ChatStreamEvent } from '../../shared/types.ts';
import type { ChatSendBody } from '../types.ts';

/** 内存历史消息上限,超出后丢弃最早的消息 */
const MAX_MESSAGES = 200;

/** 单条消息文本长度上限 */
const MAX_TEXT_LENGTH = 4000;

/**
 * 从请求中读取客户端 IP 并规范化。
 * IPv4-mapped IPv6(::ffff:192.168.1.2)去掉前缀,本机 ::1 统一显示为 127.0.0.1。
 * @param req Fastify 请求
 * @returns 可读的客户端 IP 字符串
 */
export function clientIp(req: FastifyRequest): string {
  const raw = req.ip || req.socket.remoteAddress || '';
  const ip = raw.replace(/^::ffff:/, '');
  return ip === '::1' ? '127.0.0.1' : ip;
}

/**
 * 注册群聊路由。
 * @param fastify Fastify 实例
 */
export async function setupChatRoutes(fastify: FastifyInstance) {
  const messages: ChatMessage[] = [];
  const subscribers = new Set<ServerResponse>();
  // 服务进程实例标识:重启后变化,客户端据此清空旧消息(否则新 id 从 1 重排会与旧消息冲突)
  const epoch = randomUUID();
  let idSeq = 0;

  /** 向所有 SSE 订阅者推送一条消息 */
  function broadcast(msg: ChatMessage) {
    const event: ChatStreamEvent = { epoch, message: msg };
    const payload = `data: ${JSON.stringify(event)}\n\n`;
    for (const res of subscribers) {
      try {
        res.write(payload);
      } catch {
        subscribers.delete(res);
      }
    }
  }

  // 历史消息:按发送顺序返回内存中的全部消息,并附带当前实例 epoch
  fastify.get('/api/chat/messages', async () => {
    const history: ChatHistoryResponse = { epoch, messages };
    return history;
  });

  // 发送消息:IP 由服务端从连接取,客户端无法伪造
  fastify.post<{ Body: ChatSendBody }>('/api/chat/messages', async (req, reply) => {
    const raw = req.body?.text;
    if (typeof raw !== 'string' || raw.trim().length === 0) {
      return reply.status(400).send({ code: 'chat.empty' });
    }
    const text = raw.trim();
    if (text.length > MAX_TEXT_LENGTH) {
      return reply.status(400).send({ code: 'chat.tooLong' });
    }
    const msg: ChatMessage = {
      id: ++idSeq,
      ip: clientIp(req),
      text,
      time: Date.now(),
    };
    messages.push(msg);
    if (messages.length > MAX_MESSAGES) {
      messages.splice(0, messages.length - MAX_MESSAGES);
    }
    broadcast(msg);
    return reply.status(201).send(msg);
  });

  // SSE 推送:关闭全局压缩钩子,避免压缩缓冲导致消息延迟;hijack 后由本处理器持有响应
  fastify.get('/api/chat/stream', { compress: false }, (req, reply) => {
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write(': connected\n\n');
    subscribers.add(res);

    // 心跳注释行,防止代理或移动网络超时断开
    const heartbeat = setInterval(() => {
      try {
        res.write(': ping\n\n');
      } catch {
        cleanup();
      }
    }, 25000);

    function cleanup() {
      clearInterval(heartbeat);
      subscribers.delete(res);
    }

    req.raw.on('close', cleanup);
    req.raw.on('error', cleanup);
  });
}
