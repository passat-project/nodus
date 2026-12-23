// @vitest-environment jsdom
import { QueryClient } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Комната беседы со счётчиком хостов (#351): одна беседа открыта сразу в
 * мессенджере и в карточке задачи — закрытие одного хоста не выводит
 * другой из комнаты (иначе пропадают прочтения/«печатает…»).
 */

const fakeSocket = {
  on: vi.fn(),
  connect: vi.fn(),
  disconnect: vi.fn(),
  emit: vi.fn(),
  io: { opts: {}, engine: { transport: { name: 'websocket' }, once: vi.fn() } },
};
vi.mock('socket.io-client', () => ({ io: () => fakeSocket }));
vi.mock('../api/api-mock-config.js', () => ({ isDomainMocked: () => false }));
vi.mock('../auth-store.js', () => ({
  useAuthStore: { getState: () => ({ status: 'authenticated', accessToken: 't' }) },
}));

const { connectChatSocket, disconnectChatSocket, joinConversation, leaveConversation } =
  await import('./socket-client.js');

const emitted = (event: string) => fakeSocket.emit.mock.calls.filter(([e]) => e === event).length;

describe('socket-client: комната беседы со счётчиком хостов (#351)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    connectChatSocket(new QueryClient({ defaultOptions: { queries: { retry: false } } }));
  });

  afterEach(() => {
    disconnectChatSocket();
  });

  it('два хоста одной беседы: один join, leave — только после ухода последнего', () => {
    joinConversation('c1');
    joinConversation('c1');
    expect(emitted('conv:join')).toBe(1);

    leaveConversation('c1');
    expect(emitted('conv:leave')).toBe(0);

    leaveConversation('c1');
    expect(emitted('conv:leave')).toBe(1);
  });

  it('после полного ухода повторное открытие снова входит в комнату', () => {
    joinConversation('c2');
    leaveConversation('c2');
    joinConversation('c2');
    expect(emitted('conv:join')).toBe(2);
  });

  it('временный отказ unavailable не выкидывает беседу из списка переподписки, постоянный — выкидывает (OPS-06)', () => {
    // Имитируем ответ шлюза с временной ошибкой unavailable на первый join.
    fakeSocket.emit.mockImplementationOnce(
      (
        _event: string,
        _payload: unknown,
        ack?: (res: { ok?: boolean; error?: string }) => void,
      ) => {
        ack?.({ ok: false, error: 'unavailable' });
      },
    );
    joinConversation('c-temp');
    // Эмулируем событие connect — клиент должен повторить join для c-temp.
    const connectHandler = fakeSocket.on.mock.calls.find(([ev]) => ev === 'connect')?.[1] as
      (() => void) | undefined;
    connectHandler?.();
    expect(
      fakeSocket.emit.mock.calls.filter(
        ([e, p]) =>
          e === 'conv:join' && (p as { conversationId?: string })?.conversationId === 'c-temp',
      ).length,
    ).toBe(2);

    // Постоянный отказ (forbidden) — беседа удаляется и на connect больше не переподписывается.
    fakeSocket.emit.mockImplementationOnce(
      (
        _event: string,
        _payload: unknown,
        ack?: (res: { ok?: boolean; error?: string }) => void,
      ) => {
        ack?.({ ok: false, error: 'forbidden' });
      },
    );
    joinConversation('c-denied');
    connectHandler?.();
    expect(
      fakeSocket.emit.mock.calls.filter(
        ([e, p]) =>
          e === 'conv:join' && (p as { conversationId?: string })?.conversationId === 'c-denied',
      ).length,
    ).toBe(1);
  });

  it('компенсирует conv:leave при гонке ack после ухода и поддерживает rejoinConversation (#1711)', async () => {
    const { joinConversation, leaveConversation, rejoinConversation } =
      await import('./socket-client.js');

    let deferredAck!: (res: { ok?: boolean; error?: string }) => void;
    fakeSocket.emit.mockImplementationOnce(
      (
        _event: string,
        _payload: unknown,
        ack?: (res: { ok?: boolean; error?: string }) => void,
      ) => {
        if (ack) deferredAck = ack;
      },
    );
    joinConversation('c-race');
    leaveConversation('c-race');
    deferredAck({ ok: true });
    expect(
      fakeSocket.emit.mock.calls.filter(
        ([e, p]) =>
          e === 'conv:leave' && (p as { conversationId?: string })?.conversationId === 'c-race',
      ).length,
    ).toBe(2);

    // Гонка: первый conv:join ещё в полёте (до ack forbidden), а клиент уже сделал rejoinConversation.
    let staleForbiddenAck!: (res: { ok?: boolean; error?: string }) => void;
    fakeSocket.emit.mockImplementationOnce(
      (
        _event: string,
        _payload: unknown,
        ack?: (res: { ok?: boolean; error?: string }) => void,
      ) => {
        if (ack) staleForbiddenAck = ack;
      },
    );
    joinConversation('c-rejoin-inflight');
    rejoinConversation('c-rejoin-inflight');
    // Запоздалый forbidden от первого запроса не должен выкинуть комнату новой генерации.
    staleForbiddenAck({ ok: false, error: 'forbidden' });
    expect(
      fakeSocket.emit.mock.calls.filter(
        ([e, p]) =>
          e === 'conv:join' &&
          (p as { conversationId?: string })?.conversationId === 'c-rejoin-inflight',
      ).length,
    ).toBe(2);
    leaveConversation('c-rejoin-inflight');

    // После forbidden хост ещё держит refcount — rejoinConversation заново отправляет conv:join.
    fakeSocket.emit.mockImplementationOnce(
      (
        _event: string,
        _payload: unknown,
        ack?: (res: { ok?: boolean; error?: string }) => void,
      ) => {
        ack?.({ ok: false, error: 'forbidden' });
      },
    );
    joinConversation('c-rejoin');
    rejoinConversation('c-rejoin');
    expect(
      fakeSocket.emit.mock.calls.filter(
        ([e, p]) =>
          e === 'conv:join' && (p as { conversationId?: string })?.conversationId === 'c-rejoin',
      ).length,
    ).toBe(2);
    leaveConversation('c-rejoin');
  });
});
