import { describe, expect, it, vi } from 'vitest';
import nodemailer from 'nodemailer';

import {
  applyNonProdRedirect,
  classifySmtpError,
  sanitizeMailHeader,
  sanitizeMailHeaders,
  SmtpClientFactory,
  SYSTEM_SMTP_TIMEOUTS,
} from './smtp-client.factory.js';

describe('SmtpClientFactory helpers (#991)', () => {
  it('вырезает CRLF и нулевые байты из заголовков и адресов (защита от CRLF-инъекций)', () => {
    expect(sanitizeMailHeader('Иван\r\nBcc: evil@attacker.com')).toBe(
      'Иван Bcc: evil@attacker.com',
    );
    expect(sanitizeMailHeader('user@by\0\nX-Inject: 1')).toBe('user@by X-Inject: 1');
    expect(
      sanitizeMailHeaders({
        'In-Reply-To': '<msg@id>\r\nBcc: spy@x',
        '   ': 'ignored',
      }),
    ).toEqual({ 'In-Reply-To': '<msg@id> Bcc: spy@x' });
  });

  it('переадресует письма на MAIL_TEST_REDIRECT вне прода и не трогает в production', () => {
    const dev = applyNonProdRedirect({
      isProduction: false,
      testRedirectTo: 'qa@passatproekt.by',
      to: ['ivanov@passatproekt.by'],
      cc: ['boss@passatproekt.by'],
      subject: 'Приглашение',
    });
    expect(dev).toEqual({
      to: ['qa@passatproekt.by'],
      subject: '[TEST → ivanov@passatproekt.by] Приглашение',
    });

    const prod = applyNonProdRedirect({
      isProduction: true,
      testRedirectTo: 'qa@passatproekt.by',
      to: ['ivanov@passatproekt.by'],
      cc: ['boss@passatproekt.by'],
      subject: 'Приглашение',
    });
    expect(prod).toEqual({
      to: ['ivanov@passatproekt.by'],
      cc: ['boss@passatproekt.by'],
      subject: 'Приглашение',
    });
  });

  it('классифицирует ошибки Nodemailer в безопасные коды MailDeliveryReasonCode', () => {
    expect(classifySmtpError({ code: 'EAUTH', responseCode: 535 })).toBe('smtp_auth_failed');
    expect(classifySmtpError({ code: 'ETIMEDOUT' })).toBe('timeout');
    const timeoutErr = new Error('timeout');
    timeoutErr.name = 'SystemMailTimeoutError';
    expect(classifySmtpError(timeoutErr)).toBe('timeout');
    expect(classifySmtpError({ code: 'ECONNECTION' })).toBe('smtp_unavailable');
    expect(classifySmtpError({ code: 'ETLS' })).toBe('smtp_unavailable');
    expect(classifySmtpError({ responseCode: 421 })).toBe('smtp_unavailable');
    expect(classifySmtpError({ code: 'EENVELOPE', responseCode: 550 })).toBe('smtp_rejected');
    expect(classifySmtpError(new Error('unexpected'))).toBe('unknown');
  });

  it('SmtpClientFactory включает requireTLS по умолчанию для порта 587 и отключает только при явном opt-out (W17-18)', () => {
    const spy = vi.spyOn(nodemailer, 'createTransport').mockReturnValue({} as never);
    try {
      const factory = new SmtpClientFactory();
      factory.createTransport(
        { host: 'smtp.corp.by', port: 587, user: 'u', password: 'p' },
        SYSTEM_SMTP_TIMEOUTS,
      );
      expect(spy).toHaveBeenLastCalledWith(
        expect.objectContaining({ port: 587, secure: false, requireTLS: true }),
      );

      factory.createTransport(
        { host: 'smtp.corp.by', port: 465, user: 'u', password: 'p' },
        SYSTEM_SMTP_TIMEOUTS,
      );
      expect(spy).toHaveBeenLastCalledWith(expect.objectContaining({ port: 465, secure: true }));
      expect((spy.mock.lastCall?.[0] as Record<string, unknown>).requireTLS).toBeUndefined();

      factory.createTransport(
        { host: '127.0.0.1', port: 587, user: 'u', password: 'p', requireTls: false },
        SYSTEM_SMTP_TIMEOUTS,
      );
      expect((spy.mock.lastCall?.[0] as Record<string, unknown>).requireTLS).toBeUndefined();
    } finally {
      spy.mockRestore();
    }
  });
});
