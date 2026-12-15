import type { MailDeliveryStatus } from '@nodus/contracts';

import {
  renderAdminPasswordResetMail,
  renderInviteMail,
  renderInviteReissueMail,
} from '../../core/mail/system-mail-templates.js';
import type { SystemMailer } from '../../core/ports/system-mailer.port.js';

/** Вид админской одноразовой ссылки (#991). */
export type AdminLinkMailKind = 'invite' | 'invite_reissue' | 'admin_password_reset';

/**
 * Пост-коммит отправка одноразовой ссылки админских операций (`create`, `reissue`,
 * `issuePasswordReset`, #991, ADR-0054 §8): сырой токен не покидает RAM и не
 * попадает в outbox/Redis/логи; сбой SMTP возвращает `MailDeliveryStatus` без 500.
 */
export async function sendAdminLinkMail(
  systemMailer: SystemMailer,
  params: {
    kind: AdminLinkMailKind;
    email: string;
    displayName: string;
    path: string;
    expiresAt: Date;
  },
): Promise<MailDeliveryStatus> {
  if (!systemMailer.isAvailable()) {
    return { status: 'not_configured' };
  }
  const baseUrl = systemMailer.publicUrl();
  if (!baseUrl) {
    return { status: 'not_configured' };
  }
  const actionUrl = `${baseUrl}${params.path}`;
  const templateParams = {
    recipientName: params.displayName,
    actionUrl,
    expiresAt: params.expiresAt,
  };
  const rendered =
    params.kind === 'invite'
      ? renderInviteMail(templateParams)
      : params.kind === 'invite_reissue'
        ? renderInviteReissueMail(templateParams)
        : renderAdminPasswordResetMail(templateParams);

  return systemMailer.send({
    kind: params.kind,
    to: params.email,
    subject: rendered.subject,
    text: rendered.text,
    html: rendered.html,
  });
}
