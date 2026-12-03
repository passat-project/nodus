import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Check, Lock, X } from 'lucide-react';
import { ui, type TaskPrimaryAction } from '@nodus/contracts';
import { Tooltip, TooltipContent, TooltipTrigger } from '@nodus/ui/components/tooltip';
import { cn } from '@nodus/ui/lib/utils';

import { primaryActionIcon } from '../../workflow/transition-icon.js';

/** Время жизни шага подтверждения встроенной кнопки, мс. */
const CONFIRM_TIMEOUT_MS = 4000;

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
        className="mt-0.5 flex h-[1.8rem] w-full items-center gap-1"
      >
        <button
          type="button"
          data-card-primary-action=""
          disabled={pending}
          title={primary.name}
          onClick={() => {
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
  const blockedHint = primary.blocked
    ? (primary.blockedReason ?? ui.tasks.transitionBlocked)
    : null;

  const rawMainButton = (
    <button
      type="button"
      data-card-primary-action=""
      disabled={pending}
      title={blockedHint ? undefined : primary.name}
      onPointerDown={isSplit ? undefined : (e) => e.stopPropagation()}
      onClick={(e) => {
        if (!isSplit) e.stopPropagation();
        if (needsTwoStep) {
          setConfirming(true);
          return;
        }
        onRun();
      }}
      className={cn(
        'flex items-center justify-center gap-1.5 text-xs font-medium transition-colors',
        // В split-режиме компенсируем ширину правой стрелочки `1.8rem` левым отступом
        // (`1.8rem + 0.5rem = 2.3rem`), чтобы название главной кнопки стояло строго по
        // центру всей карточки — на одной оси с одиночными кнопками и пунктами меню.
        isSplit
          ? 'h-full min-w-0 flex-1 rounded-l-md pl-[2.3rem] pr-2'
          : 'mt-0.5 h-[1.8rem] w-full rounded-md px-2',
        primary.blocked
          ? cn(
              'border border-border/80 bg-muted/40 text-muted-foreground hover:bg-muted/70',
              isSplit && 'border-r-0',
            )
          : 'bg-primary/12 text-primary hover:bg-primary hover:text-primary-foreground',
        pending && 'opacity-60',
      )}
    >
      <Icon className="size-[0.8rem] shrink-0" strokeWidth={2} />
      <span className="truncate leading-none pt-px">{primary.name}</span>
      {primary.blocked ? (
        <Lock data-card-primary-lock="" className="size-[0.75rem] shrink-0" strokeWidth={2} />
      ) : null}
    </button>
  );

  // Для заблокированной кнопки вместо нативного браузерного `title` показываем
  // единый дизайн-системный тултип с причиной блокировки (как в меню split-кнопки).
  const mainButton = blockedHint ? (
    <Tooltip>
      <TooltipTrigger asChild>{rawMainButton}</TooltipTrigger>
      <TooltipContent side="top" sideOffset={6}>
        {blockedHint}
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
