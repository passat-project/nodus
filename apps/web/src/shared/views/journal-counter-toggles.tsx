import { CountBadge } from '@nodus/ui/components/count-badge';
import { cn } from '@nodus/ui/lib/utils';

export interface CounterToggleItem {
  /** Число записей в быстром фильтре. Кнопка скрыта, если 0 и фильтр выключен. */
  count: number;
  /** Активен ли сейчас этот быстрый фильтр. */
  active: boolean;
  /** Короткая подпись («Требует действия» / «Просрочено»). */
  label: string;
  /** Подсказка тултипа. */
  title?: string;
  /** Тон счётчика: `danger` для просроченных/красных, `muted` для обычной очереди. */
  tone: 'danger' | 'muted';
  /** Обработчик переключения (взаимоисключающий сброс соседа делает вызывающий). */
  onToggle: () => void;
}

/**
 * Единая пара взаимоисключающих быстрых переключателей в шапках журналов
 * «Задачи», «Корреспонденция» и «Проекты» (#1416, модель Битрикс24):
 * - «Требует действия» (`action_required` / `my_actions`)
 * - «Просрочено» (`overdue`)
 *
 * Высота `h-8` в одну линию с поиском и кнопками шапки (`nodus-ui-style`);
 * стабильный `font-medium` и `border` исключают дёргание ширины (`Δx = 0px`).
 */
export function JournalCounterToggles({
  attention,
  overdue,
}: {
  attention?: CounterToggleItem;
  overdue?: CounterToggleItem;
}) {
  const showAttention = attention && (attention.count > 0 || attention.active);
  const showOverdue = overdue && (overdue.count > 0 || overdue.active);
  if (!showAttention && !showOverdue) return null;

  const renderToggle = (item: CounterToggleItem, key: string) => {
    const isDanger = item.tone === 'danger';
    const fullLabel = `${item.label}: ${item.count}`;
    return (
      <button
        key={key}
        type="button"
        onClick={item.onToggle}
        aria-pressed={item.active}
        aria-label={fullLabel}
        title={item.title ?? fullLabel}
        data-counter-toggle={key}
        className={cn(
          'flex h-8 shrink-0 items-center gap-1.5 rounded-lg border px-2.5 text-sm font-medium whitespace-nowrap transition-colors @max-[1100px]/header:px-1.5',
          item.active
            ? isDanger
              ? 'border-danger/45 bg-danger/12 text-danger'
              : 'border-primary/40 bg-primary/10 text-primary'
            : isDanger
              ? 'border-transparent text-danger/85 hover:border-danger/25 hover:bg-danger/8'
              : 'border-transparent text-muted-foreground hover:border-border hover:bg-accent/50 hover:text-foreground',
        )}
      >
        <CountBadge count={item.count} tone={isDanger ? 'danger' : 'muted'} size="xs" />
        <span className="optical-center @max-[1100px]/header:hidden">{item.label}</span>
      </button>
    );
  };

  return (
    <div className="flex shrink-0 items-center gap-1">
      {showAttention ? renderToggle(attention, 'attention') : null}
      {showOverdue ? renderToggle(overdue, 'overdue') : null}
    </div>
  );
}
