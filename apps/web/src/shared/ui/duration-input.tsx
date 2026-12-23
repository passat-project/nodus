import { useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { ui } from '@nodus/contracts';
import { Input } from '@nodus/ui/components/input';
import { Popover, PopoverAnchor, PopoverContent } from '@nodus/ui/components/popover';
import { cn } from '@nodus/ui/lib/utils';

import {
  analyzeDuration,
  formatDurationRu,
  presetsForMaxMinutes,
} from '../lib/duration-analysis.js';
import { MAX_PLANNED_MINUTES, type BareNumberMode } from '../lib/minutes.js';
import { DurationPopoverContent } from './duration-popover.js';

/** Свойства commit-поля длительности (хранит целые минуты или `null`). */
export interface DurationInputProps {
  /** Текущее значение в целых минутах (`null` — не задано). */
  value: number | null;
  /** Сохранение нового валидного значения или `null` при очистке. */
  onCommit: (minutes: number | null) => void;
  /** Отмена редактирования по Escape или закрытие inline-поля без изменений. */
  onCancel?: () => void;
  /** Вызывать ли `onCommit`, даже если значение не изменилось (нужно для inline-чипов). */
  commitUnchanged?: boolean;
  /** Прокидывать валидное значение в `onCommit` по мере ввода (для форм создания, чтобы кнопка «Создать» активировалась без blur). */
  commitOnChange?: boolean;
  /** Максимум допустимых минут (`null` — без потолка). */
  maxMinutes?: number | null;
  /** Как трактовать голое целое число: `smart` (задачи) или `hours` (кастомные поля). */
  bareNumberMode?: BareNumberMode;
  /** Форматирование минут в текст поля (по умолчанию «2 ч 30 м»). */
  formatValue?: (minutes: number) => string;
  /** Автофокус при монтировании. */
  autoFocus?: boolean;
  /** Запрет редактирования с сохранением чтения. */
  readOnly?: boolean;
  /** Отключение поля. */
  disabled?: boolean;
  /** Флаг `data-esc-local` — не закрывать родительский диалог по Escape. */
  dataEscLocal?: boolean;
  /** Доступное имя поля ввода. */
  ariaLabel: string;
  /** Текст-плейсхолдер поля. */
  placeholder?: string;
  /** Дополнительные классы поля ввода. */
  className?: string;
  /** Размещение сообщения об ошибке под полем. */
  errorPlacement?: 'inline' | 'floating' | 'reserved' | 'none';
}

/**
 * Единое умное поле ввода длительности с живой подсказкой, пресетами,
 * распознаванием русских/английских сокращений и выбором при неоднозначности (#1265).
 *
 * Поведение:
 * - Enter / blur валидирует, нормализует текст и вызывает `onCommit(minutes | null)`.
 * - Ошибочный ввод не стирается молча: текст остаётся, ставится `aria-invalid`.
 * - Escape возвращает сохранённое значение и вызывает `onCancel`.
 * - Стрелки ↑ / ↓ выбирают пресет (при пустом поле) или вариант уточнения.
 */
export function DurationInput({
  value,
  onCommit,
  onCancel,
  commitUnchanged = false,
  commitOnChange = false,
  maxMinutes = MAX_PLANNED_MINUTES,
  bareNumberMode = 'smart',
  formatValue = formatDurationRu,
  autoFocus,
  readOnly,
  disabled,
  dataEscLocal,
  ariaLabel,
  placeholder = ui.tasks.plannedPlaceholder,
  className,
  errorPlacement = 'inline',
}: DurationInputProps) {
  const formattedValue = value === null ? '' : formatValue(value);
  const [text, setText] = useState(formattedValue);
  const [focused, setFocused] = useState(Boolean(autoFocus));
  const [submittedInvalid, setSubmittedInvalid] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  // Флаг подавления повторного commit на onBlur сразу после Esc или клика по варианту.
  const skipBlurRef = useRef(false);
  const errorId = useId();

  // Синхронизируем черновик при внешнем изменении value без useEffect (канон React 19).
  const [prevFormatted, setPrevFormatted] = useState(formattedValue);
  if (prevFormatted !== formattedValue) {
    setPrevFormatted(formattedValue);
    if (!focused) {
      setText(formattedValue);
      setSubmittedInvalid(false);
    }
  }

  const analysis = useMemo(
    () => analyzeDuration(text, { maxMinutes, bareNumberMode }),
    [text, maxMinutes, bareNumberMode],
  );
  const presets = useMemo(() => presetsForMaxMinutes(maxMinutes), [maxMinutes]);

  // Активный список вариантов для стрелок ↑/↓: пресеты при пустом поле или варианты уточнения.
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

  const isInteractive = !readOnly && !disabled;
  const invalidMessage = submittedInvalid && analysis.kind === 'invalid' ? analysis.message : null;

  /** Применяет конкретное число минут, нормализует поле и закрывает подсказку. */
  function applyMinutes(minutes: number, fromBlur = false) {
    // Подавляем только немедленный blur сразу после Enter/клика; при дальнейшем
    // вводе флаг сбрасывается в onChange, чтобы не потерять новые правки (#1265).
    skipBlurRef.current = !fromBlur;
    const normalizedText = formatValue(minutes);
    setText(normalizedText);
    setSubmittedInvalid(false);
    setFocused(false);
    setActiveIndex(-1);
    if (commitUnchanged || minutes !== value) {
      onCommit(minutes);
    } else {
      onCancel?.();
    }
  }

  /** Коммит текущего текста по Enter или потере фокуса. */
  function commitCurrent(fromKeyboard: boolean) {
    if (!isInteractive) return;
    if (analysis.kind === 'empty') {
      if (fromKeyboard && effectiveIndex >= 0) {
        const picked = presets[effectiveIndex];
        if (picked) {
          applyMinutes(picked.minutes, false);
          return;
        }
      }
      setSubmittedInvalid(false);
      setFocused(false);
      if (commitUnchanged || value !== null) onCommit(null);
      else onCancel?.();
      return;
    }

    if (analysis.kind === 'invalid') {
      setSubmittedInvalid(true);
      return;
    }

    const chosen =
      fromKeyboard && analysis.suggestions.length > 1 && effectiveIndex >= 0
        ? (analysis.suggestions[effectiveIndex]?.minutes ?? analysis.minutes)
        : analysis.minutes;
    applyMinutes(chosen, !fromKeyboard);
  }

  /** Отмена редактирования с возвратом исходного значения. */
  function cancel() {
    skipBlurRef.current = true;
    setText(formattedValue);
    setSubmittedInvalid(false);
    setFocused(false);
    setActiveIndex(-1);
    onCancel?.();
  }

  /** Обработка клавиатуры: Enter, Escape и навигация ↑/↓ по подсказкам. */
  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'ArrowDown' && navigableItems.length > 0 && isInteractive) {
      event.preventDefault();
      setFocused(true);
      setActiveIndex((prev) => {
        const current = prev < 0 && analysis.kind === 'valid' ? 0 : prev;
        return (current + 1) % navigableItems.length;
      });
      return;
    }
    if (event.key === 'ArrowUp' && navigableItems.length > 0 && isInteractive) {
      event.preventDefault();
      setFocused(true);
      setActiveIndex((prev) => {
        const current = prev < 0 && analysis.kind === 'valid' ? 0 : prev;
        return current <= 0 ? navigableItems.length - 1 : current - 1;
      });
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      commitCurrent(true);
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      cancel();
    }
  }

  return (
    <div className={cn('relative flex min-w-0 flex-col', errorPlacement === 'inline' && 'gap-1')}>
      <Popover open={focused && isInteractive} modal={false}>
        <PopoverAnchor asChild>
          <Input
            autoFocus={autoFocus}
            readOnly={readOnly}
            disabled={disabled}
            data-esc-local={dataEscLocal ? '' : undefined}
            value={text}
            placeholder={placeholder}
            aria-label={ariaLabel}
            aria-invalid={invalidMessage ? true : undefined}
            aria-describedby={invalidMessage ? errorId : undefined}
            className={cn(
              'h-8 font-mono text-sm tabular-nums',
              invalidMessage && 'border-destructive',
              className,
            )}
            onFocus={() => {
              if (!isInteractive) return;
              skipBlurRef.current = false;
              setFocused(true);
            }}
            onChange={(event) => {
              const nextText = event.target.value;
              skipBlurRef.current = false;
              setText(nextText);
              setSubmittedInvalid(false);
              setActiveIndex(-1);
              if (isInteractive) setFocused(true);
              if (commitOnChange && isInteractive) {
                const nextAnalysis = analyzeDuration(nextText, { maxMinutes, bareNumberMode });
                if (nextAnalysis.kind === 'valid' && nextAnalysis.minutes !== value) {
                  onCommit(nextAnalysis.minutes);
                } else if (nextAnalysis.kind === 'empty' && value !== null) {
                  onCommit(null);
                }
              }
            }}
            onBlur={() => {
              if (skipBlurRef.current) {
                skipBlurRef.current = false;
                setFocused(false);
                return;
              }
              setFocused(false);
              commitCurrent(false);
            }}
            onKeyDown={handleKeyDown}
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
            showError={submittedInvalid}
            onPick={applyMinutes}
            onHoverIndex={setActiveIndex}
          />
        </PopoverContent>
      </Popover>

      {errorPlacement === 'floating' && invalidMessage ? (
        <span
          id={errorId}
          role="alert"
          className="pointer-events-none absolute top-full left-0 z-10 mt-1 text-label-xs leading-tight whitespace-nowrap text-destructive"
        >
          {invalidMessage}
        </span>
      ) : null}

      {errorPlacement === 'inline' && invalidMessage ? (
        <p id={errorId} role="alert" className="text-xs leading-tight text-destructive">
          {invalidMessage}
        </p>
      ) : null}

      {errorPlacement === 'reserved' ? (
        <p className="mt-1 min-h-6 text-label-xs leading-tight wrap-anywhere">
          {invalidMessage ? (
            <span id={errorId} role="alert" className="text-destructive">
              {invalidMessage}
            </span>
          ) : null}
        </p>
      ) : null}
    </div>
  );
}
