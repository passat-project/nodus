import { describe, expect, it } from 'vitest';

import { IS_PUBLIC_KEY } from '../../core/decorators/public.decorator.js';
import { AuthController } from './auth.controller.js';

describe('AuthController.capabilities (#1486)', () => {
  it('возвращает passwordResetByEmail по готовности SYSTEM_MAILER и false без провайдера', () => {
    const enabled = new AuthController({} as never, {} as never, {
      isAvailable: () => true,
      publicUrl: () => 'https://nodus.by',
      send: async () => ({ status: 'sent' }),
    });
    expect(enabled.capabilities()).toEqual({ passwordResetByEmail: true });

    const disabled = new AuthController({} as never, {} as never, {
      isAvailable: () => false,
      publicUrl: () => null,
      send: async () => ({ status: 'not_configured' }),
    });
    expect(disabled.capabilities()).toEqual({ passwordResetByEmail: false });

    const fallback = new AuthController({} as never, {} as never);
    expect(fallback.capabilities()).toEqual({ passwordResetByEmail: false });
  });

  it('помечен декоратором @Public()', () => {
    const isPublic = Reflect.getMetadata(IS_PUBLIC_KEY, AuthController.prototype.capabilities);
    expect(isPublic).toBe(true);
  });
});
