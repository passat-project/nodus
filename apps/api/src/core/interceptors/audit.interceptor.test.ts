import type { CallHandler, ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { lastValueFrom, of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import type { AuditRepository } from '../audit/audit.repository.js';
import { AUDIT_KEY, AUDIT_SKIP_KEY } from '../decorators/audit.decorator.js';
import { AuditInterceptor } from './audit.interceptor.js';

const METADATA = { action: 'task.create', entity: 'task' };
const USER = {
  id: 'u1',
  email: 'ivanov@nodus.by',
  displayName: 'Иванов',
  permissions: [],
};

function createInterceptor(metadata: unknown) {
  const reflector = new Reflector();
  vi.spyOn(reflector, 'getAllAndOverride').mockImplementation((key: unknown) =>
    key === AUDIT_KEY ? metadata : undefined,
  );
  const audit = { append: vi.fn().mockResolvedValue(undefined) };
  const logger = { setContext: vi.fn(), error: vi.fn() };
  const interceptor = new AuditInterceptor(
    reflector,
    audit as unknown as AuditRepository,
    logger as never,
  );
  return { interceptor, audit, logger };
}

function createContext(requestExtra: Record<string, unknown> = {}) {
  return {
    getHandler: () => () => undefined,
    getClass: () => class {},
    switchToHttp: () => ({
      getRequest: () => ({
        method: 'POST',
        url: '/api/v1/tasks',
        headers: { 'user-agent': 'Mozilla/5.0' },
        ip: '10.0.0.1',
        id: 'req-1',
        user: USER,
        ...requestExtra,
      }),
      getResponse: () => ({ statusCode: 201 }),
    }),
  } as unknown as ExecutionContext;
}

function createNext(body: unknown = { id: 't1' }): CallHandler {
  return { handle: () => of(body) };
}

describe('AuditInterceptor', () => {
  it('маршрут без @Audit — записи нет', async () => {
    const { interceptor, audit } = createInterceptor(undefined);
    await lastValueFrom(interceptor.intercept(createContext(), createNext()));
    expect(audit.append).not.toHaveBeenCalled();
  });

  it('после успешного ответа пишет аудит с актором, ip, ua и entityId', async () => {
    const { interceptor, audit } = createInterceptor(METADATA);
    await lastValueFrom(interceptor.intercept(createContext(), createNext({ id: 't1' })));
    // tap-запись fire-and-forget — ждём микротаск
    await new Promise((resolve) => setImmediate(resolve));
    expect(audit.append).toHaveBeenCalledWith({
      actorId: 'u1',
      action: 'task.create',
      entityType: 'task',
      entityId: 't1',
      details: {
        method: 'POST',
        path: '/api/v1/tasks',
        statusCode: 201,
        traceId: 'req-1',
      },
      ip: '10.0.0.1',
      userAgent: 'Mozilla/5.0',
    });
  });

  it('entityId берётся из entryId ответа, когда поля id нет (#1049 timer pause/resume)', async () => {
    const { interceptor, audit } = createInterceptor(METADATA);
    await lastValueFrom(interceptor.intercept(createContext(), createNext({ entryId: 'time-1' })));
    await new Promise((resolve) => setImmediate(resolve));
    expect(audit.append).toHaveBeenCalledWith(expect.objectContaining({ entityId: 'time-1' }));
  });

  it('entityId берётся из параметра entryId, когда id в маршруте нет (#1049 time_delete)', async () => {
    const { interceptor, audit } = createInterceptor(METADATA);
    const context = createContext({ params: { entryId: 'time-9' } });
    // DELETE/стоп-подобные ответы без тела id — единственный источник это параметр.
    await lastValueFrom(interceptor.intercept(context, createNext({ ok: true })));
    await new Promise((resolve) => setImmediate(resolve));
    expect(audit.append).toHaveBeenCalledWith(expect.objectContaining({ entityId: 'time-9' }));
  });

  it('entity=message: messageId приоритетнее id беседы (#1121 poll_export)', async () => {
    const { interceptor, audit } = createInterceptor({
      action: 'chat.poll_export',
      entity: 'message',
    });
    const context = createContext({ params: { id: 'conv-1', messageId: 'msg-1' } });
    await lastValueFrom(interceptor.intercept(context, createNext({ ok: true })));
    await new Promise((resolve) => setImmediate(resolve));
    expect(audit.append).toHaveBeenCalledWith(expect.objectContaining({ entityId: 'msg-1' }));
  });

  it('сбой записи аудита не роняет ответ', async () => {
    const { interceptor, audit, logger } = createInterceptor(METADATA);
    audit.append.mockRejectedValue(new Error('db down'));
    const result = await lastValueFrom(interceptor.intercept(createContext(), createNext()));
    await new Promise((resolve) => setImmediate(resolve));
    expect(result).toEqual({ id: 't1' });
    expect(logger.error).toHaveBeenCalledOnce();
  });

  it('анонимный опрос: журнал без actorId, ip и user-agent (#1121)', async () => {
    const { interceptor, audit } = createInterceptor({
      action: 'chat.poll_vote',
      entity: 'message',
    });
    const context = createContext({ params: { id: 'conv-1', messageId: 'msg-1' } });
    await lastValueFrom(
      interceptor.intercept(
        context,
        createNext({ id: 'msg-1', poll: { anonymous: true, pollId: 'p1' } }),
      ),
    );
    await new Promise((resolve) => setImmediate(resolve));
    expect(audit.append).toHaveBeenCalledWith(
      expect.objectContaining({ actorId: null, ip: undefined, userAgent: undefined }),
    );
  });

  it('закрытие анонимного опроса: актор модерации остаётся в журнале (#1121)', async () => {
    const { interceptor, audit } = createInterceptor({
      action: 'chat.poll_close',
      entity: 'message',
    });
    const context = createContext({ params: { id: 'conv-1', messageId: 'msg-1' } });
    await lastValueFrom(
      interceptor.intercept(
        context,
        createNext({ id: 'msg-1', poll: { anonymous: true, pollId: 'p1' } }),
      ),
    );
    await new Promise((resolve) => setImmediate(resolve));
    expect(audit.append).toHaveBeenCalledWith(
      expect.objectContaining({ actorId: 'u1', ip: '10.0.0.1', userAgent: 'Mozilla/5.0' }),
    );
  });

  it('правка анонимного опроса: актор остаётся в журнале (#1121)', async () => {
    const { interceptor, audit } = createInterceptor({
      action: 'chat.poll_edit',
      entity: 'message',
    });
    const context = createContext({ params: { id: 'conv-1', messageId: 'msg-1' } });
    await lastValueFrom(
      interceptor.intercept(
        context,
        createNext({ id: 'msg-1', poll: { anonymous: true, pollId: 'p1' } }),
      ),
    );
    await new Promise((resolve) => setImmediate(resolve));
    expect(audit.append).toHaveBeenCalledWith(expect.objectContaining({ actorId: 'u1' }));
  });

  it('открытый опрос: актор и сетевые данные остаются в журнале (#1121)', async () => {
    const { interceptor, audit } = createInterceptor({
      action: 'chat.poll_vote',
      entity: 'message',
    });
    const context = createContext({ params: { id: 'conv-1', messageId: 'msg-1' } });
    await lastValueFrom(
      interceptor.intercept(
        context,
        createNext({ id: 'msg-1', poll: { anonymous: false, pollId: 'p1' } }),
      ),
    );
    await new Promise((resolve) => setImmediate(resolve));
    expect(audit.append).toHaveBeenCalledWith(
      expect.objectContaining({ actorId: 'u1', ip: '10.0.0.1', userAgent: 'Mozilla/5.0' }),
    );
  });

  it('флаг AUDIT_SKIP_KEY на запросе гасит запись — семантический no-op без аудита (#1049)', async () => {
    const { interceptor, audit } = createInterceptor(METADATA);
    const result = await lastValueFrom(
      interceptor.intercept(createContext({ [AUDIT_SKIP_KEY]: true }), createNext()),
    );
    await new Promise((resolve) => setImmediate(resolve));
    // Ответ пользователю не меняется — пропускается только запись в журнал.
    expect(result).toEqual({ id: 't1' });
    expect(audit.append).not.toHaveBeenCalled();
  });

  it('маскирует percent-encoded токен и отрезает #fragment в details.path (W1-10)', async () => {
    const { interceptor, audit } = createInterceptor({
      action: 'directory.invitation_accepted',
      entity: 'user',
    });
    const context = createContext({
      url: '/api/v1/%69nvitations/raw-secret-token/accept#frag?x=1',
    });
    await lastValueFrom(interceptor.intercept(context, createNext({ id: 'u1' })));
    await new Promise((resolve) => setImmediate(resolve));
    expect(audit.append).toHaveBeenCalledWith(
      expect.objectContaining({
        details: expect.objectContaining({ path: '/api/v1/invitations/[redacted]/accept' }),
      }),
    );
  });
});
