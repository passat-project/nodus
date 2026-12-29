// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fetchMock = vi.fn();
const isDesktopShellMock = vi.fn(() => false);

vi.mock('../desktop/desktop-bridge-global.js', () => ({
  isDesktopShell: () => isDesktopShellMock(),
}));

vi.mock('../auth-store.js', () => ({
  useAuthStore: {
    getState: () => ({
      accessToken: 'test-token',
      user: { id: 'u1' },
      tryRefresh: vi.fn(async () => false),
    }),
  },
}));

import {
  NORMAL_SOUND_THROTTLE_MS,
  URGENT_SOUND_THROTTLE_MS,
  playNotificationSound,
  previewNotificationSound,
  resetNotificationSoundSession,
  syncNotificationSoundSettings,
} from './notification-sound.js';

interface FakeAudioRig {
  oscillatorStarts: number;
  bufferSourceStarts: Array<{ gain: number }>;
  decodeCalls: number;
  state: AudioContextState;
  resume: ReturnType<typeof vi.fn>;
}

/** Создаёт детерминированный мок `AudioContext` для проверки синтеза и буферного аудио. */
function installAudioContextMock(initialState: AudioContextState = 'running'): FakeAudioRig {
  const rig: FakeAudioRig = {
    oscillatorStarts: 0,
    bufferSourceStarts: [],
    decodeCalls: 0,
    state: initialState,
    resume: vi.fn(async () => {
      rig.state = 'running';
    }),
  };

  class FakeAudioContext {
    currentTime = 0;
    destination = {};
    get state() {
      return rig.state;
    }
    resume = rig.resume;
    createOscillator() {
      return {
        type: 'sine' as OscillatorType,
        frequency: {
          setValueAtTime: vi.fn(),
          exponentialRampToValueAtTime: vi.fn(),
        },
        connect: vi.fn(),
        disconnect: vi.fn(),
        start: () => {
          rig.oscillatorStarts += 1;
        },
        stop: vi.fn(),
        onended: null as (() => void) | null,
      };
    }
    createGain() {
      const gainObj = {
        value: 1,
        setValueAtTime: vi.fn(),
        linearRampToValueAtTime: vi.fn(),
        exponentialRampToValueAtTime: vi.fn(),
      };
      return {
        gain: gainObj,
        connect: vi.fn(),
        disconnect: vi.fn(),
      };
    }
    createBufferSource() {
      let connectedGain = 1;
      return {
        buffer: null as AudioBuffer | null,
        connect(target: { gain?: { value: number } }) {
          if (target?.gain) connectedGain = target.gain.value;
        },
        disconnect: vi.fn(),
        start: () => {
          rig.bufferSourceStarts.push({ gain: connectedGain });
        },
        stop: vi.fn(),
        onended: null as (() => void) | null,
      };
    }
    async decodeAudioData() {
      rig.decodeCalls += 1;
      return { duration: 0.9 } as AudioBuffer;
    }
  }

  vi.stubGlobal('AudioContext', FakeAudioContext);
  return rig;
}

describe('notification-sound (#2017)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-30T10:00:00Z'));
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    isDesktopShellMock.mockReturnValue(false);
    window.localStorage.clear();
    resetNotificationSoundSession();
  });

  afterEach(() => {
    resetNotificationSoundSession();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('проигрывает обычный пресет, держит паузу 3 с и не глушит срочное обычным', async () => {
    const rig = installAudioContextMock('running');
    syncNotificationSoundSettings({ soundEnabled: true, soundPreset: 'nodus', customSound: null });

    await expect(playNotificationSound({ dedupKey: 'm1' })).resolves.toBe(true);
    expect(rig.oscillatorStarts).toBeGreaterThan(0);
    const afterFirst = rig.oscillatorStarts;

    // Второе обычное в пределах 3 с — подавлено паузой.
    vi.advanceTimersByTime(NORMAL_SOUND_THROTTLE_MS - 500);
    await expect(playNotificationSound({ dedupKey: 'm2' })).resolves.toBe(false);
    expect(rig.oscillatorStarts).toBe(afterFirst);

    // Срочное пробивает обычную паузу (независимая дорожка).
    await expect(playNotificationSound({ urgent: true, dedupKey: 'u1' })).resolves.toBe(true);
    expect(rig.oscillatorStarts).toBeGreaterThan(afterFirst);
    const afterUrgent = rig.oscillatorStarts;

    // Повторное срочное в пределах 1 с подавлено, после 1 с — снова звучит.
    vi.advanceTimersByTime(URGENT_SOUND_THROTTLE_MS - 200);
    await expect(playNotificationSound({ urgent: true, dedupKey: 'u2' })).resolves.toBe(false);
    vi.advanceTimersByTime(300);
    await expect(playNotificationSound({ urgent: true, dedupKey: 'u3' })).resolves.toBe(true);
    expect(rig.oscillatorStarts).toBeGreaterThan(afterUrgent);
  });

  it('молчит при soundEnabled=false, но предпросмотр в настройках звучит всегда', async () => {
    const rig = installAudioContextMock('running');
    syncNotificationSoundSettings({
      soundEnabled: false,
      soundPreset: 'bamboo',
      customSound: null,
    });

    await expect(playNotificationSound({ dedupKey: 'm1' })).resolves.toBe(false);
    expect(rig.oscillatorStarts).toBe(0);

    await expect(previewNotificationSound('bamboo')).resolves.toBe(true);
    await expect(previewNotificationSound('bamboo', { urgent: true })).resolves.toBe(true);
    expect(rig.oscillatorStarts).toBeGreaterThan(0);
  });

  it('для серверного customSound (scope=urgent) играет буфер на срочных и штатный пресет на обычных', async () => {
    const rig = installAudioContextMock('running');
    const mp3Bytes = new Uint8Array([0x49, 0x44, 0x33, 0x03]).buffer;
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      arrayBuffer: async () => mp3Bytes,
    });

    syncNotificationSoundSettings({
      soundEnabled: true,
      soundPreset: 'nodus',
      customSound: { scope: 'urgent', volume: 1, version: 'abc123456789' },
    });

    // Обычное сообщение — штатный синтез, не кастомный буфер.
    await expect(playNotificationSound({ urgent: false, dedupKey: 'n1' })).resolves.toBe(true);
    expect(rig.bufferSourceStarts).toHaveLength(0);
    expect(rig.oscillatorStarts).toBeGreaterThan(0);

    // Предпросмотр срочного в настройках воспроизводит активный кастомный буфер.
    await expect(previewNotificationSound('nodus', { urgent: true })).resolves.toBe(true);
    expect(rig.bufferSourceStarts).toHaveLength(1);
    expect(rig.decodeCalls).toBe(1);

    // Повторное реальное срочное уведомление переиспользует декодированный кэш.
    await expect(playNotificationSound({ urgent: true, dedupKey: 'u1' })).resolves.toBe(true);
    expect(rig.decodeCalls).toBe(1);
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/notifications/custom-sound',
      expect.objectContaining({ method: 'GET' }),
    );
  });

  it('дедуплицирует одинаковый dedupKey между вкладками и сбрасывает кэш при смене сессии', async () => {
    const rig = installAudioContextMock('running');
    syncNotificationSoundSettings({ soundEnabled: true, soundPreset: 'glass', customSound: null });

    await expect(playNotificationSound({ dedupKey: 'toast:1:0' })).resolves.toBe(true);
    vi.advanceTimersByTime(NORMAL_SOUND_THROTTLE_MS + 100);
    // Тот же dedupKey в окне 5 с — уже озвучен.
    await expect(playNotificationSound({ dedupKey: 'toast:1:0' })).resolves.toBe(false);

    const beforeReset = rig.oscillatorStarts;
    resetNotificationSoundSession();
    window.localStorage.clear();
    await expect(playNotificationSound({ dedupKey: 'toast:1:0' })).resolves.toBe(true);
    expect(rig.oscillatorStarts).toBeGreaterThan(beforeReset);
  });
});
