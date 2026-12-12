import type { Notification } from '@nodus/contracts';
import { CircleAlert, HardDrive } from 'lucide-react';

/**
 * Знак вида системного уведомления (#1110, #1238): у записи без автора аватар
 * заменяется иконкой её вида. «Правило отключено» — `CircleAlert`, просьба
 * разобрать крупные файлы — `HardDrive`; остальные виды показывают аватар-заглушку.
 */
export function NotificationKindIcon({
  kind,
  className = 'size-9',
}: {
  kind: Notification['kind'];
  className?: string;
}) {
  if (kind === 'rule_disabled') {
    return (
      <span
        aria-hidden
        className={`flex shrink-0 items-center justify-center rounded-full bg-danger/10 text-danger ring-1 ring-danger/20 ${className}`}
      >
        <CircleAlert className="size-1/2" strokeWidth={1.75} />
      </span>
    );
  }
  if (kind === 'file.storage_notice') {
    return (
      <span
        aria-hidden
        className={`flex shrink-0 items-center justify-center rounded-full bg-warning-soft text-warning-foreground ring-1 ring-warning/25 ${className}`}
      >
        <HardDrive className="size-1/2" strokeWidth={1.75} />
      </span>
    );
  }
  return null;
}
