import { AlertCircle, Check, Clock } from 'lucide-react';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import type { DurationAnalysis, DurationSuggestion } from '../lib/duration-analysis.js';

/** Свойства содержимого выпадающей подсказки поля длительности. */
export interface DurationPopoverProps {
  /** Текущий результат разбора и анализа строки поля. */
  analysis: DurationAnalysis;
  /** Набор быстрых пресетов для пустого поля. */
  presets: readonly DurationSuggestion[];
  /** Индекс подсвеченного пункта при клавиатурной навигации (↑/↓). */
  activeIndex: number;
  /** Показывать ли ошибку формата красным (после Enter/blur или внешней ошибки). */
  showError: boolean;
  /** Выбор значения в минутах из пресета или списка вариантов. */
  onPick: (minutes: number) => void;
  /** Обновление индекса активного пункта при наведении мыши. */
  onHoverIndex: (index: number) => void;
}

/**
 * Содержимое выпадающей подсказки под полем ввода длительности (#1265):
 * - пустое поле → быстрые пресеты + короткая шпаргалка форматов;
 * - неоднозначный ввод (голое число / «1.30») → список вариантов с выбором кликом или ↑/↓ + Enter;
 * - однозначный валидный ввод → живой предпросмотр «Распознано: 2 ч 45 м»;
 * - ошибка → точная причина и шпаргалка форматов.
 */
export function DurationPopoverContent({
  analysis,
  presets,
  activeIndex,
  showError,
  onPick,
  onHoverIndex,
}: DurationPopoverProps) {
  if (analysis.kind === 'empty') {
    return (
      <div className="flex flex-col gap-2">
        <div className="flex items-center gap-1.5 text-label-xs font-medium text-muted-foreground">
          <Clock className="size-3 shrink-0" strokeWidth={1.75} />
          <span>{ui.duration.presetsTitle}</span>
        </div>
        <div
          className="grid grid-cols-3 gap-1"
          role="listbox"
          aria-label={ui.duration.presetsTitle}
        >
          {presets.map((preset, index) => {
            const active = index === activeIndex;
            return (
              <button
                key={preset.key}
                type="button"
                role="option"
                aria-selected={active}
                onMouseDown={(event) => event.preventDefault()}
                onMouseEnter={() => onHoverIndex(index)}
                onClick={() => onPick(preset.minutes)}
                className={cn(
                  'flex h-8 items-center justify-center gap-1 rounded-md border border-border/60 px-2 font-mono text-label-sm whitespace-nowrap tabular-nums transition-colors',
                  active
                    ? 'border-primary/40 bg-accent text-foreground'
                    : 'bg-transparent text-foreground hover:bg-accent/70',
                )}
              >
                <span>{preset.label}</span>
                {preset.note ? (
                  <span className="text-label-xs text-muted-foreground">({preset.note})</span>
                ) : null}
              </button>
            );
          })}
        </div>
        <p className="border-t border-border/60 pt-1.5 text-label-xs leading-snug text-muted-foreground">
          {ui.duration.formatsHint}
        </p>
      </div>
    );
  }

  if (analysis.kind === 'invalid') {
    // Специфические ошибки (переполнение минут, секунды, предел, ноль) объясняем сразу,
    // а общую ошибку формата — спокойно подсказываем, пока пользователь ещё печатает.
    const highlightError = showError || analysis.reason !== 'format';
    return (
      <div className="flex flex-col gap-1.5">
        {highlightError ? (
          <div className="flex items-start gap-1.5 text-xs leading-snug text-destructive">
            <AlertCircle className="mt-0.5 size-3.5 shrink-0" strokeWidth={1.75} />
            <span>{analysis.message}</span>
          </div>
        ) : null}
        <p className="text-label-xs leading-snug text-muted-foreground">
          {ui.duration.formatsHint}
        </p>
      </div>
    );
  }

  // Неоднозначный ввод: показываем список кликабельных вариантов (голое число или «1.30»).
  if (analysis.suggestions.length > 1) {
    return (
      <div className="flex flex-col gap-1.5">
        <span className="text-label-xs font-medium text-muted-foreground">
          {ui.duration.variantsTitle}
        </span>
        <div
          className="flex flex-col gap-0.5"
          role="listbox"
          aria-label={ui.duration.variantsTitle}
        >
          {analysis.suggestions.map((item, index) => {
            const active = index === activeIndex;
            return (
              <button
                key={item.key}
                type="button"
                role="option"
                aria-selected={active}
                onMouseDown={(event) => event.preventDefault()}
                onMouseEnter={() => onHoverIndex(index)}
                onClick={() => onPick(item.minutes)}
                className={cn(
                  'flex h-8 w-full items-center justify-between gap-2 rounded-md px-2 text-left transition-colors',
                  active ? 'bg-accent text-foreground' : 'text-foreground hover:bg-accent/60',
                )}
              >
                <span className="font-mono text-sm font-medium whitespace-nowrap tabular-nums">
                  {item.label}
                </span>
                {item.note ? (
                  <span className="text-label-xs whitespace-nowrap text-muted-foreground">
                    {item.note}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
      </div>
    );
  }

  // Однозначно распознанное значение: компактный живой предпросмотр.
  return (
    <div className="flex items-center justify-between gap-2 py-0.5">
      <div className="flex items-center gap-1.5">
        <Check className="size-3.5 shrink-0 text-success" strokeWidth={2} />
        <span className="text-label-xs whitespace-nowrap text-muted-foreground">
          {ui.duration.recognizedLabel}:
        </span>
        <span className="font-mono text-sm font-medium whitespace-nowrap text-foreground tabular-nums">
          {analysis.canonical}
        </span>
      </div>
      {analysis.note ? (
        <span className="text-label-xs whitespace-nowrap text-muted-foreground">
          {analysis.note}
        </span>
      ) : null}
    </div>
  );
}
