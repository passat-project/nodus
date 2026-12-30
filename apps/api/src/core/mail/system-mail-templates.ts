import { ui } from '@nodus/contracts';

import { companyDateTimeWithYearRu, companyTimeZone } from '../time/company-time.js';

/** Сгенерированное письмо в двух форматах (HTML + plain-text). */
export interface RenderedMailTemplate {
  subject: string;
  html: string;
  text: string;
}

/** Параметры шаблонов писем с одноразовой ссылкой (приглашение, перевыпуск, сброс). */
export interface ActionLinkTemplateParams {
  recipientName: string;
  actionUrl: string;
  expiresAt: Date;
  timeZone?: string;
}

/** Параметры письма-подтверждения об изменении пароля (В1). */
export interface PasswordChangedTemplateParams {
  recipientName: string;
  changedAt: Date;
  timeZone?: string;
}

/** Параметры письма-уведомления о смене рабочей почты (логина) администратором (#2043). */
export interface EmailChangedTemplateParams {
  recipientName: string;
  oldEmail: string;
  newEmail: string;
  changedAt: Date;
  loginUrl?: string | null;
  timeZone?: string;
}

/** Строгое экранирование динамических строк в HTML (защита от XSS/инъекций в письмах). */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Проверяет, что ссылка в письме использует безопасный протокол `http://` или `https://`. */
function assertSafeHttpUrl(rawUrl: string): string {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Unsupported protocol in system mail action URL');
  }
  return parsed.toString();
}

/** Табличная HTML-обёртка системного письма в палитре «Инструмент» (#991). */
function wrapHtmlLayout(params: {
  title: string;
  greeting: string;
  bodyParagraphs: string[];
  button?: { label: string; url: string };
  footerNote: string;
}): string {
  const t = ui.mail.templates;
  const paragraphsHtml = params.bodyParagraphs
    .map(
      (line) =>
        `<p style="margin:0 0 14px 0;font-size:15px;line-height:1.55;color:#26272A;">${escapeHtml(line)}</p>`,
    )
    .join('');

  const buttonHtml = params.button
    ? `
      <table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin:22px 0 18px 0;">
        <tr>
          <td style="border-radius:8px;background-color:#4B57C8;">
            <a href="${escapeHtml(params.button.url)}" target="_blank" rel="noopener noreferrer"
               style="display:inline-block;padding:12px 22px;font-size:15px;font-weight:600;color:#FBFAF8;text-decoration:none;border-radius:8px;">
              ${escapeHtml(params.button.label)}
            </a>
          </td>
        </tr>
      </table>
      <p style="margin:0 0 6px 0;font-size:13px;line-height:1.5;color:#6B6D72;">${escapeHtml(t.fallbackLinkNote)}</p>
      <p style="margin:0 0 16px 0;font-size:13px;line-height:1.45;word-break:break-all;">
        <a href="${escapeHtml(params.button.url)}" target="_blank" rel="noopener noreferrer" style="color:#4B57C8;text-decoration:underline;">${escapeHtml(params.button.url)}</a>
      </p>`
    : '';

  return `<!DOCTYPE html>
<html lang="ru">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${escapeHtml(params.title)}</title>
</head>
<body style="margin:0;padding:0;background-color:#F4F2F0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;color:#26272A;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#F4F2F0;padding:28px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:560px;background-color:#FBFAF9;border:1px solid #E5E3DF;border-radius:14px;">
          <tr>
            <td style="padding:28px 32px 24px 32px;">
              <p style="margin:0 0 18px 0;font-size:12px;font-weight:700;letter-spacing:0.14em;text-transform:uppercase;color:#16233A;">
                ${escapeHtml(t.brandName)} &middot; ${escapeHtml(t.brandSubtitle)}
              </p>
              <h1 style="margin:0 0 14px 0;font-size:20px;line-height:1.3;font-weight:600;color:#16233A;">
                ${escapeHtml(params.title)}
              </h1>
              <p style="margin:0 0 12px 0;font-size:15px;line-height:1.55;color:#26272A;">
                ${escapeHtml(params.greeting)}
              </p>
              ${paragraphsHtml}
              ${buttonHtml}
              <p style="margin:18px 0 0 0;padding-top:16px;border-top:1px solid #ECEAE6;font-size:13px;line-height:1.5;color:#6B6D72;">
                ${escapeHtml(params.footerNote)}
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

/** Собирает шаблон письма с одноразовой ссылкой (приглашение / перевыпуск / сброс). */
function buildActionLinkTemplate(
  kind: 'invite' | 'invite_reissue' | 'admin_password_reset' | 'self_password_reset',
  params: ActionLinkTemplateParams,
): RenderedMailTemplate {
  const safeUrl = assertSafeHttpUrl(params.actionUrl);
  const tz = params.timeZone ?? companyTimeZone();
  const expiresLabel = companyDateTimeWithYearRu(params.expiresAt, tz);
  const t = ui.mail.templates;
  const greeting = `${t.greetingPrefix} ${params.recipientName.trim() || t.fallbackName}!`;

  const config = {
    invite: {
      subject: t.invite.subject,
      title: t.invite.title,
      body: t.invite.body,
      button: t.invite.button,
      expiresLine: `${t.expiresUntilPrefix} ${expiresLabel}.`,
      footer: t.ignoreIfUnexpected,
    },
    invite_reissue: {
      subject: t.inviteReissue.subject,
      title: t.inviteReissue.title,
      body: t.inviteReissue.body,
      button: t.inviteReissue.button,
      expiresLine: `${t.expiresUntilPrefix} ${expiresLabel}.`,
      footer: t.ignoreIfUnexpected,
    },
    admin_password_reset: {
      subject: t.adminPasswordReset.subject,
      title: t.adminPasswordReset.title,
      body: t.adminPasswordReset.body,
      button: t.adminPasswordReset.button,
      expiresLine: `${t.expiresUntilPrefix} ${expiresLabel}.`,
      footer: t.ignoreIfUnexpected,
    },
    self_password_reset: {
      subject: t.selfPasswordReset.subject,
      title: t.selfPasswordReset.title,
      body: t.selfPasswordReset.body,
      button: t.selfPasswordReset.button,
      expiresLine: `${t.selfPasswordReset.expiresNote} ${expiresLabel}.`,
      footer: t.selfPasswordReset.ignoreNote,
    },
  }[kind];

  const html = wrapHtmlLayout({
    title: config.title,
    greeting,
    bodyParagraphs: [config.body, config.expiresLine],
    button: { label: config.button, url: safeUrl },
    footerNote: config.footer,
  });

  const text = [
    `${t.brandName} — ${t.brandSubtitle}`,
    '',
    config.title,
    '',
    greeting,
    config.body,
    config.expiresLine,
    '',
    `${config.button}: ${safeUrl}`,
    '',
    config.footer,
  ].join('\n');

  return { subject: config.subject, html, text };
}

/** Шаблон письма «Приглашение в портал Nodus» (#991). */
export function renderInviteMail(params: ActionLinkTemplateParams): RenderedMailTemplate {
  return buildActionLinkTemplate('invite', params);
}

/** Шаблон письма «Повторное приглашение в портал Nodus» (#991). */
export function renderInviteReissueMail(params: ActionLinkTemplateParams): RenderedMailTemplate {
  return buildActionLinkTemplate('invite_reissue', params);
}

/** Шаблон письма «Сброс пароля администратором» (#991). */
export function renderAdminPasswordResetMail(
  params: ActionLinkTemplateParams,
): RenderedMailTemplate {
  return buildActionLinkTemplate('admin_password_reset', params);
}

/** Шаблон письма «Самостоятельный сброс пароля» (#1486). */
export function renderSelfPasswordResetMail(
  params: ActionLinkTemplateParams,
): RenderedMailTemplate {
  return buildActionLinkTemplate('self_password_reset', params);
}

/** Шаблон письма-подтверждения «Пароль изменён» (В1, OWASP). */
export function renderPasswordChangedMail(
  params: PasswordChangedTemplateParams,
): RenderedMailTemplate {
  const tz = params.timeZone ?? companyTimeZone();
  const changedLabel = companyDateTimeWithYearRu(params.changedAt, tz);
  const t = ui.mail.templates;
  const greeting = `${t.greetingPrefix} ${params.recipientName.trim() || t.fallbackName}!`;
  const mainLine = `${t.passwordChanged.bodyPrefix} ${changedLabel}. ${t.passwordChanged.bodySuffix}`;

  const html = wrapHtmlLayout({
    title: t.passwordChanged.title,
    greeting,
    bodyParagraphs: [mainLine],
    footerNote: t.passwordChanged.securityNote,
  });

  const text = [
    `${t.brandName} — ${t.brandSubtitle}`,
    '',
    t.passwordChanged.title,
    '',
    greeting,
    mainLine,
    '',
    t.passwordChanged.securityNote,
  ].join('\n');

  return { subject: t.passwordChanged.subject, html, text };
}

/** Шаблон письма-уведомления о смене рабочей почты (логина) администратором (#2043). */
export function renderEmailChangedMail(params: EmailChangedTemplateParams): RenderedMailTemplate {
  const tz = params.timeZone ?? companyTimeZone();
  const changedLabel = companyDateTimeWithYearRu(params.changedAt, tz);
  const t = ui.mail.templates;
  const greeting = `${t.greetingPrefix} ${params.recipientName.trim() || t.fallbackName}!`;
  const mainLine = `${t.emailChanged.bodyPrefix} (${changedLabel}).`;
  const oldLine = `${t.emailChanged.previousLabel} ${params.oldEmail}`;
  const newLine = `${t.emailChanged.nextLabel} ${params.newEmail}`;
  const safeLoginUrl = params.loginUrl ? assertSafeHttpUrl(params.loginUrl) : undefined;

  const html = wrapHtmlLayout({
    title: t.emailChanged.title,
    greeting,
    bodyParagraphs: [mainLine, oldLine, newLine, t.emailChanged.reloginNote],
    ...(safeLoginUrl ? { button: { label: t.emailChanged.button, url: safeLoginUrl } } : {}),
    footerNote: t.emailChanged.securityNote,
  });

  const text = [
    `${t.brandName} — ${t.brandSubtitle}`,
    '',
    t.emailChanged.title,
    '',
    greeting,
    mainLine,
    oldLine,
    newLine,
    t.emailChanged.reloginNote,
    ...(safeLoginUrl ? ['', `${t.emailChanged.button}: ${safeLoginUrl}`] : []),
    '',
    t.emailChanged.securityNote,
  ].join('\n');

  return { subject: t.emailChanged.subject, html, text };
}
