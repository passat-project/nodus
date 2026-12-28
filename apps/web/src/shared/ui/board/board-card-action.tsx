import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Check, Lock, X } from 'lucide-react';
import { ui, type TaskPrimaryAction } from '@nodus/contracts';
import { Tooltip, TooltipContent, TooltipTrigger } from '@nodus/ui/components/tooltip';
import { cn } from '@nodus/ui/lib/utils';

import { primaryActionIcon } from '../../workflow/transition-icon.js';
import { PressRing } from '../press-ring.js';

/** Время жизни шага подтверждения встроенной кнопки, мс. */
const CONFIRM_TIMEOUT_MS = 4000;
/** Защитная пауза после переключения в «Подтвердить?», отсекающая случайный двойной клик, мс (#1969). */
const CONFIRM_GRACE_MS = 300;

/**
 * Встроенная главная кнопка-действие на карточке канбана (#438):
 * - защищает от случайных нажатий: мгновенный переход/действие без окна
 *   подтверждается в два шага прямо на кнопке («Название» → «Подтвердить?» +
 *   крестик отмены; автосброс через 4 сек, по клику мимо или по Escape);
 * - если переход открывает окно (`needsForm`), заблокирован (`blocked`) или
 *   это сбор отметок (`press`), срабатывает сразу с 1 клика (само окно и есть
 *   подтверждение);
 * - если у задачи есть другие доступные переходы/действия (`primary.hasMore`)
 *   и передан слот `moreAction`, кнопка становится сдвоенной (`[ Действие | ▾ ]`);
 * - высота строки всегда фиксирована (`h-[1.8rem]`), чтобы карточка не прыгала
 *   и иконки ложились в чётную пиксельную сетку при `--ui-scale: 1.25`.
 */
export function BoardCardAction({
  taskId,
  primary,
  pending = false,
  onRun,
  moreAction,
}: {
  taskId: string;
  primary: TaskPrimaryAction;
  pending?: boolean;
  onRun: () => void;
  /** Правая половинка split-кнопки (`▾` с меню остальных действий задачи). */
  moreAction?: ReactNode;
}) {
  const needsTwoStep = !primary.needsForm && !primary.blocked && primary.kind !== 'press';
  const [confirming, setConfirming] = useState(false);
  const groupRef = useRef<HTMLDivElement>(null);
  const confirmArmedAtRef = useRef(0);

  // Сброс подтверждения при смене задачи/кнопки или старте выполнения.
  useEffect(() => {
    setConfirming(false);
  }, [taskId, primary.id, pending]);

  // Автосброс через 4 секунды, при клике мимо или по Escape.
  useEffect(() => {
    if (!confirming) return;
    const timer = window.setTimeout(() => setConfirming(false), CONFIRM_TIMEOUT_MS);
    const onPointerDown = (event: PointerEvent) => {
      if (groupRef.current && !groupRef.current.contains(event.target as Node)) {
        setConfirming(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setConfirming(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [confirming]);

  if (confirming && needsTwoStep) {
    return (
      <div
        ref={groupRef}
        data-card-primary-confirm=""
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
        className="mt-0.5 flex h-[1.8rem] w-full items-center gap-1"
      >
        <button
          type="button"
          data-card-primary-action=""
          disabled={pending}
          title={primary.name}
          onClick={(e) => {
            // Защита от случайного двойного клика (#1969): второй клик двойного клика
            // (`e.detail >= 2`) и слишком быстрый клик сразу после переключения в `confirming`
            // не выполняют переход — пользователь должен увидеть «Подтвердить?» и нажать осознанно.
            if (e.detail >= 2) return;
            if (Date.now() - confirmArmedAtRef.current < CONFIRM_GRACE_MS) return;
            setConfirming(false);
            onRun();
          }}
          className={cn(
            'flex h-[1.8rem] min-w-0 flex-1 items-center justify-center gap-1.5 rounded-md bg-primary px-2 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/90',
            pending && 'opacity-60',
          )}
        >
          <Check className="size-[0.8rem] shrink-0" strokeWidth={2.25} />
          <span className="truncate leading-none pt-px">{ui.tasks.confirmAction}</span>
        </button>
        {/* Чётные целые px при --ui-scale: 1.25 (1rem = 20px): 1.8rem = 36px,
            минус 2px border = 34px, иконка 0.8rem = 16px → ровно 9px с каждой
            стороны и целые координаты штрихов viewBox 24→16 (4..12px). */}
        <button
          type="button"
          data-card-primary-cancel=""
          aria-label={ui.tasks.cancelAction}
          title={ui.tasks.cancelAction}
          onClick={() => setConfirming(false)}
          className="flex size-[1.8rem] shrink-0 items-center justify-center rounded-md border border-border bg-muted/50 p-0 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <X className="block size-[0.8rem] shrink-0" strokeWidth={2} />
        </button>
      </div>
    );
  }

  const isSplit = Boolean(moreAction && primary.hasMore);
  const Icon = primaryActionIcon(primary);
  const press = primary.kind === 'press' ? primary.press : undefined;
  const isMyPressed = Boolean(press && !press.canSubmit && press.myState === 'pressed');
  const isWaitingPress = Boolean(press && !press.canSubmit && !isMyPressed);
  const isQueuePress = Boolean(
    isWaitingPress && (press?.myState === 'waiting' || press?.myState === 'returned'),
  );
  const label = press
    ? press.canSubmit
      ? primary.name
      : isMyPressed
        ? ui.tasks.press.kanbanPressed
        : ui.tasks.press.kanbanWaiting
    : primary.name;
  const tooltipHint = primary.blocked
    ? (primary.blockedReason ?? ui.tasks.transitionBlocked)
    : press
      ? press.canSubmit
        ? ui.tasks.press.kanbanSubmitHint(primary.name, press.pressed, press.total)
        : isMyPressed
          ? ui.tasks.press.kanbanPressedHint(primary.name, press.pressed, press.total)
          : isQueuePress
            ? ui.tasks.press.kanbanQueueHint(primary.name, press.pressed, press.total)
            : ui.tasks.press.kanbanWatchingHint(primary.name, press.pressed, press.total)
      : null;

  const buttonTone =
    primary.blocked || isWaitingPress
      ? cn(
          'border border-border/80 bg-muted/40 text-muted-foreground hover:bg-muted/70 hover:text-foreground',
          isSplit && 'border-r-0',
        )
      : isMyPressed
        ? cn(
            'border border-success/35 bg-success-soft/50 text-success hover:bg-success-soft',
            isSplit && 'border-r-0',
          )
        : 'bg-primary/12 text-primary hover:bg-primary hover:text-primary-foreground';

  const rawMainButton = (
    <button
      type="button"
      data-card-primary-action=""
      data-card-primary-press-state={
        press ? (press.canSubmit ? 'submit' : isMyPressed ? 'pressed' : 'waiting') : undefined
      }
      disabled={pending}
      title={tooltipHint ? undefined : primary.name}
      onPointerDown={isSplit ? undefined : (e) => e.stopPropagation()}
      onDoubleClick={isSplit ? undefined : (e) => e.stopPropagation()}
      onClick={(e) => {
        if (!isSplit) e.stopPropagation();
        if (needsTwoStep) {
          confirmArmedAtRef.current = Date.now();
          setConfirming(true);
          return;
        }
        onRun();
      }}
      className={cn(
        'flex items-center justify-center gap-1.5 px-2 text-xs font-medium transition-colors',
        isSplit ? 'h-full min-w-0 flex-1 rounded-l-md' : 'mt-0.5 h-[1.8rem] w-full rounded-md',
        buttonTone,
        pending && 'opacity-60',
      )}
    >
      {press ? (
        <PressRing pressed={press.pressed} total={press.total} className="size-[0.8rem] shrink-0" />
      ) : primary.blocked ? (
        <Lock data-card-primary-lock="" className="size-[0.8rem] shrink-0" strokeWidth={2} />
      ) : (
        <Icon className="size-[0.8rem] shrink-0" strokeWidth={2} />
      )}
      <span className="truncate leading-none pt-px">{label}</span>
      {press ? (
        <span
          data-card-primary-press-count=""
          className="shrink-0 font-mono text-[11px] leading-none pt-px tabular-nums opacity-85"
        >
          {press.pressed}/{press.total}
        </span>
      ) : null}
    </button>
  );

  // Для заблокированной и коллективной кнопки вместо нативного браузерного `title`
  // показываем единый дизайн-системный тултип (как в меню split-кнопки).
  const mainButton = tooltipHint ? (
    <Tooltip>
      <TooltipTrigger asChild>{rawMainButton}</TooltipTrigger>
      <TooltipContent side="top" sideOffset={6}>
        {tooltipHint}
      </TooltipContent>
    </Tooltip>
  ) : (
    rawMainButton
  );

  if (!isSplit) return mainButton;

  return (
    <div
      data-card-primary-split=""
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      className="mt-0.5 flex h-[1.8rem] w-full items-stretch"
    >
      {mainButton}
      {moreAction}
    </div>
  );
}
