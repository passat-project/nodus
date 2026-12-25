// @vitest-environment jsdom
import { useState } from 'react';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useChatPanelView, useChatSidePanel } from './chat-panel-toggle.js';

/**
 * Переходы видов панели беседы (#1846): лупа открывает поиск поверх «О чате»
 * или standalone; «назад» возвращает к файлам, если панель была открыта,
 * иначе закрывает колонку; крестик закрывает всё и сбрасывает поиск; тоггл
 * «О чате» из поиска возвращает к файлам; смена беседы/сущности сбрасывает поиск.
 */
afterEach(cleanup);

/** Контролируемый хост: `open` живёт снаружи, как `panelOpen` в карточках. */
function useControlledHost(initialOpen = false, initialKey = 'conv-1') {
  const [open, setOpen] = useState(initialOpen);
  const [resetKey, setResetKey] = useState(initialKey);
  const panel = useChatPanelView({ open, onOpenChange: setOpen, resetKey });
  return { ...panel, setOpen, setResetKey };
}

describe('useChatPanelView — панель «О чате» и поиск (#1846)', () => {
  it('лупа открывает standalone-поиск, «назад» закрывает колонку', () => {
    const { result } = renderHook(() => useControlledHost(false));
    expect(result.current.visible).toBe(false);
    expect(result.current.view).toBe('files');

    act(() => result.current.openSearch());
    expect(result.current.view).toBe('search');
    expect(result.current.visible).toBe(true);
    expect(result.current.open).toBe(false);

    act(() => result.current.backFromSearch());
    expect(result.current.view).toBe('files');
    expect(result.current.visible).toBe(false);
  });

  it('поиск поверх открытой «О чате»: «назад» возвращает к файлам, не закрывая колонку', () => {
    const { result } = renderHook(() => useControlledHost(true));
    expect(result.current.visible).toBe(true);

    act(() => result.current.openSearch());
    expect(result.current.view).toBe('search');
    expect(result.current.visible).toBe(true);

    act(() => result.current.backFromSearch());
    expect(result.current.view).toBe('files');
    expect(result.current.visible).toBe(true);
  });

  it('крестик закрывает колонку и сбрасывает поиск из любого вида', () => {
    const standalone = renderHook(() => useControlledHost(false));
    act(() => standalone.result.current.openSearch());
    act(() => standalone.result.current.close());
    expect(standalone.result.current.view).toBe('files');
    expect(standalone.result.current.visible).toBe(false);

    const overFiles = renderHook(() => useControlledHost(true));
    act(() => overFiles.result.current.openSearch());
    act(() => overFiles.result.current.close());
    expect(overFiles.result.current.view).toBe('files');
    expect(overFiles.result.current.visible).toBe(false);
  });

  it('тоггл «О чате» из поиска возвращает к файлам (в том числе из standalone-поиска)', () => {
    // поиск поверх открытой панели — тоггл возвращает к файлам, панель остаётся открытой
    const overFiles = renderHook(() => useControlledHost(true));
    act(() => overFiles.result.current.openSearch());
    act(() => overFiles.result.current.toggle());
    expect(overFiles.result.current.view).toBe('files');
    expect(overFiles.result.current.visible).toBe(true);

    // standalone-поиск — тоггл открывает «О чате»
    const standalone = renderHook(() => useControlledHost(false));
    act(() => standalone.result.current.openSearch());
    act(() => standalone.result.current.toggle());
    expect(standalone.result.current.view).toBe('files');
    expect(standalone.result.current.visible).toBe(true);

    // обычный тоггл из файлов закрывает панель
    act(() => standalone.result.current.toggle());
    expect(standalone.result.current.visible).toBe(false);
  });

  it('смена беседы/сущности сбрасывает поиск, базовое состояние панели сохраняется', () => {
    const { result } = renderHook(() => useControlledHost(true, 'conv-1'));
    act(() => result.current.openSearch());
    expect(result.current.view).toBe('search');

    act(() => result.current.setResetKey('conv-2'));
    expect(result.current.view).toBe('files');
    expect(result.current.visible).toBe(true);
    expect(result.current.open).toBe(true);
  });

  it('useChatSidePanel хранит локальное базовое состояние и сбрасывает поиск по resetKey', () => {
    const { result, rerender } = renderHook(
      (props: { resetKey: string }) => useChatSidePanel(props.resetKey),
      { initialProps: { resetKey: 'e-1' } },
    );
    act(() => result.current.toggle());
    act(() => result.current.openSearch());
    expect(result.current.view).toBe('search');
    expect(result.current.open).toBe(true);

    rerender({ resetKey: 'e-2' });
    expect(result.current.view).toBe('files');
    expect(result.current.open).toBe(true);

    act(() => result.current.toggle());
    expect(result.current.visible).toBe(false);
  });

  it('close() при уже закрытой базовой панели не вызывает onOpenChange(false)', () => {
    const onOpenChange = vi.fn();
    const { result } = renderHook(() =>
      useChatPanelView({ open: false, onOpenChange, resetKey: 'conv-1' }),
    );
    act(() => result.current.openSearch());
    act(() => result.current.close());
    expect(result.current.view).toBe('files');
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it('openSearchForKey открывает поиск под новый resetKey без сброса при смене ключа', () => {
    const { result } = renderHook(() => useControlledHost(false, 'conv-1'));
    act(() => {
      result.current.openSearchForKey('conv-2');
      result.current.setResetKey('conv-2');
    });
    expect(result.current.view).toBe('search');
    expect(result.current.visible).toBe(true);

    // Обычная смена ключа без openSearchForKey сбрасывает поиск, и возврат его не воскрешает.
    act(() => result.current.setResetKey('conv-3'));
    expect(result.current.view).toBe('files');
    act(() => result.current.setResetKey('conv-2'));
    expect(result.current.view).toBe('files');
  });
});
