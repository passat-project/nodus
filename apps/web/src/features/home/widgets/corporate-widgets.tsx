import { ArrowRight, Hash, Paperclip } from 'lucide-react';
import { useNavigate } from '@tanstack/react-router';
import { ui, type WidgetQueryPayload } from '@nodus/contracts';
import { NodeChip } from '@nodus/ui/components/node-chip';
import { cn } from '@nodus/ui/lib/utils';

import { PersonAvatar } from '../../../shared/ui/person-avatar.js';

export { BannerWidget, QuickLinksWidget } from './static-widgets.js';

const dayMonthFormatter = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short' });
const postDateFormatter = new Intl.DateTimeFormat('ru-RU', {
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
});

/** Форматирует дату `YYYY-MM-DD` без сдвига часового пояса в «5 дек.». */
function formatIsoDayMonth(iso: string): string {
  const [y = 2026, m = 1, d = 1] = iso.split('-').map(Number);
  return dayMonthFormatter.format(new Date(y, m - 1, d));
}

type NewsPayload = Extract<WidgetQueryPayload, { kind: 'news_feed' }>;
type AbsencesPayload = Extract<WidgetQueryPayload, { kind: 'absences_today' }>;
type BirthdaysPayload = Extract<WidgetQueryPayload, { kind: 'birthdays' }>;

/** Лента последних сообщений выбранного открытого канала мессенджера. */
export function NewsFeedWidget({ data, isEditing }: { data: NewsPayload; isEditing: boolean }) {
  const navigate = useNavigate();

  const openChannel = () => {
    if (isEditing || !data.channelId) return;
    void navigate({ to: '/chat/$conversationId', params: { conversationId: data.channelId } });
  };

  return (
    <div className="flex h-full flex-col gap-2 overflow-hidden">
      {data.channelTitle ? (
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
            <Hash className="size-3.5" />
            {data.channelTitle}
          </span>
          {!isEditing && data.channelId ? (
            <button
              type="button"
              onClick={openChannel}
              className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
            >
              {ui.home.dashboard.openChannel}
              <ArrowRight className="size-3" />
            </button>
          ) : null}
        </div>
      ) : null}

      <div className="flex flex-1 flex-col gap-2 overflow-y-auto pr-0.5">
        {data.items.map((item) => (
          <div
            key={item.id}
            role={!isEditing && data.channelId ? 'button' : undefined}
            tabIndex={!isEditing && data.channelId ? 0 : undefined}
            onClick={openChannel}
            onKeyDown={(e) => {
              if (!isEditing && data.channelId && (e.key === 'Enter' || e.key === ' ')) {
                e.preventDefault();
                openChannel();
              }
            }}
            className={cn(
              'rounded-lg border border-border/70 bg-muted/40 px-3 py-2 transition-colors',
              !isEditing &&
                data.channelId &&
                'cursor-pointer hover:border-input hover:bg-accent/40',
            )}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <PersonAvatar
                  name={item.author.displayName}
                  avatarUrl={item.author.avatarUrl}
                  className="size-6 shrink-0"
                  fallbackClass="text-[10px]"
                  decorative
                />
                <span className="truncate text-xs font-medium text-foreground">
                  {item.author.displayName}
                </span>
              </div>
              <span className="shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums">
                {postDateFormatter.format(new Date(item.createdAt))}
              </span>
            </div>
            <p className="mt-1.5 line-clamp-2 text-body-xs text-foreground/90">{item.text}</p>
            {item.attachmentCount > 0 ? (
              <div className="mt-1 inline-flex items-center gap-1 font-mono text-[11px] text-muted-foreground">
                <Paperclip className="size-3" />
                {item.attachmentCount}
              </div>
            ) : null}
          </div>
        ))}
      </div>
    </div>
  );
}

/** Виджет «Кого нет сегодня» и ближайшие уходы (#1097). */
export function AbsencesTodayWidget({
  data,
  isEditing,
}: {
  data: AbsencesPayload;
  isEditing: boolean;
}) {
  const navigate = useNavigate();

  return (
    <div className="flex h-full flex-col gap-2 overflow-hidden">
      <div className="flex items-center justify-between gap-2">
        <NodeChip tone={data.todayCount > 0 ? 'warning' : 'success'}>
          {ui.home.dashboard.todayLabel}: {data.todayCount}
        </NodeChip>
        {!isEditing ? (
          <button
            type="button"
            onClick={() =>
              void navigate({ to: '/employees', search: { view: 'absences' } as never })
            }
            className="text-xs font-medium text-primary hover:underline"
          >
            {ui.home.dashboard.openSection}
          </button>
        ) : null}
      </div>
      <div className="flex flex-1 flex-col gap-1.5 overflow-y-auto pr-0.5">
        {data.items.map((item) => {
          const typeLabel =
            ui.absences.types[item.type as keyof typeof ui.absences.types] ?? item.type;
          const period = item.endDate
            ? `${formatIsoDayMonth(item.startDate)} – ${formatIsoDayMonth(item.endDate)}`
            : `${ui.home.dashboard.fromDatePrefix} ${formatIsoDayMonth(item.startDate)}`;
          return (
            <div
              key={`${item.user.id}-${item.startDate}`}
              className="flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 hover:bg-accent/40"
            >
              <div className="flex min-w-0 items-center gap-2">
                <PersonAvatar
                  name={item.user.displayName}
                  avatarUrl={item.user.avatarUrl}
                  className="size-6 shrink-0"
                  fallbackClass="text-[10px]"
                  decorative
                />
                <div className="min-w-0">
                  <div className="truncate text-body-xs font-medium text-foreground">
                    {item.user.displayName}
                  </div>
                  <div className="truncate text-xs text-muted-foreground">{typeLabel}</div>
                </div>
              </div>
              <div className="flex shrink-0 flex-col items-end gap-0.5">
                <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                  {period}
                </span>
                {!item.isCurrent ? (
                  <span className="text-[11px] text-muted-foreground">
                    {ui.home.dashboard.upcomingLabel}
                  </span>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** Ближайшие дни рождения (день и месяц, без года рождения — #342). */
export function BirthdaysWidget({ data }: { data: BirthdaysPayload }) {
  return (
    <div className="flex h-full flex-col gap-1.5 overflow-y-auto pr-0.5">
      {data.items.map((entry) => (
        <div
          key={`${entry.user.id}-${entry.date}`}
          className="flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 hover:bg-accent/40"
        >
          <div className="flex min-w-0 items-center gap-2">
            <PersonAvatar
              name={entry.user.displayName}
              avatarUrl={entry.user.avatarUrl}
              className="size-6 shrink-0"
              fallbackClass="text-[10px]"
              decorative
            />
            <span className="truncate text-body-xs font-medium text-foreground">
              {entry.user.displayName}
            </span>
          </div>
          {entry.isToday ? (
            <NodeChip tone="active">{ui.home.today}</NodeChip>
          ) : (
            <span className="shrink-0 font-mono text-xs text-muted-foreground tabular-nums">
              {formatIsoDayMonth(entry.date)}
            </span>
          )}
        </div>
      ))}
    </div>
  );
}
