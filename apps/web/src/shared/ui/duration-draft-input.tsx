import { useMemo, useState, type KeyboardEvent } from 'react';
import { ui } from '@nodus/contracts';
import { Input } from '@nodus/ui/components/input';
import { Popover, PopoverAnchor, PopoverContent } from '@nodus/ui/components/popover';
import { cn } from '@nodus/ui/lib/utils';

import {
  analyzeDuration,
  formatDurationRu,
  presetsForMaxMinutes,
} from '../lib/duration-analysis.js';
import { MAX_TIME_ENTRY_MINUTES, type BareNumberMode } from '../lib/minutes.js';
import { DurationPopoverContent } from './duration-popover.js';

/** Свойства текстового поля длительности для форм с отдельной кнопкой отправки. */
export interface DurationDraftInputProps {
  /** Текущий текст черновика. */
  value: string;
  /** Обновление текста черновика. */
  onChange: (next: string) => void;
  /** Максимум допустимых минут (`null` — без потолка). */
  maxMinutes?: number | null;
  /** Режим трактовки голого целого числа. */
  bareNumberMode?: BareNumberMode;
  /** Форматирование выбранных минут в текст поля. */
  formatValue?: (minutes: number) => string;
  /** Автофокус при монтировании. */
  autoFocus?: boolean;
  /** Отключение поля. */
  disabled?: boolean;
  /** Доступное имя поля ввода. */
  ariaLabel: string;
  /** Текст-плейсхолдер поля. */
  placeholder?: string;
  /** Дополнительные классы поля ввода. */
  className?: string;
  /** Признак внешней ошибки формы (подсвечивает рамку и `aria-invalid`). */
  invalid?: boolean;
}

/**
 * Текстовое поле длительности с умной подсказкой для форм, где отправка идёт
 * отдельной кнопкой (`TimeEntryFields` в поповере «Учёт времени» и окне перехода, #1265).
 */
export function DurationDraftInput({
  value,
  onChange,
  maxMinutes = MAX_TIME_ENTRY_MINUTES,
  bareNumberMode = 'smart',
  formatValue = formatDurationRu,
  autoFocus,
  disabled,
  ariaLabel,
  placeholder = ui.tasks.timeMinutesPlaceholder,
  className,
  invalid,
}: DurationDraftInputProps) {
  const [focused, setFocused] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  // Явно ли пользователь переместил выделение стрелками (тогда Enter выбирает вариант, а не сабмитит форму).
  const [arrowUsed, setArrowUsed] = useState(false);

  const analysis = useMemo(
    () => analyzeDuration(value, { maxMinutes, bareNumberMode }),
    [value, maxMinutes, bareNumberMode],
  );
  const presets = useMemo(() => presetsForMaxMinutes(maxMinutes), [maxMinutes]);

  const navigableItems =
    analysis.kind === 'empty'
      ? presets
      : analysis.kind === 'valid' && analysis.suggestions.length > 1
        ? analysis.suggestions
        : [];
  const effectiveIndex =
    navigableItems.length === 0
      ? -1
      : activeIndex >= 0 && activeIndex < navigableItems.length
        ? activeIndex
        : analysis.kind === 'valid'
          ? 0
          : -1;

  /** Подставляет выбранное значение в черновик и закрывает подсказку. */
  function pickMinutes(minutes: number) {
    onChange(formatValue(minutes));
    setFocused(false);
    setActiveIndex(-1);
    setArrowUsed(false);
  }

  /** Навигация стрелками и выбор варианта по Enter без поломки сабмита формы. */
  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (disabled) return;
    if (event.key === 'ArrowDown' && navigableItems.length > 0) {
      event.preventDefault();
      setFocused(true);
      setArrowUsed(true);
      setActiveIndex((prev) => {
        const current = prev < 0 && analysis.kind === 'valid' ? 0 : prev;
        return (current + 1) % navigableItems.length;
      });
      return;
    }
    if (event.key === 'ArrowUp' && navigableItems.length > 0) {
      event.preventDefault();
      setFocused(true);
      setArrowUsed(true);
      setActiveIndex((prev) => {
        const current = prev < 0 && analysis.kind === 'valid' ? 0 : prev;
        return current <= 0 ? navigableItems.length - 1 : current - 1;
      });
      return;
    }
    if (event.key === 'Enter' && arrowUsed && effectiveIndex >= 0) {
      const picked = navigableItems[effectiveIndex];
      if (picked) {
        event.preventDefault();
        pickMinutes(picked.minutes);
      }
      return;
    }
    if (event.key === 'Escape' && focused) {
      event.preventDefault();
      event.stopPropagation();
      setFocused(false);
      setActiveIndex(-1);
      setArrowUsed(false);
    }
  }

  return (
    <Popover open={focused && !disabled} modal={false}>
      <PopoverAnchor asChild>
        <Input
          autoFocus={autoFocus}
          value={value}
          disabled={disabled}
          onFocus={() => !disabled && setFocused(true)}
          onBlur={() => {
            setFocused(false);
            setActiveIndex(-1);
            setArrowUsed(false);
          }}
          onChange={(event) => {
            onChange(event.target.value);
            setActiveIndex(-1);
            setArrowUsed(false);
            if (!disabled) setFocused(true);
          }}
          onKeyDown={handleKeyDown}
          placeholder={placeholder}
          aria-label={ariaLabel}
          aria-invalid={invalid ? true : undefined}
          className={cn(
            'h-8 font-mono text-sm tabular-nums',
            invalid && 'border-destructive',
            className,
          )}
        />
      </PopoverAnchor>
      <PopoverContent
        align="start"
        sideOffset={6}
        onOpenAutoFocus={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => event.preventDefault()}
        className="w-72 p-2.5"
      >
        <DurationPopoverContent
          analysis={analysis}
          presets={presets}
          activeIndex={effectiveIndex}
          showError={Boolean(invalid)}
          onPick={pickMinutes}
          onHoverIndex={setActiveIndex}
        />
      </PopoverContent>
    </Popover>
  );
}
