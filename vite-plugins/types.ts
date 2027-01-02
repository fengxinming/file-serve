import type { FastifyInstance } from 'fastify';

/** vite-plugin-fastify 插件选项 */
export interface Options {
  createServer: () => FastifyInstance | Promise<FastifyInstance>;
}
