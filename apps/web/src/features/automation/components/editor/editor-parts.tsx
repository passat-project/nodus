import { useEffect, useRef } from 'react';
import { LayoutGrid, Lock, Redo2, Undo2 } from 'lucide-react';
import { ControlButton } from '@xyflow/react';
import { useBlocker } from '@tanstack/react-router';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@nodus/ui/components/dialog';

import { cn } from '@nodus/ui/lib/utils';

import { notifyNavigationGuardDecision } from '../../../../shared/lib/tab-bridge.js';

/** Составные части редактора маршрута (#378): плавающие баннеры черновика
 *  (поверх холста сверху или поверх формы создания снизу — без сдвига раскладки)
 *  и блокер ухода с несохранёнными правками. */

export type BannerPlacement = 'top' | 'bottom';

function Banner({
  tone,
  text,
  placement = 'top',
  onReset,
}: {
  tone: 'warning' | 'muted';
  text: string;
  placement?: BannerPlacement;
  onReset: () => void;
}) {
  return (
    <div
      className={cn(
        'absolute left-1/2 z-20 flex max-w-[calc(100%-2rem)] -translate-x-1/2 items-center gap-2 rounded-full border px-3 py-1.5 text-xs shadow-sm backdrop-blur-sm',
        placement === 'bottom' ? 'bottom-3' : 'top-3',
        tone === 'warning'
          ? 'border-warning/45 bg-warning-soft/95 text-warning'
          : 'border-border bg-card/95 text-muted-foreground',
      )}
    >
      <span className="min-w-0 truncate">{text}</span>
      <button
        type="button"
        onClick={onReset}
        className="shrink-0 font-medium underline underline-offset-2"
      >
        {ui.automation.draftReset}
      </button>
    </div>
  );
}

/** «Продолжить черновик от 14:02 / Сбросить». */
export function DraftBanner({
  savedAt,
  placement = 'top',
  onReset,
}: {
  savedAt: string;
  placement?: BannerPlacement;
  onReset: () => void;
}) {
  const time = new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit' }).format(
    new Date(savedAt),
  );
  return (
    <Banner
      tone="warning"
      placement={placement}
      text={`${ui.automation.draftContinue} ${time}`}
      onReset={onReset}
    />
  );
}

/** Маршрут письма — системный каталог (#55, Р4): правка закрыта, холст и
 *  панели только для чтения. Баннер висит поверх холста/формы, не сдвигая их. */
export function CatalogLockBanner({
  text,
  placement = 'top',
}: {
  text: string;
  placement?: BannerPlacement;
}) {
  return (
    <div
      className={cn(
        'absolute left-1/2 z-20 flex max-w-[calc(100%-2rem)] -translate-x-1/2 items-center gap-2 rounded-full border border-border bg-card/95 px-3 py-1.5 text-xs text-muted-foreground shadow-sm backdrop-blur-sm',
        placement === 'bottom' ? 'bottom-3' : 'top-3',
      )}
    >
      <Lock className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden />
      <span className="min-w-0 truncate">{text}</span>
    </div>
  );
}

/** «Черновик устарел — маршрут опубликовали позже / Сбросить». */
export function StaleDraftBanner({
  placement = 'top',
  onReset,
}: {
  placement?: BannerPlacement;
  onReset: () => void;
}) {
  return (
    <Banner tone="muted" placement={placement} text={ui.automation.draftStale} onReset={onReset} />
  );
}

/** Предупреждение о новой версии маршрута на сервере поверх несохранённого черновика. */
export function RemoteVersionConflictBanner({
  placement = 'top',
  onAcceptRemote,
}: {
  placement?: BannerPlacement;
  onAcceptRemote: () => void;
}) {
  return (
    <div
      role="alert"
      className={cn(
        'absolute left-1/2 z-20 flex max-w-[calc(100%-2rem)] -translate-x-1/2 items-center gap-2 rounded-full border border-warning/45 bg-warning-soft/95 px-3 py-1 text-xs text-warning shadow-sm backdrop-blur-sm',
        placement === 'bottom' ? 'bottom-3' : 'top-3',
      )}
    >
      <span className="min-w-0 truncate">{ui.automation.conflictTitle}</span>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={onAcceptRemote}
        className="h-6 shrink-0 px-2 text-xs font-medium text-warning hover:bg-warning/15 hover:text-warning"
      >
        {ui.automation.conflictLoad}
      </Button>
    </div>
  );
}

/** Кнопки управления холстом маршрута (отмена, повтор, авторасстановка). */
export function RouteCanvasControls({
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  onTidy,
}: {
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onTidy: () => void;
}) {
  return (
    <>
      <ControlButton
        onClick={onUndo}
        disabled={!canUndo}
        title={ui.automation.undo}
        aria-label={ui.automation.undo}
      >
        <Undo2 strokeWidth={1.75} />
      </ControlButton>
      <ControlButton
        onClick={onRedo}
        disabled={!canRedo}
        title={ui.automation.redo}
        aria-label={ui.automation.redo}
      >
        <Redo2 strokeWidth={1.75} />
      </ControlButton>
      <ControlButton
        onClick={onTidy}
        title={ui.automation.tidyUp}
        aria-label={ui.automation.tidyUp}
      >
        <LayoutGrid strokeWidth={1.75} />
      </ControlButton>
    </>
  );
}

/** Единый стек баннеров поверх холста/формы редактора маршрута (замок каталога, конфликт версий, черновик, правки схемы, устаревший черновик). */
export function RouteEditorBanners({
  locked,
  showDraft,
  draftSavedAt,
  showSchemeUnsaved,
  staleDraftAt,
  remoteVersionConflict = false,
  dirty,
  placement,
  onResetDraft,
  onResetStale,
  onAcceptRemote,
}: {
  locked: boolean;
  showDraft: boolean;
  draftSavedAt: string | null;
  showSchemeUnsaved?: boolean;
  staleDraftAt: string | null;
  remoteVersionConflict?: boolean;
  dirty: boolean;
  placement: BannerPlacement;
  onResetDraft: () => void;
  onResetStale: () => void;
  onAcceptRemote?: () => void;
}) {
  return (
    <>
      {locked ? (
        <CatalogLockBanner text={ui.automation.letterCatalogLocked} placement={placement} />
      ) : null}
      {remoteVersionConflict && onAcceptRemote ? (
        <RemoteVersionConflictBanner placement={placement} onAcceptRemote={onAcceptRemote} />
      ) : showDraft && draftSavedAt ? (
        <DraftBanner savedAt={draftSavedAt} placement={placement} onReset={onResetDraft} />
      ) : showSchemeUnsaved ? (
        <Banner
          tone="warning"
          placement={placement}
          text={ui.projectScheme.scheme.unsavedHint}
          onReset={onResetDraft}
        />
      ) : null}
      {!remoteVersionConflict && staleDraftAt && !dirty ? (
        <StaleDraftBanner placement={placement} onReset={onResetStale} />
      ) : null}
    </>
  );
}

/** Адрес один и тот же, меняется только стек карточек: сущность открылась или
 *  закрылась ПОВЕРХ. Для редактора это не уход — стор и черновик на месте
 *  (правило одного редактора, #857), и вопрос «Уйти без публикации?» здесь
 *  ложная тревога. Закрытие КАРТОЧКИ с черновиком спрашивает её страж
 *  закрытия (`closeGuard` у `SliderPanel` в `card-type-entries`). */
export function isCardsOnlyChange(
  current: { pathname: string; search: unknown },
  next: { pathname: string; search: unknown },
): boolean {
  if (current.pathname !== next.pathname) return false;
  if (!isRecord(current.search) || !isRecord(next.search)) return false;
  const before = current.search as Record<string, unknown>;
  const after = next.search as Record<string, unknown>;
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (key === 'cards') continue;
    if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) return false;
  }
  return JSON.stringify(before.cards) !== JSON.stringify(after.cards);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** Вопрос «Уйти без публикации?»: «Отмена» остаётся, «Отменить изменения» —
 *  уходит (черновик остаётся в localStorage). Один вид вопроса у блока ухода
 *  с раздела (`NavigationGuard`) и у закрытия карточки стека с черновиком. */
export function UnsavedDialog({
  open,
  onCancel,
  onDiscard,
  confirmLabel = ui.automation.discard,
}: {
  open: boolean;
  onCancel: () => void;
  onDiscard: () => void;
  /** Подпись подтверждающей кнопки: «Уйти» при уходе с раздела, «Закрыть» —
   *  когда закрывают карточку с черновиком (уходить никуда не приходится). */
  confirmLabel?: string;
}) {
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onCancel()}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>{ui.automation.unsavedTitle}</DialogTitle>
        </DialogHeader>
        <p className="text-sm text-muted-foreground">{ui.automation.unsavedBody}</p>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onCancel}>
            {ui.common.cancel}
          </Button>
          <Button onClick={onDiscard}>{confirmLabel}</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Блокер навигации при несохранённых правках маршрута (#378, раздел 7 спеки):
 *  уход с раздела — с подтверждением (черновик в localStorage смягчает потерю,
 *  но осознанный вопрос честнее тихого «продолжится потом»). Карточки стека
 *  поверх редактора — не уход: см. `isCardsOnlyChange`. */
export function NavigationGuard({ dirty }: { dirty: boolean }) {
  const blocker = useBlocker({
    shouldBlockFn: ({ current, next }) => dirty && !isCardsOnlyChange(current, next),
    withResolver: true,
  });
  const unresolvedRef = useRef(false);
  useEffect(() => {
    if (blocker.status === 'blocked') {
      unresolvedRef.current = true;
      notifyNavigationGuardDecision('blocked');
    } else {
      unresolvedRef.current = false;
    }
  }, [blocker.status]);
  // Размонтирование в состоянии blocked без решения (например, уход карточки
  // или смена маршрута) не должно оставлять снимок намерения вкладок висеть
  // до следующего случайного NavigationGuard (#1544).
  useEffect(
    () => () => {
      if (!unresolvedRef.current) return;
      unresolvedRef.current = false;
      notifyNavigationGuardDecision('cancel');
    },
    [],
  );
  return (
    <UnsavedDialog
      open={blocker.status === 'blocked'}
      onCancel={() => {
        unresolvedRef.current = false;
        blocker.reset?.();
        notifyNavigationGuardDecision('cancel');
      }}
      onDiscard={() => {
        unresolvedRef.current = false;
        // Сначала применяем отложенный переход во вкладках, затем отпускаем
        // роутер: onResolved может прийти синхронно/раньше и не должен
        // зафиксировать новый адрес в старой вкладке (#1544).
        notifyNavigationGuardDecision('proceed');
        blocker.proceed?.();
      }}
    />
  );
}
