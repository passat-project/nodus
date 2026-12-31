// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

import { desktopSetUnreadBadge } from './desktop-bridge.js';

/** Unit-тесты моста бейджа панели задач и трея (`desktopSetUnreadBadge`, #1425, #2081). */
describe('desktopSetUnreadBadge (#1425, #2081)', () => {
  afterEach(() => {
    delete window.nodusDesktop;
  });

  function installBadgeBridge() {
    const setUnreadBadge = vi.fn<(count: number | null, priority?: string | null) => Promise<void>>(
      async () => undefined,
    );
    window.nodusDesktop = { setUnreadBadge } as unknown as Window['nodusDesktop'];
    return { setUnreadBadge };
  }

  it('передаёт счётчик с приоритетом (urgent/important/normal) и null-сброс', async () => {
    const { setUnreadBadge } = installBadgeBridge();
    await desktopSetUnreadBadge({ count: 7, priority: 'important' });
    await desktopSetUnreadBadge({ count: 2, priority: 'urgent' });
    await desktopSetUnreadBadge({ count: 4, priority: 'normal' });
    await desktopSetUnreadBadge(3);
    await desktopSetUnreadBadge(0);
    await desktopSetUnreadBadge(null);
    expect(setUnreadBadge).toHaveBeenNthCalledWith(1, 7, 'important');
    expect(setUnreadBadge).toHaveBeenNthCalledWith(2, 2, 'urgent');
    expect(setUnreadBadge).toHaveBeenNthCalledWith(3, 4, 'normal');
    expect(setUnreadBadge).toHaveBeenNthCalledWith(4, 3, 'important');
    expect(setUnreadBadge).toHaveBeenNthCalledWith(5, null, null);
    expect(setUnreadBadge).toHaveBeenNthCalledWith(6, null, null);
  });

  it('старая оболочка без поддержки normal (invalid_priority): снимает бейдж и запоминает fallback', async () => {
    const { setUnreadBadge } = installBadgeBridge();
    setUnreadBadge.mockImplementation(async (_count: unknown, priority: unknown) => {
      if (priority === 'normal') throw 'invalid_priority';
    });

    await desktopSetUnreadBadge({ count: 4, priority: 'normal' });
    expect(setUnreadBadge).toHaveBeenNthCalledWith(1, 4, 'normal');
    expect(setUnreadBadge).toHaveBeenNthCalledWith(2, null, null);

    // Повторный вызов normal на том же мосту сразу шлёт null без лишней ошибки.
    await desktopSetUnreadBadge({ count: 5, priority: 'normal' });
    expect(setUnreadBadge).toHaveBeenCalledTimes(3);
    expect(setUnreadBadge).toHaveBeenNthCalledWith(3, null, null);

    // Старший уровень (important) продолжает работать штатно.
    await desktopSetUnreadBadge({ count: 1, priority: 'important' });
    expect(setUnreadBadge).toHaveBeenNthCalledWith(4, 1, 'important');
  });

  it('гонка на старой оболочке: устаревший reject normal не затирает более свежий important-бейдж', async () => {
    const { setUnreadBadge } = installBadgeBridge();
    let rejectNormal!: (err: unknown) => void;
    setUnreadBadge.mockImplementation((_count, priority) => {
      if (priority === 'normal') {
        return new Promise<void>((_resolve, reject) => {
          rejectNormal = reject;
        });
      }
      return Promise.resolve();
    });

    const staleNormalPromise = desktopSetUnreadBadge({ count: 3, priority: 'normal' });
    // Пока normal в полёте, приходит более свежий красный important-бейдж.
    await desktopSetUnreadBadge({ count: 1, priority: 'important' });
    // Теперь отваливается устаревший normal с Error('invalid_priority'):
    // мост запоминает отсутствие поддержки normal, но НЕ шлёт (null, null) поверх свежего important.
    rejectNormal(new Error('invalid_priority'));
    await staleNormalPromise;

    expect(setUnreadBadge).toHaveBeenCalledTimes(2);
    expect(setUnreadBadge).toHaveBeenNthCalledWith(1, 3, 'normal');
    expect(setUnreadBadge).toHaveBeenNthCalledWith(2, 1, 'important');

    // Следующий вызов normal уже знает про старую оболочку и сразу снимает бейдж.
    await desktopSetUnreadBadge({ count: 2, priority: 'normal' });
    expect(setUnreadBadge).toHaveBeenNthCalledWith(3, null, null);
  });

  it('пробрасывает несвязанную ошибку IPC без ложного fallback', async () => {
    const { setUnreadBadge } = installBadgeBridge();
    setUnreadBadge.mockRejectedValueOnce(new Error('ipc_disconnected'));
    await expect(desktopSetUnreadBadge({ count: 2, priority: 'normal' })).rejects.toThrow(
      'ipc_disconnected',
    );
  });
});
