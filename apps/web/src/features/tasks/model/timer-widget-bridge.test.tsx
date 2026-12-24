// @vitest-environment jsdom
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DESKTOP_BRIDGE_EVENTS, type RunningTimer } from '@nodus/contracts';

/**
 * Мост плашки таймера (#1049): портал → оболочка пушит состояние (null —
 * таймера нет), оболочка → портал шлёт действия. Проверяем контракт границы:
 * замороженное время на паузе, дедуп повторных пушей, отсутствие команды у
 * старой оболочки (молчаливый no-op), проброс действий в мутации.
 */

const pauseMutate = vi.hoisted(() => vi.fn());
const resumeMutate = vi.hoisted(() => vi.fn());
const stopMutate = vi.hoisted(() => vi.fn());
const openCard = vi.hoisted(() => vi.fn());
const runningTimerHook = vi.hoisted(() => vi.fn());
const prefs = vi.hoisted(() => ({
  expanded: undefined as boolean | undefined,
  showSeconds: undefined as boolean | undefined,
}));
const setTimerWidget = vi.hoisted(() => vi.fn());
const actionHandler = vi.hoisted(() => ({
  current: null as null | ((payload: unknown) => void),
}));

vi.mock('../api/time-api.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/time-api.js')>();
  return {
    ...actual,
    useRunningTimer: () => runningTimerHook(),
    usePauseTimer: () => ({ mutate: pauseMutate }),
    useResumeTimer: () => ({ mutate: resumeMutate }),
    useStopTimer: () => ({ mutate: stopMutate }),
  };
});

vi.mock('../../../shared/lib/card-bridge.js', () => ({ openCardViaBridge: openCard }));

vi.mock('../../../shared/preferences/ui-prefs-store.js', () => ({
  useUiPrefsStore: (select: (state: unknown) => unknown) =>
    select({
      personal: { timerWidget: { expanded: prefs.expanded, showSeconds: prefs.showSeconds } },
      setTimerWidget,
    }),
}));

vi.mock('../../../shared/desktop/desktop-bridge.js', () => ({
  onDesktopEvent: (
    type: string,
    _schema: unknown,
    handler: (payload: unknown) => void,
  ): (() => void) => {
    if (type === DESKTOP_BRIDGE_EVENTS.timerWidgetAction) actionHandler.current = handler;
    return () => {
      actionHandler.current = null;
    };
  },
}));

import { resetSessionState } from '../../../shared/session-reset.js';
import { useTimerWidgetBridge } from './timer-widget-bridge.js';

function timerOf(state: 'running' | 'paused', overrides: Partial<RunningTimer> = {}): RunningTimer {
  return {
    entryId: '3f1c0a9e-6f4d-4f5e-9c1a-0f9d2b7a1c11',
    task: { id: '2b9d1c55-1a2e-4f3b-8d4c-5e6f7a8b9c0d', number: 77, title: 'Смета по корпусу' },
    startedAt: '2026-11-30T10:00:00.000Z',
    state,
    accumulatedSeconds: state === 'paused' ? 300 : 0,
    pausedAt: state === 'paused' ? '2026-11-30T10:05:00.000Z' : null,
    elapsedSeconds: state === 'paused' ? 300 : 0,
    ...overrides,
  };
}

/** Подмена оболочки: мост с командой пуша (или без неё — старая версия). */
function installShell(options: { withTimerWidget: boolean } = { withTimerWidget: true }) {
  const setTimerWidgetState = vi.fn().mockResolvedValue(undefined);
  const bridge: Record<string, unknown> = { shellVersion: '1.0.24' };
  if (options.withTimerWidget) bridge.setTimerWidgetState = setTimerWidgetState;
  (window as unknown as { nodusDesktop: unknown }).nodusDesktop = bridge;
  return { setTimerWidgetState };
}

beforeEach(() => {
  pauseMutate.mockReset();
  resumeMutate.mockReset();
  stopMutate.mockReset();
  openCard.mockReset();
  setTimerWidget.mockReset();
  actionHandler.current = null;
  prefs.expanded = undefined;
  prefs.showSeconds = undefined;
  delete document.documentElement.dataset.theme;
});

afterEach(() => {
  cleanup();
  delete (window as unknown as { nodusDesktop?: unknown }).nodusDesktop;
});

describe('useTimerWidgetBridge: пуш состояния в оболочку (#1049)', () => {
  it('таймера нет — в оболочку уходит null (плашка скрыта)', async () => {
    runningTimerHook.mockReturnValue({ data: null, dataUpdatedAt: 0 });
    const shell = installShell();
    renderHook(() => useTimerWidgetBridge());
    await waitFor(() => expect(shell.setTimerWidgetState).toHaveBeenCalledWith(null));
  });

  it('тикающий таймер: state running, время от серверной базы, настройки из префов', async () => {
    runningTimerHook.mockReturnValue({ data: timerOf('running'), dataUpdatedAt: Date.now() });
    prefs.expanded = true;
    prefs.showSeconds = false;
    const shell = installShell();
    renderHook(() => useTimerWidgetBridge());
    await waitFor(() => expect(shell.setTimerWidgetState).toHaveBeenCalled());
    expect(shell.setTimerWidgetState.mock.calls[0]?.[0]).toMatchObject({
      entryId: '3f1c0a9e-6f4d-4f5e-9c1a-0f9d2b7a1c11',
      task: { number: 77, title: 'Смета по корпусу' },
      state: 'running',
      theme: 'light',
      settings: { expanded: true, showSeconds: false },
    });
  });

  it('пауза: состояние paused и замороженное серверное время (дрейф не тикает)', async () => {
    runningTimerHook.mockReturnValue({
      data: timerOf('paused'),
      dataUpdatedAt: Date.now() - 60_000,
    });
    const shell = installShell();
    renderHook(() => useTimerWidgetBridge());
    await waitFor(() => expect(shell.setTimerWidgetState).toHaveBeenCalled());
    expect(shell.setTimerWidgetState.mock.calls[0]?.[0]).toMatchObject({
      state: 'paused',
      elapsedSeconds: 300,
    });
  });

  it('дедуп в useRef: смена dataUpdatedAt без смены состояния не дёргает IPC повторно', async () => {
    const timer = timerOf('running');
    runningTimerHook.mockReturnValue({ data: timer, dataUpdatedAt: 1 });
    const shell = installShell();
    const { rerender } = renderHook(() => useTimerWidgetBridge());
    await waitFor(() => expect(shell.setTimerWidgetState).toHaveBeenCalledTimes(1));
    runningTimerHook.mockReturnValue({ data: timer, dataUpdatedAt: 5_000 });
    rerender();
    rerender();
    expect(shell.setTimerWidgetState).toHaveBeenCalledTimes(1);
  });

  it('resetSessionState скрывает плашку (null) и сбрасывает дедуп для следующей сессии', async () => {
    const timer = timerOf('running');
    runningTimerHook.mockReturnValue({ data: timer, dataUpdatedAt: 1 });
    const shell = installShell();
    const { rerender } = renderHook(() => useTimerWidgetBridge());
    await waitFor(() => expect(shell.setTimerWidgetState).toHaveBeenCalledTimes(1));

    resetSessionState('user-prev');
    expect(shell.setTimerWidgetState).toHaveBeenLastCalledWith(null);

    // Новая сессия с тем же таймером (другой dataUpdatedAt) обязана снова запушить состояние.
    runningTimerHook.mockReturnValue({ data: timer, dataUpdatedAt: 2 });
    rerender();
    await waitFor(() => expect(shell.setTimerWidgetState).toHaveBeenCalledTimes(3));
    expect(shell.setTimerWidgetState.mock.calls.at(-1)?.[0]).toMatchObject({
      entryId: timer.entryId,
      state: 'running',
    });
  });

  it('при размонтировании скрывает плашку (null) и отписывается от resetSessionState', async () => {
    runningTimerHook.mockReturnValue({ data: timerOf('running'), dataUpdatedAt: 1 });
    const shell = installShell();
    const { unmount } = renderHook(() => useTimerWidgetBridge());
    await waitFor(() => expect(shell.setTimerWidgetState).toHaveBeenCalledTimes(1));

    unmount();
    expect(shell.setTimerWidgetState).toHaveBeenCalledTimes(2);
    expect(shell.setTimerWidgetState).toHaveBeenLastCalledWith(null);

    shell.setTimerWidgetState.mockClear();
    resetSessionState('user-prev');
    expect(shell.setTimerWidgetState).not.toHaveBeenCalled();
  });

  it('смена темы — новый пуш (оболочка перерисовывает плашку в теме портала)', async () => {
    runningTimerHook.mockReturnValue({ data: timerOf('running'), dataUpdatedAt: 1 });
    const shell = installShell();
    renderHook(() => useTimerWidgetBridge());
    await waitFor(() => expect(shell.setTimerWidgetState).toHaveBeenCalledTimes(1));
    document.documentElement.dataset.theme = 'dark';
    await waitFor(() =>
      expect(shell.setTimerWidgetState.mock.calls.at(-1)?.[0]).toMatchObject({ theme: 'dark' }),
    );
  });

  it('старая оболочка без команды плашки — молчит, не падает', async () => {
    runningTimerHook.mockReturnValue({ data: timerOf('running'), dataUpdatedAt: 1 });
    const shell = installShell({ withTimerWidget: false });
    expect(() => renderHook(() => useTimerWidgetBridge())).not.toThrow();
    expect(shell.setTimerWidgetState).not.toHaveBeenCalled();
  });

  it('в браузере (нет оболочки) — мост ничего не делает', () => {
    runningTimerHook.mockReturnValue({ data: timerOf('running'), dataUpdatedAt: 1 });
    expect(() => renderHook(() => useTimerWidgetBridge())).not.toThrow();
    expect(actionHandler.current).toBeNull();
  });
});

describe('useTimerWidgetBridge: действия из плашки (#1049)', () => {
  beforeEach(() => {
    runningTimerHook.mockReturnValue({ data: timerOf('running'), dataUpdatedAt: 1 });
    installShell();
  });

  it('pause/resume/stop — те же мутации таймера, что у чипа топбара', () => {
    renderHook(() => useTimerWidgetBridge());
    actionHandler.current?.({ action: 'pause' });
    actionHandler.current?.({ action: 'resume' });
    actionHandler.current?.({ action: 'stop' });
    expect(pauseMutate).toHaveBeenCalledOnce();
    expect(resumeMutate).toHaveBeenCalledOnce();
    expect(stopMutate).toHaveBeenCalledOnce();
  });

  it('open-task открывает карточку текущей задачи', () => {
    renderHook(() => useTimerWidgetBridge());
    actionHandler.current?.({ action: 'open-task' });
    expect(openCard).toHaveBeenCalledWith({
      kind: 'task',
      id: '2b9d1c55-1a2e-4f3b-8d4c-5e6f7a8b9c0d',
    });
  });

  it('update-settings пишет личную настройку размера и секунд', () => {
    renderHook(() => useTimerWidgetBridge());
    actionHandler.current?.({ action: 'update-settings', expanded: false, showSeconds: true });
    expect(setTimerWidget).toHaveBeenCalledWith({ expanded: false, showSeconds: true });
  });
});
