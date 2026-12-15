import { AlertTriangle, FlaskConical, MailCheck, MailX } from 'lucide-react';
import { ui, type MailDeliveryStatus } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

/**
 * Статусный блок отправки системного письма со ссылкой в окне администратора (#991, В4).
 * Использует только семантические токены темы «Инструмент» (`success`/`warning`/`muted`)
 * для обеих тем — без хардкода цветов.
 */
export function MailDeliveryStatusBanner({
  email,
  mailDelivery,
}: {
  /** Рабочая почта сотрудника, на которую отправляется письмо. */
  email: string;
  /** Итог попытки отправки письма из ответа API. */
  mailDelivery: MailDeliveryStatus;
}) {
  if (mailDelivery.status === 'sent') {
    return (
      <div
        role="status"
        data-mail-delivery-status="sent"
        className="flex items-start gap-2.5 rounded-lg border border-success/25 bg-success-soft px-3 py-2.5 text-sm text-success"
      >
        <MailCheck
          className="mt-0.5 size-[0.8rem] shrink-0"
          strokeWidth={1.75}
          aria-hidden="true"
        />
        <p className="min-w-0 leading-snug">
          {ui.mail.delivery.sentPrefix} <span className="font-medium break-words">{email}</span>
        </p>
      </div>
    );
  }

  if (mailDelivery.status === 'failed') {
    const reasonText = ui.mail.delivery.reasons[mailDelivery.reasonCode];
    return (
      <div
        role="alert"
        data-mail-delivery-status="failed"
        className="flex items-start gap-2.5 rounded-lg border border-warning/30 bg-warning-soft px-3 py-2.5 text-sm text-warning"
      >
        <AlertTriangle
          className="mt-0.5 size-[0.8rem] shrink-0"
          strokeWidth={1.75}
          aria-hidden="true"
        />
        <div className="min-w-0 space-y-1 leading-snug">
          <p>
            {ui.mail.delivery.failedPrefix} <span className="font-medium break-words">{email}</span>{' '}
            — {reasonText}.
          </p>
          <p className="text-xs opacity-90">{ui.mail.delivery.failedFallbackHint}</p>
        </div>
      </div>
    );
  }

  const isStub = mailDelivery.status === 'stub';
  const Icon = isStub ? FlaskConical : MailX;
  const text = isStub ? ui.mail.delivery.stub : ui.mail.delivery.notConfigured;

  return (
    <div
      role="status"
      data-mail-delivery-status={mailDelivery.status}
      className={cn(
        'flex items-start gap-2.5 rounded-lg border border-border bg-muted/60 px-3 py-2.5 text-sm text-muted-foreground',
      )}
    >
      <Icon className="mt-0.5 size-[0.8rem] shrink-0" strokeWidth={1.75} aria-hidden="true" />
      <p className="min-w-0 leading-snug">{text}</p>
    </div>
  );
}
