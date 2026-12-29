// @vitest-environment jsdom
import { Activity } from 'react';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { registerMountedTabsChecker, TabContextProvider } from '../../lib/tab-context.js';
import { clearAllTabDirtyAndDispose, isTabDirty } from '../../lib/tab-dirty-registry.js';
import { registerActiveTabIdSource } from '../../lib/tab-scoped-store.js';

const engineMocks = {
  start: vi.fn(),
  pause: vi.fn(),
  discard: vi.fn(),
  finish: vi.fn(),
};

vi.mock('./voice-recorder-engine.js', () => ({
  VoiceRecorderEngine: class {
    start = engineMocks.start;
    pause = engineMocks.pause;
    discard = engineMocks.discard;
    finish = engineMocks.finish;
  },
}));

import { useVoiceRecorder, type UseVoiceRecorderResult } from './use-voice-recorder.js';

let latestRecorder: UseVoiceRecorderResult | null = null;
let currentActiveTabId: string | null = 't1';
const activeListeners = new Set<() => void>();

function setActiveTab(next: string | null): void {
  currentActiveTabId = next;
  for (const fn of [...activeListeners]) fn();
}

function RecorderProbe({ resetKey }: { resetKey: string }) {
  latestRecorder = useVoiceRecorder(resetKey);
  return <div data-mode={latestRecorder.mode} />;
}

let unsubActive: (() => void) | null = null;

beforeEach(() => {
  vi.clearAllMocks();
  latestRecorder = null;
  currentActiveTabId = 't1';
  (window as unknown as Record<string, unknown>).nodusDesktop = {
    shellVersion: '1.0.22',
    platform: 'windows',
  };
  registerMountedTabsChecker((id) => id === 't1' || id === 't2');
  unsubActive = registerActiveTabIdSource({
    getActiveTabId: () => currentActiveTabId,
    subscribe: (fn) => {
      activeListeners.add(fn);
      return () => activeListeners.delete(fn);
    },
  });
  engineMocks.start.mockResolvedValue(undefined);
  engineMocks.pause.mockResolvedValue({
    blob: new Blob(['a'], { type: 'audio/webm' }),
    url: 'blob:voice-1',
    durationMs: 2400,
    mimeType: 'audio/webm',
    waveform: [0.5],
  });
});

afterEach(() => {
  cleanup();
  unsubActive?.();
  registerMountedTabsChecker(null);
  delete (window as unknown as Record<string, unknown>).nodusDesktop;
  clearAllTabDirtyAndDispose();
});

describe('useVoiceRecorder под React <Activity> (#1992)', () => {
  it('ставит активную запись на паузу при скрытии вкладки в <Activity> и сбрасывает при реальном unmount в активной вкладке', async () => {
    const renderTree = (activeTab: 't1' | 't2', showComposer = true) => (
      <Activity mode={activeTab === 't1' ? 'visible' : 'hidden'}>
        <TabContextProvider tabId="t1" isActive={activeTab === 't1'}>
          {showComposer ? <RecorderProbe resetKey="conv-1" /> : null}
        </TabContextProvider>
      </Activity>
    );

    const { rerender } = render(renderTree('t1'));
    await act(async () => {
      await latestRecorder!.start();
    });
    expect(latestRecorder!.mode).toBe('recording');

    // Переключаем вкладку на t2 (сначала активной становится t2, затем t1 уходит в Activity hidden).
    await act(async () => {
      setActiveTab('t2');
      rerender(renderTree('t2'));
    });

    await waitFor(() => {
      expect(engineMocks.pause).toHaveBeenCalledTimes(1);
    });
    expect(engineMocks.discard).toHaveBeenCalledTimes(1); // только старт-очистка в start()
    expect(isTabDirty('t1')).toBe(true);

    // Возвращаемся на t1 и реально размонтируем композер (переход /chat -> /tasks внутри активной t1).
    await act(async () => {
      setActiveTab('t1');
      rerender(renderTree('t1', true));
    });
    await act(async () => {
      rerender(renderTree('t1', false));
    });

    expect(engineMocks.discard).toHaveBeenCalledTimes(2);
    expect(isTabDirty('t1')).toBe(false);
  });
});
