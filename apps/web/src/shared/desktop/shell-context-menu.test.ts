// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

import { suppressShellContextMenu } from './shell-context-menu.js';

afterEach(() => {
  delete (window as { nodusDesktop?: unknown }).nodusDesktop;
});

describe('правый клик в поле сообщения (#1081)', () => {
  it('в оболочке браузерное меню не открывается', () => {
    (window as { nodusDesktop?: unknown }).nodusDesktop = {};
    const event = { preventDefault: vi.fn() };

    suppressShellContextMenu(event);

    expect(event.preventDefault).toHaveBeenCalledTimes(1);
  });

  it('в браузере штатное меню остаётся', () => {
    const event = { preventDefault: vi.fn() };

    suppressShellContextMenu(event);

    expect(event.preventDefault).not.toHaveBeenCalled();
  });
});
