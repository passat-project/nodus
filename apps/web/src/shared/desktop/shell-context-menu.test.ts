// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

import { shellSuppressesContextMenu, suppressShellContextMenu } from './shell-context-menu.js';

function withShell(version: string | undefined): void {
  const global = window as { nodusDesktop?: unknown };
  if (version === undefined) {
    delete global.nodusDesktop;
    return;
  }
  global.nodusDesktop = { shellVersion: version };
}

afterEach(() => {
  delete (window as { nodusDesktop?: unknown }).nodusDesktop;
});

describe('правый клик в поле сообщения (#1081, #1131)', () => {
  it.each(['1.0.25', '1.0.24', '', 'не-версия'] as const)(
    'оболочка %p (до нативного фильтра) меню гасит',
    (version) => {
      withShell(version);
      const event = { preventDefault: vi.fn() };

      suppressShellContextMenu(event);

      expect(event.preventDefault).toHaveBeenCalledTimes(1);
    },
  );

  it.each(['1.0.26', '1.1.0', '2.0.0'] as const)(
    'оболочка %p с нативным фильтром меню не гасит',
    (version) => {
      withShell(version);
      const event = { preventDefault: vi.fn() };

      suppressShellContextMenu(event);

      expect(event.preventDefault).not.toHaveBeenCalled();
    },
  );

  it('в браузере штатное меню остаётся', () => {
    withShell(undefined);
    const event = { preventDefault: vi.fn() };

    suppressShellContextMenu(event);

    expect(event.preventDefault).not.toHaveBeenCalled();
  });
});

describe('гейт по версии оболочки (#1131)', () => {
  it('без версии — подавление (безопасный дефолт)', () => {
    expect(shellSuppressesContextMenu(undefined)).toBe(true);
  });

  it('граница — строго с 1.0.26 подавление снято', () => {
    expect(shellSuppressesContextMenu('1.0.25')).toBe(true);
    expect(shellSuppressesContextMenu('1.0.26')).toBe(false);
  });

  it('старшие сегменты сравниваются по числам, не по строкам', () => {
    expect(shellSuppressesContextMenu('1.0.100')).toBe(false);
    expect(shellSuppressesContextMenu('0.9.99')).toBe(true);
  });

  it('короткая версия — отсутствующий сегмент как ноль (#1131 ревью)', () => {
    expect(shellSuppressesContextMenu('1.0')).toBe(true);
    expect(shellSuppressesContextMenu('2')).toBe(false);
  });
});
