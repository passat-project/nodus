import { ArrowLeft, History, Timer, X } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { TaskDetail } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';

import { hasOpenPopperLayer } from '../../../../shared/lib/overlay-layers.js';
import { useTimeEntryHistory } from '../../api/time-api.js';
import { TaskTimeContent } from './task-time-content.js';
import { useTaskTimePanel } from './task-time-panel-context.js';
import { TimeHistoryPanel } from './time-history-view.js';

const OPEN_MS = 320;
const CLOSE_MS = 200;

/** Экран истории, монтирующий `useTimeEntryHistory` только при открытой вкладке. */
function TaskTimeHistoryView({ taskId, entryId }: { taskId: string; entryId?: string }) {
  const historyQuery = useTimeEntryHistory(taskId, entryId, true);
  return <TimeHistoryPanel items={historyQuery.data} isLoading={historyQuery.isLoading} />;
}

/** Режим экрана внутри парящей карточки «Учёт времени». */
type TimePanelView = { kind: 'entries' } | { kind: 'history'; entryId?: string };

/**
 * Парящая карточка «Учёт времени» внутри тела левой панели карточки задачи (#1374):
 * - Позиционируется с равными компактными отступами (`inset-2`, 10 px) от всех 4 бордеров
 *   области между шапкой названия сверху, нижним баром кнопок/таймера снизу и чатом справа;
 * - Открывается FLIP-анимацией («выстреливает» увеличением из поля «Затрачено времени»)
 *   и при закрытии схлопывается обратно в точку триггера (хореография `SliderPanel`);
 * - Прозрачный click-catcher по периметру без тёмного задника;
 * - Стабильная шапка `h-12` (drill-down «Учёт времени» ↔ «История изменений», `Δh = 0`).
 */
export function TaskTimeFloatingCard({ task }: { task: TaskDetail }) {
  const panel = useTaskTimePanel();
  const [view, setView] = useState<TimePanelView>({ kind: 'entries' });
  const cardRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const closingRef = useRef(false);

  const open = Boolean(panel?.open);
  const sourceRect = panel?.sourceRect ?? null;
  const closePanel = panel?.close;

  // Сбрасываем экран на «Записи» при каждом новом открытии (без мутации refs в рендере).
  const [prevOpen, setPrevOpen] = useState(open);
  if (prevOpen !== open) {
    setPrevOpen(open);
    if (open) {
      setView({ kind: 'entries' });
    }
  }

  /** Вычисляет смещение и масштаб от `sourceRect` поля «Затрачено» к целевой карточке. */
  const computeFlipTransform = useCallback((): string | null => {
    const el = cardRef.current;
    if (!el || !sourceRect) return null;
    const dst = el.getBoundingClientRect();
    if (dst.width <= 0 || dst.height <= 0) return null;
    const dx = sourceRect.x + sourceRect.width / 2 - (dst.left + dst.width / 2);
    const dy = sourceRect.y + sourceRect.height / 2 - (dst.top + dst.height / 2);
    const sx = Math.max(0.14, Math.min(1, sourceRect.width / dst.width));
    const sy = Math.max(0.06, Math.min(1, sourceRect.height / dst.height));
    return `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`;
  }, [sourceRect]);

  // FLIP-раскрытие из координат поля «Затрачено времени» (композитор: только transform/opacity).
  useLayoutEffect(() => {
    if (!open) return;
    closingRef.current = false;
    const el = cardRef.current;
    if (!el || typeof el.animate !== 'function') return;
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reduced) return;
    const fromTransform = computeFlipTransform();
    const keyframes = fromTransform
      ? [
          { transform: fromTransform, opacity: 0.45 },
          { transform: 'translate(0px, 0px) scale(1, 1)', opacity: 1 },
        ]
      : [
          { transform: 'scale(0.96)', opacity: 0 },
          { transform: 'scale(1)', opacity: 1 },
        ];
    const anim = el.animate(keyframes, {
      duration: OPEN_MS,
      easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
    });
    const body = bodyRef.current;
    const bodyAnim =
      body && typeof body.animate === 'function'
        ? body.animate([{ opacity: 0 }, { opacity: 0, offset: 0.3 }, { opacity: 1 }], {
            duration: OPEN_MS,
            easing: 'ease-out',
          })
        : null;
    return () => {
      anim.cancel();
      bodyAnim?.cancel();
    };
  }, [open, computeFlipTransform]);

  /** Плавное схлопывание обратно в поле «Затрачено времени». */
  const requestClose = useCallback(() => {
    if (!closePanel || closingRef.current) return;
    const el = cardRef.current;
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (!el || typeof el.animate !== 'function' || reduced) {
      closePanel();
      return;
    }
    closingRef.current = true;
    const toTransform = computeFlipTransform() ?? 'scale(0.96)';
    const body = bodyRef.current;
    if (body && typeof body.animate === 'function') {
      body.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 90, fill: 'forwards' });
    }
    const anim = el.animate(
      [
        { transform: 'translate(0px, 0px) scale(1, 1)', opacity: 1 },
        { transform: toTransform, opacity: 0 },
      ],
      {
        duration: CLOSE_MS,
        delay: 40,
        easing: 'cubic-bezier(0.5, 0, 0.9, 0.4)',
        fill: 'forwards',
      },
    );
    anim.onfinish = () => {
      closingRef.current = false;
      closePanel();
    };
    anim.oncancel = () => {
      closingRef.current = false;
    };
  }, [closePanel, computeFlipTransform]);

  // Esc в capture-фазе: сначала уступает открытому календарю (Radix Popper),
  // затем из «Истории» возвращает к «Записям», затем закрывает карточку (не закрывая SliderPanel!).
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (event.defaultPrevented || hasOpenPopperLayer()) return;
      event.preventDefault();
      event.stopPropagation();
      if (view.kind === 'history') {
        setView({ kind: 'entries' });
        return;
      }
      requestClose();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, view, requestClose]);

  if (!open) return null;

  return (
    <>
      {/* Прозрачный click-catcher по равным зазорам вокруг карточки (без тёмного задника). */}
      <div
        aria-hidden
        data-testid="time-floating-backdrop"
        onClick={requestClose}
        className="absolute inset-0 z-10"
      />
      <div
        ref={cardRef}
        role="dialog"
        aria-label={ui.tasks.timeTitle}
        data-testid="time-floating-card"
        className="@container slider-shadow absolute inset-2 z-20 flex flex-col overflow-hidden rounded-2xl border border-border bg-card dark:shadow-none"
      >
        <div ref={bodyRef} className="flex min-h-0 flex-1 flex-col overflow-x-hidden">
          {/* Единая стабильная шапка drill-down h-12 (Δh = 0, Δx = 0). */}
          <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-border px-3 @min-[480px]:px-5">
            {view.kind === 'entries' ? (
              <>
                <div className="flex min-w-0 items-center gap-2">
                  <Timer className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} />
                  <h2 className="truncate text-sm font-semibold text-foreground">
                    {ui.tasks.timeTitle}
                  </h2>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => setView({ kind: 'history' })}
                    title={ui.tasks.timeHistoryButton}
                    className="gap-1.5 text-muted-foreground hover:text-foreground"
                  >
                    <History className="size-4 shrink-0" strokeWidth={1.75} />
                    <span className="hidden @min-[420px]:inline">{ui.tasks.timeHistoryButton}</span>
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    onClick={requestClose}
                    aria-label={ui.common.close}
                    title={ui.common.close}
                  >
                    <X className="size-4" strokeWidth={1.75} />
                  </Button>
                </div>
              </>
            ) : (
              <>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setView({ kind: 'entries' })}
                  className="-ml-2 min-w-0 gap-1.5 font-semibold text-foreground"
                >
                  <ArrowLeft className="size-4 shrink-0" strokeWidth={1.75} />
                  <span className="truncate">{ui.tasks.timeHistoryButton}</span>
                </Button>
                <div className="flex shrink-0 items-center gap-1">
                  {view.entryId ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => setView({ kind: 'history' })}
                      className="text-muted-foreground hover:text-foreground"
                    >
                      {ui.tasks.timeHistoryAll}
                    </Button>
                  ) : null}
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    onClick={requestClose}
                    aria-label={ui.common.close}
                    title={ui.common.close}
                  >
                    <X className="size-4" strokeWidth={1.75} />
                  </Button>
                </div>
              </>
            )}
          </div>

          {view.kind === 'entries' ? (
            <TaskTimeContent
              task={task}
              onOpenEntryHistory={(entryId) => setView({ kind: 'history', entryId })}
            />
          ) : (
            <TaskTimeHistoryView taskId={task.id} entryId={view.entryId} />
          )}
        </div>
      </div>
    </>
  );
}
