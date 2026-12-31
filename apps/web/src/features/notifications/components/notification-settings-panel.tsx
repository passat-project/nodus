import { ArrowLeft, BellOff, PauseCircle } from 'lucide-react';
import {
  DEFAULT_NOTIFICATION_CATEGORIES,
  isNotificationPaused,
  ui,
  type ConfigurableNotificationCategory,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Input } from '@nodus/ui/components/input';
import { Label } from '@nodus/ui/components/label';
import { Switch } from '@nodus/ui/components/switch';

import { formatDateTimeCompact } from '../../../shared/lib/format.js';
import { WebPushToggle } from '../../../shared/ui/web-push-toggle.js';
import {
  useNotificationSettings,
  useUpdateNotificationSettings,
} from '../api/notifications-api.js';
import { NotificationCategoriesMatrix } from './notification-categories-matrix.js';

const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Вычисляет UTC ISO-метку «завтра в 09:00» по локальному времени пользователя. */
export function tomorrowMorningIso(now: Date = new Date()): string {
  const next = new Date(now);
  next.setDate(next.getDate() + 1);
  next.setHours(9, 0, 0, 0);
  return next.toISOString();
}

/** Форматирует метку окончания паузы в компактный вид (`HH:mm` сегодня,
 *  `ДД.ММ, ЧЧ:ММ` в текущем году или `ДД.ММ.ГГГГ, ЧЧ:ММ` на стыке лет, #2078). */
export function formatPauseUntil(iso: string, now: Date = new Date()): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  return sameDay
    ? date.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })
    : formatDateTimeCompact(iso, now);
}

/**
 * Встроенная панель настроек уведомлений внутри окна Центра (#2021):
 * - режим концентрации («Пауза»: 30 мин / 1 ч / 2 ч / До завтра);
 * - ночное расписание «Не беспокоить» (22:00–08:00) и Web Push устройства;
 * - матрица 7 фиксированных категорий («Колокольчик» × «Пуши»), где «Срочные»
 *   всегда включены и не отключаются. Автосохранение каждого переключателя.
 */
export function NotificationSettingsPanel({ onBack }: { onBack: () => void }) {
  const { data } = useNotificationSettings();
  const update = useUpdateNotificationSettings();

  const dndEnabled = data?.dndEnabled ?? true;
  const dndStart = data?.dndStart ?? '22:00';
  const dndEnd = data?.dndEnd ?? '08:00';
  const pauseUntil = data?.pauseUntil ?? null;
  const paused = isNotificationPaused(pauseUntil);
  const categories = data?.categories ?? DEFAULT_NOTIFICATION_CATEGORIES;

  function setPauseMinutes(minutes: number): void {
    const until = new Date(Date.now() + minutes * 60_000).toISOString();
    update.mutate({ pauseUntil: until });
  }

  function setPauseTomorrow(): void {
    update.mutate({ pauseUntil: tomorrowMorningIso() });
  }

  function clearPause(): void {
    update.mutate({ pauseUntil: null });
  }

  function updateDndTime(field: 'dndStart' | 'dndEnd', value: string): void {
    if (!TIME_PATTERN.test(value)) return;
    update.mutate({ [field]: value });
  }

  function toggleCategory(
    category: ConfigurableNotificationCategory,
    channel: 'bell' | 'push' | 'taskbar',
    checked: boolean,
  ): void {
    update.mutate({ categories: { [category]: { [channel]: checked } } });
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex h-14 shrink-0 items-center gap-2 border-b border-border px-4 md:px-5">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={onBack}
          className="gap-1.5 text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="size-4" strokeWidth={1.75} />
          <span>{ui.notifications.backToList}</span>
        </Button>
        <span className="text-base font-semibold text-foreground">
          {ui.notifications.settingsTitle}
        </span>
      </header>

      <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-4 py-4 md:px-6 md:py-5">
        <div className="mx-auto flex max-w-4xl flex-col gap-4">
          {/* Верхний ряд: Режим концентрации и Ночное расписание DND рядом на широком окне */}
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {/* Секция 1: Режим концентрации («Пауза») */}
            <section className="flex flex-col gap-3 rounded-xl border border-border/70 bg-card p-4">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
                    <PauseCircle className="size-4 shrink-0 text-primary" strokeWidth={1.75} />
                    <span>{ui.notifications.pauseTitle}</span>
                  </div>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {ui.notifications.pauseHint}
                  </p>
                </div>
                {paused && pauseUntil ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={clearPause}
                    className="shrink-0 text-xs text-warning hover:text-warning"
                  >
                    {ui.notifications.pauseResume}
                  </Button>
                ) : null}
              </div>

              {paused && pauseUntil ? (
                <div className="flex items-center gap-2 rounded-lg bg-warning-soft px-3 py-1.5 text-xs font-medium text-warning">
                  <BellOff className="size-4 shrink-0" strokeWidth={1.75} />
                  <span>
                    {ui.notifications.pauseActiveUntil} {formatPauseUntil(pauseUntil)}
                  </span>
                </div>
              ) : null}

              <div className="mt-auto flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setPauseMinutes(30)}
                  className="h-8 border border-border/70 bg-muted/40 px-3 text-xs hover:bg-accent"
                >
                  {ui.notifications.pause30m}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setPauseMinutes(60)}
                  className="h-8 border border-border/70 bg-muted/40 px-3 text-xs hover:bg-accent"
                >
                  {ui.notifications.pause1h}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setPauseMinutes(120)}
                  className="h-8 border border-border/70 bg-muted/40 px-3 text-xs hover:bg-accent"
                >
                  {ui.notifications.pause2h}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={setPauseTomorrow}
                  className="h-8 border border-border/70 bg-muted/40 px-3 text-xs hover:bg-accent"
                >
                  {ui.notifications.pauseUntilTomorrow}
                </Button>
              </div>
            </section>

            {/* Секция 2: Ночное расписание «Не беспокоить» и Web Push */}
            <section className="flex flex-col gap-3 rounded-xl border border-border/70 bg-card p-4">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-sm font-semibold text-foreground">
                    {ui.notifications.dndTitle}
                  </div>
                  <p className="mt-0.5 text-xs text-muted-foreground">{ui.notifications.dndHint}</p>
                </div>
                <Switch
                  checked={dndEnabled}
                  onCheckedChange={(checked) => update.mutate({ dndEnabled: checked })}
                  aria-label={ui.notifications.dndTitle}
                />
              </div>

              <div className="grid max-w-xs grid-cols-2 gap-3">
                <div className="flex flex-col gap-1">
                  <Label htmlFor="settings-dnd-start" className="text-xs text-muted-foreground">
                    {ui.notifications.dndFrom}
                  </Label>
                  <Input
                    id="settings-dnd-start"
                    type="time"
                    value={dndStart}
                    onChange={(e) => updateDndTime('dndStart', e.target.value)}
                    className="h-8 font-mono text-xs tabular-nums"
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <Label htmlFor="settings-dnd-end" className="text-xs text-muted-foreground">
                    {ui.notifications.dndTo}
                  </Label>
                  <Input
                    id="settings-dnd-end"
                    type="time"
                    value={dndEnd}
                    onChange={(e) => updateDndTime('dndEnd', e.target.value)}
                    className="h-8 font-mono text-xs tabular-nums"
                  />
                </div>
              </div>

              <WebPushToggle variant="compact" />
            </section>
          </div>

          {/* Секция 3: Матрица 7 категорий (Колокольчик × Пуши) */}
          <NotificationCategoriesMatrix categories={categories} onToggle={toggleCategory} />
        </div>
      </div>
    </div>
  );
}
