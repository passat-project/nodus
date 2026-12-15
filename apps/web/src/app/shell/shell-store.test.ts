// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';

import { shellEnvelopeSchema, zodPersistMerge } from '../../shared/lib/persist-zod.js';
import { useShellStore } from './shell-store.js';

const KEY = 'nodus-shell-v1';

describe('свёрнутость меню переживает перезагрузку (#722)', () => {
  beforeEach(() => {
    localStorage.clear();
    useShellStore.setState({ menuCollapsed: false, theme: 'light', backdrop: 'default' });
  });

  it('старый envelope без menuCollapsed и backdrop валиден и даёт дефолты', () => {
    const parsed = shellEnvelopeSchema.parse({ theme: 'dark' });
    expect(parsed).toEqual({ theme: 'dark', backdrop: 'default', menuCollapsed: false });
  });

  it('легаси-edgeOpen старых envelope отбрасывается (полоса имён заменена ассистентом)', () => {
    const parsed = shellEnvelopeSchema.parse({ theme: 'dark', edgeOpen: true });
    expect(parsed).toEqual({ theme: 'dark', backdrop: 'default', menuCollapsed: false });
  });

  it('невалидный backdrop откатывается на default без поломки соседних полей (#1566)', () => {
    const parsed = shellEnvelopeSchema.parse({
      theme: 'dark',
      backdrop: 'non-existent-theme',
      menuCollapsed: true,
    });
    expect(parsed).toEqual({ theme: 'dark', backdrop: 'default', menuCollapsed: true });
  });

  it('валидный backdrop сохраняется в nodus-shell-v1 и переживает rehydrate (#1566)', () => {
    useShellStore.getState().setBackdrop('tropical-lagoon');
    const saved = JSON.parse(localStorage.getItem(KEY) ?? '{}') as {
      state?: Record<string, unknown>;
    };
    expect(saved.state).toMatchObject({ backdrop: 'tropical-lagoon' });

    const merged = zodPersistMerge(shellEnvelopeSchema)(
      { theme: 'light', backdrop: 'soft-indigo', menuCollapsed: false },
      useShellStore.getState(),
    );
    expect(merged).toMatchObject({ backdrop: 'soft-indigo' });
  });

  it('rehydrate применяет сохранённую свёрнутость поверх дефолтов стора', () => {
    const merged = zodPersistMerge(shellEnvelopeSchema)(
      { theme: 'dark', menuCollapsed: true },
      useShellStore.getState(),
    );
    expect(merged).toMatchObject({ theme: 'dark', menuCollapsed: true });
  });

  it('свёрнутость пишется в тот же ключ, что тема и полоса', () => {
    useShellStore.getState().toggleMenu();
    const saved = JSON.parse(localStorage.getItem(KEY) ?? '{}') as {
      state?: Record<string, unknown>;
    };
    expect(saved.state).toMatchObject({ menuCollapsed: true });
  });
});
