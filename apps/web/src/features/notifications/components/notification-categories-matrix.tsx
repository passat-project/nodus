import { Lock, Zap } from 'lucide-react';
import {
  CONFIGURABLE_NOTIFICATION_CATEGORIES,
  DEFAULT_NOTIFICATION_CATEGORIES,
  ui,
  type ConfigurableNotificationCategory,
  type NotificationCategoriesSettings,
} from '@nodus/contracts';
import { Switch } from '@nodus/ui/components/switch';
import { cn } from '@nodus/ui/lib/utils';

/**
 * Матрица 8 фиксированных категорий уведомлений («Колокольчик» × «Пуши» × «Панель задач», #2021, #1845, #2081):
 * - верхняя строка «Срочные (молния)» всегда включена во всех каналах и защищена замочками;
 * - остальные 7 категорий (включая реакции) настраиваются независимо по каждому каналу.
 */
export function NotificationCategoriesMatrix({
  categories,
  onToggle,
}: {
  categories: NotificationCategoriesSettings;
  onToggle: (
    category: ConfigurableNotificationCategory,
    channel: 'bell' | 'push' | 'taskbar',
    checked: boolean,
  ) => void;
}) {
  const rowGridClass =
    'grid grid-cols-[minmax(0,1fr)_5.75rem_4.5rem_6.75rem] items-center gap-2 sm:grid-cols-[minmax(0,1fr)_6.25rem_5rem_7.25rem]';

  return (
    <section className="flex flex-col gap-2.5 rounded-xl border border-border/70 bg-card p-4">
      <div>
        <div className="text-sm font-semibold text-foreground">
          {ui.notifications.categoriesTitle}
        </div>
        <p className="mt-0.5 text-xs text-muted-foreground">{ui.notifications.categoriesHint}</p>
      </div>

      <div className="flex flex-col divide-y divide-border/60">
        {/* Заголовки колонок */}
        <div className={cn(rowGridClass, 'pb-1.5 text-xs font-medium text-muted-foreground')}>
          <span />
          <span className="text-center whitespace-nowrap">{ui.notifications.categoryColBell}</span>
          <span className="text-center whitespace-nowrap">{ui.notifications.categoryColPush}</span>
          <span className="text-center whitespace-nowrap">
            {ui.notifications.categoryColTaskbar}
          </span>
        </div>

        {/* Строка 1: Срочные — всегда включены */}
        <div className={cn(rowGridClass, 'py-2')}>
          <span className="flex items-center gap-2 text-sm font-medium text-foreground">
            <Zap
              className="size-4 shrink-0 text-primary"
              fill="currentColor"
              strokeWidth={0}
              aria-hidden
            />
            <span>{ui.notifications.categoryLabels.urgent}</span>
          </span>
          <span
            className="flex justify-center text-muted-foreground"
            title={ui.notifications.categoryAlwaysOn}
          >
            <Lock
              className="size-4"
              strokeWidth={1.75}
              aria-label={ui.notifications.categoryAlwaysOn}
            />
          </span>
          <span
            className="flex justify-center text-muted-foreground"
            title={ui.notifications.categoryAlwaysOn}
          >
            <Lock
              className="size-4"
              strokeWidth={1.75}
              aria-label={ui.notifications.categoryAlwaysOn}
            />
          </span>
          <span
            className="flex justify-center text-muted-foreground"
            title={ui.notifications.categoryAlwaysOn}
          >
            <Lock
              className="size-4"
              strokeWidth={1.75}
              aria-label={ui.notifications.categoryAlwaysOn}
            />
          </span>
        </div>

        {/* Строки 2–8: Настраиваемые категории */}
        {CONFIGURABLE_NOTIFICATION_CATEGORIES.map((key) => {
          const rule = categories[key] ?? DEFAULT_NOTIFICATION_CATEGORIES[key];
          const label = ui.notifications.categoryLabels[key];
          return (
            <div key={key} className={cn(rowGridClass, 'py-2')}>
              <span className="text-sm text-foreground">{label}</span>
              <div className="flex justify-center">
                <Switch
                  checked={rule.bell}
                  onCheckedChange={(checked) => onToggle(key, 'bell', checked)}
                  aria-label={`${label}: ${ui.notifications.categoryColBell}`}
                />
              </div>
              <div className="flex justify-center">
                <Switch
                  checked={rule.push}
                  onCheckedChange={(checked) => onToggle(key, 'push', checked)}
                  aria-label={`${label}: ${ui.notifications.categoryColPush}`}
                />
              </div>
              <div className="flex justify-center">
                <Switch
                  checked={rule.taskbar}
                  onCheckedChange={(checked) => onToggle(key, 'taskbar', checked)}
                  aria-label={`${label}: ${ui.notifications.categoryColTaskbar}`}
                />
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
