import { SwaggerModule } from '@nestjs/swagger';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { describe, expect, it, vi } from 'vitest';

import { OPENAPI_DOCS_PATH, setupOpenApi } from './openapi.setup.js';

describe('setupOpenApi (W17-14)', () => {
  it('регистрирует нативный Fastify onRequest-хук ДО SwaggerModule.setup', () => {
    const order: string[] = [];
    const addHook = vi.fn((name: string) => {
      order.push(`hook:${name}`);
    });
    const app = {
      getHttpAdapter: () => ({
        getInstance: () => ({ addHook }),
      }),
    } as unknown as NestFastifyApplication;

    const createDocSpy = vi.spyOn(SwaggerModule, 'createDocument').mockImplementation(() => ({
      openapi: '3.0.0',
      info: { title: 't', version: '1' },
      paths: {},
    }));
    const setupSpy = vi.spyOn(SwaggerModule, 'setup').mockImplementation(() => {
      order.push('swagger:setup');
    });

    try {
      setupOpenApi(app, async () => ({ sub: 'u1', permissions: [] }), { requireAdmin: true });

      expect(addHook).toHaveBeenCalledWith('onRequest', expect.any(Function));
      expect(setupSpy).toHaveBeenCalledWith(
        OPENAPI_DOCS_PATH,
        app,
        expect.any(Object),
        expect.objectContaining({ customSiteTitle: 'Nodus API' }),
      );
      expect(order).toEqual(['hook:onRequest', 'swagger:setup']);
    } finally {
      createDocSpy.mockRestore();
      setupSpy.mockRestore();
    }
  });
});
