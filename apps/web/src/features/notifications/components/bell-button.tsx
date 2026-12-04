import { Bell } from 'lucide-react';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { CountBadge } from '@nodus/ui/components/count-badge';

import { useNotificationSummary } from '../api/notifications-api.js';
import { useNotificationDetailStore } from '../model/detail-store.js';

/**
 * Кнопка-колокольчик глобальных утилит (#1199): единая точка входа в Центр
 * уведомлений и в топбаре, и в шапке любой открытой карточки сущности.
 * Индикация «число + точка» (ADR-0016/0017):
 * - красное число — непрочитанные важные/высокие/средние (`attention`);
 * - тихая точка — когда важных нет, но есть непрочитанный низкий приоритет.
 */
export function NotificationsBellButton() {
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
      className="relative text-muted-foreground hover:bg-accent hover:text-foreground"
    >
      <Bell className="size-4" strokeWidth={1.75} />
      {attentionCount > 0 ? (
        <CountBadge
          count={attentionCount}
          size="xs"
          tone="danger"
          className="absolute -top-0.5 -right-0.5"
        />
      ) : null}
      {attentionCount === 0 && lowCount > 0 ? (
        <span className="absolute top-1.5 right-1.5 size-1.5 rounded-full bg-muted-foreground" />
      ) : null}
    </Button>
  );
}
