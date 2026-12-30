import { describe, expect, it } from 'vitest';

import {
  escapeHtml,
  renderAdminPasswordResetMail,
  renderEmailChangedMail,
  renderInviteMail,
  renderInviteReissueMail,
  renderPasswordChangedMail,
  renderSelfPasswordResetMail,
} from './system-mail-templates.js';

describe('Шаблоны системных писем (#991, #1486, В1)', () => {
  const expiresAt = new Date('2026-12-31T22:30:00.000Z'); // 1 января 2027, 01:30 по Минску

  it('экранирует HTML/XSS-инъекции в имени сотрудника и рендерит HTML + plain-text', () => {
    expect(escapeHtml('<img src=x onerror="alert(1)">')).toBe(
      '&lt;img src=x onerror=&quot;alert(1)&quot;&gt;',
    );
    const rendered = renderInviteMail({
      recipientName: '<script>alert(1)</script>',
      actionUrl: 'https://nodus.passatproekt.by/invite/secret-tok',
      expiresAt,
      timeZone: 'Europe/Minsk',
    });

    expect(rendered.html).not.toContain('<script>');
    expect(rendered.html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(rendered.html).toContain('https://nodus.passatproekt.by/invite/secret-tok');
    expect(rendered.text).toContain('https://nodus.passatproekt.by/invite/secret-tok');
    // Стык года в поясе Europe/Minsk: 31.12 22:30 UTC → 1 января 2027, 01:30.
    expect(rendered.text).toContain('2027');
    expect(rendered.text).toContain('01:30');
  });

  it('генерирует шаблоны перевыпуска, админского сброса, self-сброса и подтверждения смены пароля', () => {
    const reissue = renderInviteReissueMail({
      recipientName: 'Иванов Иван',
      actionUrl: 'https://nodus.passatproekt.by/invite/tok2',
      expiresAt,
      timeZone: 'Europe/Minsk',
    });
    expect(reissue.text).toContain('Прежняя ссылка больше не действует');

    const adminReset = renderAdminPasswordResetMail({
      recipientName: 'Иванов Иван',
      actionUrl: 'https://nodus.passatproekt.by/reset/tok3',
      expiresAt,
      timeZone: 'Europe/Minsk',
    });
    expect(adminReset.text).toContain('Администратор инициировал сброс пароля');

    const selfReset = renderSelfPasswordResetMail({
      recipientName: 'Иванов Иван',
      actionUrl: 'https://nodus.passatproekt.by/reset/tok4',
      expiresAt,
      timeZone: 'Europe/Minsk',
    });
    expect(selfReset.text).toContain('1 час');
    expect(selfReset.text).toContain('активные сессии не изменились');

    const changed = renderPasswordChangedMail({
      recipientName: 'Иванов Иван',
      changedAt: expiresAt,
      timeZone: 'Europe/Minsk',
    });
    expect(changed.subject).toContain('изменён');
    expect(changed.text).toContain('Все предыдущие активные сессии завершены');
    expect(changed.html).not.toContain('/reset/');
  });

  it('отклоняет небезопасные протоколы в ссылке действия', () => {
    expect(() =>
      renderInviteMail({
        recipientName: 'Иван',
        actionUrl: 'javascript:alert(1)',
        expiresAt,
      }),
    ).toThrow(/Unsupported protocol/);
  });

  it('генерирует уведомление о смене рабочей почты (логина) с экранированием и ссылкой входа (#2043)', () => {
    const rendered = renderEmailChangedMail({
      recipientName: '<b>Анна</b>',
      oldEmail: 'a.ermakovich@passatproekt.by',
      newEmail: 'a.grinyuk@passatproekt.by',
      changedAt: expiresAt,
      loginUrl: 'https://nodus.passatproekt.by/login',
      timeZone: 'Europe/Minsk',
    });

    expect(rendered.subject).toContain('логин');
    expect(rendered.html).toContain('&lt;b&gt;Анна&lt;/b&gt;');
    expect(rendered.html).toContain('a.ermakovich@passatproekt.by');
    expect(rendered.html).toContain('a.grinyuk@passatproekt.by');
    expect(rendered.html).toContain('https://nodus.passatproekt.by/login');
    expect(rendered.text).toContain('Ваш пароль не изменился');
    expect(rendered.text).toContain('https://nodus.passatproekt.by/login');

    const withoutUrl = renderEmailChangedMail({
      recipientName: 'Анна',
      oldEmail: 'old@passatproekt.by',
      newEmail: 'new@passatproekt.by',
      changedAt: expiresAt,
      loginUrl: null,
      timeZone: 'Europe/Minsk',
    });
    expect(withoutUrl.html).not.toContain('Войти в Nodus');
  });
});
