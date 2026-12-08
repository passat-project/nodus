import type { Notification } from '@nodus/contracts';
import { CircleAlert } from 'lucide-react';

/**
 * Знак вида системного уведомления (#1110): у записи без автора аватар
 * заменяется иконкой её вида. «Правило отключено» — сигнал остановки правила
 * (тот же `CircleAlert`, что у отключённой строки вкладки «Правила», #448);
 * остальные виды показывают аватар-заглушку.
 */
export function NotificationKindIcon({
  kind,
  className = 'size-9',
}: {
  kind: Notification['kind'];
  className?: string;
}) {
  if (kind !== 'rule_disabled') return null;
  return (
    <span
      aria-hidden
      className={`flex shrink-0 items-center justify-center rounded-full bg-danger/10 text-danger ring-1 ring-danger/20 ${className}`}
    >
      <CircleAlert className="size-1/2" strokeWidth={1.75} />
    </span>
  );
}
