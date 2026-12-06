import { describe, expect, it, vi } from 'vitest';

import {
  isAssistantBridgeReady,
  openAssistantWithQueryViaBridge,
  registerAssistantBridge,
} from './assistant-bridge.js';

describe('мост открытия ИИ-ассистента (#1253)', () => {
  it('до регистрации возвращает false, после регистрации вызывает обработчик и корректно отписывается', () => {
    expect(isAssistantBridgeReady()).toBe(false);
    expect(openAssistantWithQueryViaBridge('тест')).toBe(false);

    const handler = vi.fn();
    const unregister = registerAssistantBridge(handler);
    expect(isAssistantBridgeReady()).toBe(true);
    expect(openAssistantWithQueryViaBridge('Помоги по сваям')).toBe(true);
    expect(handler).toHaveBeenCalledWith('Помоги по сваям');

    unregister();
    expect(isAssistantBridgeReady()).toBe(false);
    expect(openAssistantWithQueryViaBridge('ещё раз')).toBe(false);
  });
});
