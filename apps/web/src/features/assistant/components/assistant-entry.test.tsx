// @vitest-environment jsdom
import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  enabled: vi.fn(),
  focusComposerWhenFree: vi.fn(),
}));

vi.mock('../model/use-assistant-enabled.js', () => ({
  useAssistantEnabled: mocks.enabled,
}));
vi.mock('../../../shared/chat/composer-focus.js', () => ({
  focusComposerWhenFree: mocks.focusComposerWhenFree,
}));

import { useChatDrafts } from '../../../shared/chat/chat-drafts.js';
import {
  isAssistantBridgeReady,
  openAssistantWithQueryViaBridge,
} from '../../../shared/lib/assistant-bridge.js';
import { useAssistantStore } from '../model/assistant-store.js';
import { useAssistantHotkey } from './assistant-entry.js';

beforeEach(() => {
  mocks.enabled.mockReset();
  mocks.focusComposerWhenFree.mockReset();
  useAssistantStore.setState({ open: false });
  useChatDrafts.getState().setText('assistant', '');
});
afterEach(cleanup);

describe('useAssistantHotkey: регистрация моста assistant-bridge (#1253)', () => {
  it('при включённом ассистенте регистрирует мост, кладёт текст в черновик и открывает панель', () => {
    mocks.enabled.mockReturnValue(true);
    const { unmount } = renderHook(() => useAssistantHotkey());

    expect(isAssistantBridgeReady()).toBe(true);
    expect(openAssistantWithQueryViaBridge('  Расскажи про фундамент  ')).toBe(true);
    expect(useAssistantStore.getState().open).toBe(true);
    expect(useChatDrafts.getState().drafts.assistant?.text).toBe('Расскажи про фундамент');
    expect(mocks.focusComposerWhenFree).toHaveBeenCalledWith('assistant');

    unmount();
    expect(isAssistantBridgeReady()).toBe(false);
  });

  it('при выключенном ассистенте мост не регистрируется', () => {
    mocks.enabled.mockReturnValue(false);
    renderHook(() => useAssistantHotkey());
    expect(isAssistantBridgeReady()).toBe(false);
  });
});
