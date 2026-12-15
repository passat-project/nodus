import { Copy } from 'lucide-react';
import { ui, type MailDeliveryStatus } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@nodus/ui/components/dialog';
import { Field, FieldLabel } from '@nodus/ui/components/field';
import { toast } from 'sonner';

import { MailDeliveryStatusBanner } from './mail-delivery-status-banner.js';

/** Копирование одноразовой ссылки (#101): одна ручка на поле и главную кнопку. */
export async function copyTokenLink(link: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(link);
    toast.success(ui.common.linkCopied);
  } catch {
    toast.error(ui.common.copyError);
  }
}

/** Единое форматирование срока действия ссылки для окон приглашения и сброса (#991, F1). */
export function formatTokenExpiresAt(expiresAt: string): string {
  return new Date(expiresAt).toLocaleString('ru-RU', {
    dateStyle: 'short',
    timeStyle: 'short',
  });
}

/**
 * Поле одноразовой ссылки (#101, #991): строка с многоточием и полной ссылкой в
 * `title` (образец — `shared/custom-fields/path-value.tsx`), копирование —
 * индиго-иконкой рядом. Когда письмо успешно отправлено, подпись уточняет, что
 * ссылка — запасной вариант (вердикт В4).
 */
export function TokenLinkField({
  link,
  label = ui.employees.inviteLinkLabel,
}: {
  link: string;
  /** Подпись поля ссылки (обычная или «Запасная ссылка», В4). */
  label?: string;
}) {
  return (
    <Field>
      <FieldLabel>{label}</FieldLabel>
      <div className="flex h-8 items-center gap-1 rounded-lg border border-input pr-1 pl-2.5">
        <span
          role="textbox"
          aria-readonly="true"
          aria-label={label}
          data-token-link
          title={link}
          className="min-w-0 flex-1 truncate font-mono text-[13px]"
        >
          {link}
        </span>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          className="shrink-0 text-primary hover:bg-primary/10 hover:text-primary"
          aria-label={ui.employees.inviteCopyLink}
          title={ui.employees.inviteCopyLink}
          onClick={() => void copyTokenLink(link)}
        >
          <Copy className="size-[0.8rem]" strokeWidth={1.75} />
        </Button>
      </div>
    </Field>
  );
}

/** Окно одноразовой ссылки (#101, #991): показывается сразу после перевыпуска
 *  или сброса — над полем запасной ссылки выводится статус доставки письма (В4). */
export function InvitationLinkDialog({
  open,
  onOpenChange,
  title,
  lead,
  email,
  mailDelivery,
  link,
  expiresAt,
  expiresLabel = ui.employees.inviteLinkExpires,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  lead: string;
  /** Рабочая почта сотрудника (отображается в статусе отправки). */
  email: string;
  /** Итог попытки отправки письма из ответа API. */
  mailDelivery: MailDeliveryStatus;
  link: string;
  expiresAt: string;
  expiresLabel?: string;
}) {
  const linkLabel =
    mailDelivery.status === 'sent'
      ? ui.mail.delivery.backupLinkLabel
      : ui.employees.inviteLinkLabel;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-full sm:max-w-lg">
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{lead}</DialogDescription>
        <div className="flex flex-col gap-4 pt-2">
          <MailDeliveryStatusBanner email={email} mailDelivery={mailDelivery} />
          <TokenLinkField link={link} label={linkLabel} />
          <p className="text-sm text-muted-foreground">
            {expiresLabel}{' '}
            <span className="font-medium text-foreground tabular-nums">
              {formatTokenExpiresAt(expiresAt)}
            </span>
          </p>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => onOpenChange(false)}>
              {ui.common.close}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
