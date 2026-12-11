import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  classifyRumRating,
  defaultSendRum,
  describeRumTarget,
  isSensitiveTokenRoute,
  isValidRumValue,
  normalizeRumRoute,
  RumMetricBuffer,
  startRumReporter,
} from './rum-reporter.js';

describe('rum-reporter', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('нормализует маршруты: вырезает query/hash, UUID, ID и одноразовые токены', () => {
    expect(
      normalizeRumRoute('/tasks/550e8400-e29b-41d4-a716-446655440000?cards=letter:123#top'),
    ).toBe('/tasks/:id');
    expect(normalizeRumRoute('/projects/123456/structure')).toBe('/projects/:id/structure');
    expect(normalizeRumRoute('/invite/AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcd')).toBe(
      '/invite/:token',
    );
    expect(normalizeRumRoute('/reset/secret-reset-tok')).toBe('/reset/:token');
    expect(normalizeRumRoute('/тест/invite/short-tok')).toBe('/invite/:token');
    expect(normalizeRumRoute('/custom/AbCdEfGhIjKlMnOpQrStUvWxYz012345')).toBe('/custom/:token');
    expect(normalizeRumRoute('/')).toBe('/');

    expect(isSensitiveTokenRoute('/invite/abc')).toBe(true);
    expect(isSensitiveTokenRoute('/reset/xyz?x=1')).toBe(true);
    expect(isSensitiveTokenRoute('/tasks/123')).toBe(false);
  });

  it('корректно классифицирует оценки INP, LCP, LOAF, CLS и отсекает значения > 60 000', () => {
    expect(classifyRumRating('INP', 180)).toBe('good');
    expect(classifyRumRating('INP', 250)).toBe('needs-improvement');
    expect(classifyRumRating('INP', 620)).toBe('poor');
    expect(classifyRumRating('LCP', 2800)).toBe('needs-improvement');
    expect(classifyRumRating('LCP', 4500)).toBe('poor');
    expect(classifyRumRating('LOAF', 350)).toBe('poor');
    expect(classifyRumRating('CLS', 0.3)).toBe('poor');
    expect(isValidRumValue(250)).toBe(true);
    expect(isValidRumValue(60_001)).toBe(false);
    expect(isValidRumValue(Number.NaN)).toBe(false);
  });

  it('безопасно описывает DOM-элемент без пользовательского текста', () => {
    const btn = {
      tagName: 'BUTTON',
      id: '',
      textContent: 'Секретное название договора',
      getAttribute: (name: string) => (name === 'data-rum' ? 'task-save' : null),
    } as unknown as EventTarget;
    expect(describeRumTarget(btn)).toBe('button.task-save');

    const input = {
      tagName: 'INPUT',
      id: 'search_input',
      getAttribute: () => null,
    } as unknown as EventTarget;
    expect(describeRumTarget(input)).toBe('input#search_input');

    expect(describeRumTarget(null)).toBeUndefined();
    expect(
      describeRumTarget({
        tagName: 'DIV',
        id: '',
        getAttribute: () => null,
      } as unknown as EventTarget),
    ).toBe('div');
  });

  it('буферизует, авто-сбрасывает по лимиту и таймеру, и не копит записи без токена', () => {
    vi.useFakeTimers();
    const send = vi.fn();

    // Без токена записи отбрасываются на push (исключена утечка между сессиями).
    let token: string | null = null;
    const buffer = new RumMetricBuffer({
      getAccessToken: () => token,
      send,
      flushIntervalMs: 1_000,
    });
    buffer.push({ name: 'INP', value: 260, rating: 'needs-improvement', route: '/chat' });
    token = 'jwt-token';
    buffer.flush();
    expect(send).not.toHaveBeenCalled();

    // Невалидное значение > 60 000 отбрасывается.
    buffer.push({ name: 'LCP', value: 75_000, rating: 'poor', route: '/tasks' });
    buffer.flush();
    expect(send).not.toHaveBeenCalled();

    // Авто-сброс по достижении MAX_BUFFER_SIZE (10).
    for (let i = 0; i < 10; i += 1) {
      buffer.push({ name: 'INP', value: 220 + i, rating: 'needs-improvement', route: '/tasks' });
    }
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]?.[0]).toHaveLength(10);

    // Периодический сброс по таймеру и остановка.
    buffer.startTimer();
    buffer.push({ name: 'LOAF', value: 180, rating: 'needs-improvement', route: '/chat' });
    vi.advanceTimersByTime(1_000);
    expect(send).toHaveBeenCalledTimes(2);
    buffer.push({ name: 'INP', value: 300, rating: 'needs-improvement', route: '/letters' });
    buffer.stop();
    expect(send).toHaveBeenCalledTimes(3);
  });

  it('defaultSendRum отправляет POST с Bearer и keepalive и молча гасит ошибки сети', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error('offline'));
    vi.stubGlobal('fetch', fetchMock);
    defaultSendRum(
      [{ name: 'INP', value: 240, rating: 'needs-improvement', route: '/tasks' }],
      'tok-123',
    );
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/observability/rum',
      expect.objectContaining({
        method: 'POST',
        keepalive: true,
        credentials: 'same-origin',
        headers: expect.objectContaining({ authorization: 'Bearer tok-123' }),
      }),
    );
  });

  it('startRumReporter собирает INP, LOAF и LCP, игнорирует /invite/* и корректно останавливается', () => {
    const listeners = new Map<string, () => void>();
    const docListeners = new Map<string, () => void>();
    let visibilityState: 'visible' | 'hidden' = 'visible';

    vi.stubGlobal('window', {
      location: { pathname: '/tasks/550e8400-e29b-41d4-a716-446655440000' },
      addEventListener: (ev: string, fn: () => void) => listeners.set(ev, fn),
      removeEventListener: (ev: string) => listeners.delete(ev),
    });
    vi.stubGlobal('document', {
      get visibilityState() {
        return visibilityState;
      },
      addEventListener: (ev: string, fn: () => void) => docListeners.set(ev, fn),
      removeEventListener: (ev: string) => docListeners.delete(ev),
    });

    const callbacks = new Map<string, (list: { getEntries: () => unknown[] }) => void>();
    const disconnectSpy = vi.fn();
    class MockPerformanceObserver {
      static supportedEntryTypes = ['event', 'largest-contentful-paint', 'long-animation-frame'];
      private readonly cb: (list: { getEntries: () => unknown[] }) => void;
      constructor(cb: (list: { getEntries: () => unknown[] }) => void) {
        this.cb = cb;
      }
      observe(opts: { type: string }) {
        callbacks.set(opts.type, this.cb);
      }
      disconnect() {
        disconnectSpy();
      }
    }
    vi.stubGlobal('PerformanceObserver', MockPerformanceObserver);

    const send = vi.fn();
    let currentPath = '/tasks/550e8400-e29b-41d4-a716-446655440000';
    const stop = startRumReporter({
      getAccessToken: () => 'jwt-live',
      getPathname: () => currentPath,
      send,
    });
    // Повторный вызов идемпотентен.
    expect(startRumReporter({ send })).toBe(stop);

    // 1. Валидный INP и LOAF на обычном маршруте.
    callbacks.get('event')?.({
      getEntries: () => [
        { interactionId: 0, duration: 300 },
        { interactionId: 1, duration: 100 },
        {
          interactionId: 2,
          duration: 280,
          target: { tagName: 'BUTTON', id: 'save', getAttribute: () => null },
        },
      ],
    });
    callbacks.get('long-animation-frame')?.({
      getEntries: () => [{ duration: 90 }, { duration: 210 }],
    });

    // 2. События на маршруте с одноразовым токеном не собираются вообще.
    currentPath = '/invite/VerySecretInvitationToken1234567890';
    callbacks.get('event')?.({
      getEntries: () => [{ interactionId: 3, duration: 400 }],
    });

    // 3. Возвращаемся на обычный маршрут, фиксируем LCP и скрываем вкладку.
    currentPath = '/projects';
    callbacks.get('largest-contentful-paint')?.({
      getEntries: () => [{ startTime: 3200 }],
    });
    visibilityState = 'hidden';
    docListeners.get('visibilitychange')?.();

    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]?.[0]).toEqual([
      {
        name: 'INP',
        value: 280,
        rating: 'needs-improvement',
        route: '/tasks/:id',
        target: 'button#save',
      },
      {
        name: 'LOAF',
        value: 210,
        rating: 'needs-improvement',
        route: '/tasks/:id',
        target: undefined,
      },
      {
        name: 'LCP',
        value: 3200,
        rating: 'needs-improvement',
        route: '/projects',
        target: undefined,
      },
    ]);

    stop();
    expect(disconnectSpy).toHaveBeenCalledTimes(3);
  });
});
