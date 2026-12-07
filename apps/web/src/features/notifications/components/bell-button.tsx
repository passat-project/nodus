import { Bell } from 'lucide-react';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { cn } from '@nodus/ui/lib/utils';

import { useNotificationSummary } from '../api/notifications-api.js';
import { useNotificationDetailStore } from '../model/detail-store.js';
import { formatCount } from '../model/group-notifications.js';

/**
 * Кнопка-колокольчик глобальных утилит (#1199): единая точка входа в Центр
 * уведомлений и в топбаре, и в шапке любой открытой карточки сущности.
 * Индикация «число + точка» (ADR-0016/0017):
 * - красное число — непрочитанные важные/высокие/средние (`attention`);
 * - тихая точка — когда важных нет, но есть непрочитанный низкий приоритет.
 * `iconClassName` — размер глифа: на телефоне шапка передаёт `size-5`, чтобы колокольчик
 * совпадал с лупой поиска (#1283); по умолчанию — десктопные 16px.
 */
export function NotificationsBellButton({
  className,
  iconClassName = 'size-4',
}: { className?: string; iconClassName?: string } = {}) {
  const summary = useNotificationSummary();
  const centerOpen = useNotificationDetailStore((s) => s.centerOpen);
  const toggleCenter = useNotificationDetailStore((s) => s.toggleCenter);
  const attentionCount = summary.data?.attention ?? 0;
  const lowCount = summary.data?.low ?? 0;

  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      onClick={toggleCenter}
      aria-label={ui.notifications.bellLabel}
      title={ui.notifications.bellLabel}
      aria-pressed={centerOpen}
      className={cn(
        'relative text-muted-foreground hover:bg-accent hover:text-foreground',
        className,
      )}
    >
      <Bell className={iconClassName} strokeWidth={1.75} />
      {attentionCount > 0 ? (
        <span className="absolute -top-0.5 -right-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded-4xl bg-danger px-1 pt-px font-mono text-[10px] leading-none font-semibold text-danger-foreground tabular-nums">
          {formatCount(attentionCount)}
        </span>
      ) : null}
      {attentionCount === 0 && lowCount > 0 ? (
        <span className="absolute top-1.5 right-1.5 size-1.5 rounded-full bg-muted-foreground" />
      ) : null}
    </Button>
  );
}
