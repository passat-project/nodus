import { describe, expect, it } from 'vitest';

import { resolvePinBottomState, tailMessageIdOf } from './feed-window-core.js';

describe('feed-window-core: удержание низа при росте реакций (#1844)', () => {
  it('tailMessageIdOf возвращает id последнего сообщения хвостового блока или ключ блока', () => {
    const blocks = [
      { key: 'b1', messageIds: ['m1', 'm2'] },
      { key: 'b2', messageIds: ['m3', 'm4'] },
    ];
    expect(tailMessageIdOf(blocks)).toBe('m4');
    expect(tailMessageIdOf([{ key: 'divider', messageIds: [] }])).toBe('divider');
    expect(tailMessageIdOf([])).toBeNull();
  });

  it('resolvePinBottomState прижимает рост существующего нижнего сообщения даже в неактивном режиме', () => {
    // Реакция на нижнее сообщение при неактивном окне (canAutoFollow: false) — прижим работает.
    expect(
      resolvePinBottomState({
        heldShift: null,
        pinBottomEnabled: true,
        wasPinnedAtBottom: true,
        canAutoFollow: false,
        sameTailMessage: true,
        tailMounted: true,
        suppressed: false,
      }),
    ).toEqual({ pin: true, preservePin: false });

    // Новое сообщение в неактивном окне (sameTailMessage: false) — решает useIncomingFollow.
    expect(
      resolvePinBottomState({
        heldShift: null,
        pinBottomEnabled: true,
        wasPinnedAtBottom: true,
        canAutoFollow: false,
        sameTailMessage: false,
        tailMounted: true,
        suppressed: false,
      }),
    ).toEqual({ pin: false, preservePin: false });

    // Реакция во время 320 мс анимации подъёма (suppressed: true) — сохраняет preservePin для дожима.
    expect(
      resolvePinBottomState({
        heldShift: null,
        pinBottomEnabled: true,
        wasPinnedAtBottom: true,
        canAutoFollow: true,
        sameTailMessage: true,
        tailMounted: true,
        suppressed: true,
      }),
    ).toEqual({ pin: false, preservePin: true });
  });

  it('resolvePinBottomState прижимает первичную посадку (isInitialMount) даже при неактивном окне (#1868)', () => {
    expect(
      resolvePinBottomState({
        heldShift: null,
        pinBottomEnabled: true,
        wasPinnedAtBottom: true,
        canAutoFollow: false,
        sameTailMessage: false,
        tailMounted: true,
        suppressed: false,
        isInitialMount: true,
      }),
    ).toEqual({ pin: true, preservePin: false });

    // Без смонтированного хвоста или с выключенным pinBottom (якорная фаза) — не прижимает.
    expect(
      resolvePinBottomState({
        heldShift: null,
        pinBottomEnabled: true,
        wasPinnedAtBottom: true,
        canAutoFollow: false,
        sameTailMessage: false,
        tailMounted: false,
        suppressed: false,
        isInitialMount: true,
      }),
    ).toEqual({ pin: false, preservePin: false });

    expect(
      resolvePinBottomState({
        heldShift: null,
        pinBottomEnabled: false,
        wasPinnedAtBottom: true,
        canAutoFollow: true,
        sameTailMessage: false,
        tailMounted: true,
        suppressed: false,
        isInitialMount: true,
      }),
    ).toEqual({ pin: false, preservePin: false });
  });
});
