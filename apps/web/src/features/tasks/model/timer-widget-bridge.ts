import { useEffect, useRef } from 'react';
import {
  DESKTOP_BRIDGE_EVENTS,
  TIMER_WIDGET_DEFAULT_SETTINGS,
  timerWidgetActionEventSchema,
  timerWidgetStateSchema,
  type TimerWidgetState,
} from '@nodus/contracts';

import {
  timerElapsedSeconds,
  usePauseTimer,
  useResumeTimer,
  useRunningTimer,
  useStopTimer,
} from '../api/time-api.js';
import { openCardViaBridge } from '../../../shared/lib/card-bridge.js';
import { useUiPrefsStore } from '../../../shared/preferences/ui-prefs-store.js';
import { getDesktopBridge, isDesktopShell } from '../../../shared/desktop/desktop-bridge-global.js';
import { onDesktopEvent } from '../../../shared/desktop/desktop-bridge.js';
import { registerSessionReset } from '../../../shared/session-reset.js';

/**
 * Синхронизация плашки таймера оболочки (#1049): следит за идущим таймером
 * (query cache), личными настройками `timerWidget` в ui prefs и темой —
 * пушит состояние в оболочку `setTimerWidgetState` (null — таймера нет,
 * плашка скрыта). Обратное направление — событие `timer-widget-action`:
 * pause/resume/stop — мутации таймера (права проверяет сервер), open-task —
 * карточка задачи стеком, update-settings — личная настройка ui prefs.
 *
 * В браузере — полный no-op; старая оболочка без команды моста — молчит
 * (optional chaining по канону других команд моста). Плашка дотикивет
 * локально от якоря elapsedSeconds+updatedAt, поэтому пушим ТОЛЬКО смены:
 * состояние/задача/настройки/тема — не секундный тик.
 */

function currentTheme(): 'light' | 'dark' {
  return typeof document !== 'undefined' && document.documentElement.dataset.theme === 'dark'
    ? 'dark'
    : 'light';
}

/**
 * Хост синхронизации плашки (монтируется в app-shell рядом с useDesktopBridge).
 * Держит и пуш состояния, и подписку действий — оба направления одного
 * канала, поэтому один хост, а не два разрозненных эффекта.
 */
export function useTimerWidgetBridge(): void {
  const { data: timer, dataUpdatedAt } = useRunningTimer();
  const prefExpanded = useUiPrefsStore((s) => s.personal.timerWidget?.expanded);
  const prefShowSeconds = useUiPrefsStore((s) => s.personal.timerWidget?.showSeconds);
  const setTimerWidget = useUiPrefsStore((s) => s.setTimerWidget);
  const pauseTimer = usePauseTimer();
  const resumeTimer = useResumeTimer();
  const stopTimer = useStopTimer();
  /** Ключ последнего отправленного состояния (дедуп между ререндерами и рефетчами без модульного состояния). */
  const lastPushRef = useRef('');

  // Пуш состояния в оболочку: смена таймера/настроек/темы. Тема живёт в
  // dataset корня (app-shell применяет её туда) — MutationObserver даёт
  // сигнал без импорта app-слоя из shared (направление слоёв, аудит #45).
  useEffect(() => {
    if (!isDesktopShell()) return;
    const push = () => {
      const bridge = getDesktopBridge();
      if (!bridge || typeof bridge.setTimerWidgetState !== 'function') return;
      let payload: TimerWidgetState | null = null;
      if (timer) {
        const candidate = {
          entryId: timer.entryId,
          task: { id: timer.task.id, number: timer.task.number, title: timer.task.title },
          state: timer.state === 'paused' ? ('paused' as const) : ('running' as const),
          // База сервера + дрейф на часах клиента: сдвиг часов не разводит
          // табло плашки и табло портала (#1049).
          elapsedSeconds: timerElapsedSeconds(timer, dataUpdatedAt, Date.now()),
          updatedAt: new Date().toISOString(),
          theme: currentTheme(),
          settings: {
            expanded: prefExpanded ?? TIMER_WIDGET_DEFAULT_SETTINGS.expanded,
            showSeconds: prefShowSeconds ?? TIMER_WIDGET_DEFAULT_SETTINGS.showSeconds,
          },
        };
        // Контракт на границе: битое состояние не уезжает в оболочку.
        const parsed = timerWidgetStateSchema.safeParse(candidate);
        if (!parsed.success) return;
        payload = parsed.data;
      }
      // Дедуп по смыслу состояния: якорь elapsedSeconds+updatedAt всегда
      // свежий и в сравнение не входит — повторные рендеры каркаса и фоновые
      // рефетчи без смены задачи/состояния/настроек/темы IPC не дёргают.
      const key = JSON.stringify(
        payload && {
          entryId: payload.entryId,
          task: payload.task,
          state: payload.state,
          theme: payload.theme,
          settings: payload.settings,
        },
      );
      if (key === lastPushRef.current) return;
      lastPushRef.current = key;
      void bridge.setTimerWidgetState(payload).catch(() => {
        // Старая оболочка/гонка закрытия — плашка best-effort, не роняем веб.
      });
    };
    push();
    const observer = new MutationObserver(push);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });
    return () => observer.disconnect();
  }, [timer, dataUpdatedAt, prefExpanded, prefShowSeconds]);

  // При сбросе сессии (выход/смена аккаунта) и при размонтировании гарантированно
  // скрываем плашку и сбрасываем дедуп, чтобы новая сессия отправила свежее состояние.
  useEffect(() => {
    if (!isDesktopShell()) return;
    const clearWidget = () => {
      lastPushRef.current = '';
      void getDesktopBridge()
        ?.setTimerWidgetState?.(null)
        ?.catch(() => undefined);
    };
    const unregisterSessionReset = registerSessionReset(clearWidget);
    return () => {
      unregisterSessionReset();
      clearWidget();
    };
  }, []);

  // Действия из плашки (оболочка → веб): pause/resume/stop — те же мутации,
  // что у in-app таймера; open-task — карточка задачи; update-settings —
  // личная настройка ui prefs (серверная гидратация догонит обычным путём).
  useEffect(() => {
    if (!isDesktopShell()) return;
    return onDesktopEvent(
      DESKTOP_BRIDGE_EVENTS.timerWidgetAction,
      timerWidgetActionEventSchema,
      (action) => {
        switch (action.action) {
          case 'pause':
            pauseTimer.mutate();
            break;
          case 'resume':
            resumeTimer.mutate();
            break;
          case 'stop':
            stopTimer.mutate();
            break;
          case 'open-task':
            if (timer) openCardViaBridge({ kind: 'task', id: timer.task.id });
            break;
          case 'update-settings':
            setTimerWidget({ expanded: action.expanded, showSeconds: action.showSeconds });
            break;
        }
      },
    );
    // Мутации стабильны по ссылке у react-query; timer нужен свежим для
    // open-task — читаем из замыкания эффекта, переподписка редкая.
  }, [pauseTimer, resumeTimer, stopTimer, timer, setTimerWidget]);
}
