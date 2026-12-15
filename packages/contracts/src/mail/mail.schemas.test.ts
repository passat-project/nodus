import { describe, expect, it } from 'vitest';

import {
  authCapabilitiesSchema,
  invitationCreatedSchema,
  issuePasswordResetResponseSchema,
  mailDeliveryReasonCodeSchema,
  mailDeliveryStatusSchema,
  requestPasswordResetResponseSchema,
  requestPasswordResetSchema,
  ui,
  userPasswordResetRequestedPayloadSchema,
} from '../index.js';

describe('Контракты системной почты и «Забыли пароль?» (#991, #1486)', () => {
  it('валидирует все 4 состояния mailDeliveryStatusSchema и отвергает невалидные', () => {
    expect(mailDeliveryStatusSchema.parse({ status: 'sent' })).toEqual({ status: 'sent' });
    expect(mailDeliveryStatusSchema.parse({ status: 'stub' })).toEqual({ status: 'stub' });
    expect(mailDeliveryStatusSchema.parse({ status: 'not_configured' })).toEqual({
      status: 'not_configured',
    });
    expect(
      mailDeliveryStatusSchema.parse({ status: 'failed', reasonCode: 'smtp_unavailable' }),
    ).toEqual({ status: 'failed', reasonCode: 'smtp_unavailable' });

    expect(mailDeliveryStatusSchema.safeParse({ status: 'failed' }).success).toBe(false);
    expect(
      mailDeliveryStatusSchema.safeParse({ status: 'failed', reasonCode: 'raw_stack' }).success,
    ).toBe(false);
  });

  it('содержит русское описание для каждого mailDeliveryReasonCode', () => {
    for (const code of mailDeliveryReasonCodeSchema.options) {
      expect(ui.mail.delivery.reasons[code].trim().length).toBeGreaterThan(0);
    }
  });

  it('требует mailDelivery в invitationCreatedSchema и issuePasswordResetResponseSchema', () => {
    const base = {
      id: '11111111-1111-4111-8111-111111111111',
      token: 'a'.repeat(32),
      expiresAt: '2026-12-22T12:00:00.000Z',
    };
    expect(
      invitationCreatedSchema.safeParse({ ...base, path: `/invite/${base.token}` }).success,
    ).toBe(false);
    expect(
      invitationCreatedSchema.parse({
        ...base,
        path: `/invite/${base.token}`,
        mailDelivery: { status: 'sent' },
      }).mailDelivery,
    ).toEqual({ status: 'sent' });

    expect(
      issuePasswordResetResponseSchema.parse({
        ...base,
        path: `/reset/${base.token}`,
        mailDelivery: { status: 'not_configured' },
      }).mailDelivery,
    ).toEqual({ status: 'not_configured' });
  });

  it('валидирует authCapabilities, requestPasswordReset и событие password_reset_requested', () => {
    expect(authCapabilitiesSchema.parse({ passwordResetByEmail: true })).toEqual({
      passwordResetByEmail: true,
    });
    expect(requestPasswordResetSchema.parse({ email: '  User@Passat.BY  ' })).toEqual({
      email: 'user@passat.by',
    });
    expect(requestPasswordResetSchema.safeParse({ email: 'not-an-email' }).success).toBe(false);
    expect(requestPasswordResetResponseSchema.parse({ accepted: true })).toEqual({
      accepted: true,
    });
    expect(
      userPasswordResetRequestedPayloadSchema.parse({
        userId: '11111111-1111-4111-8111-111111111111',
      }),
    ).toEqual({ userId: '11111111-1111-4111-8111-111111111111' });
  });
});
