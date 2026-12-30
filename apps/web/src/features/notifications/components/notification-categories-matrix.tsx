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
 * Матрица 8 фиксированных категорий уведомлений («Колокольчик» × «Пуши», #2021, #1845):
 * - верхняя строка «Срочные (молния)» всегда включена и защищена замочками;
 * - остальные 7 категорий (включая реакции) настраиваются независимо по каждому каналу.
 */
export function NotificationCategoriesMatrix({
  categories,
  onToggle,
}: {
  categories: NotificationCategoriesSettings;
  onToggle: (
    category: ConfigurableNotificationCategory,
    channel: 'bell' | 'push',
    checked: boolean,
  ) => void;
}) {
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
        <div className="grid grid-cols-[minmax(0,1fr)_6rem_5rem] items-center gap-2 pb-1.5 text-xs font-medium text-muted-foreground">
          <span />
          <span className="text-center">{ui.notifications.categoryColBell}</span>
          <span className="text-center">{ui.notifications.categoryColPush}</span>
        </div>

        {/* Строка 1: Срочные — всегда включены */}
        <div className="grid grid-cols-[minmax(0,1fr)_6rem_5rem] items-center gap-2 py-2">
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
        </div>

        {/* Строки 2–8: Настраиваемые категории */}
        {CONFIGURABLE_NOTIFICATION_CATEGORIES.map((key) => {
          const rule = categories[key] ?? DEFAULT_NOTIFICATION_CATEGORIES[key];
          const label = ui.notifications.categoryLabels[key];
          return (
            <div
              key={key}
              className={cn('grid grid-cols-[minmax(0,1fr)_6rem_5rem] items-center gap-2 py-2')}
            >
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
            </div>
          );
        })}
      </div>
    </section>
  );
}
