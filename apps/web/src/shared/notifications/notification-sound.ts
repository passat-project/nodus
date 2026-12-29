import type {
  NotificationCustomSound,
  NotificationSettings,
  NotificationSoundPreset,
} from '@nodus/contracts';

import { isDesktopShell } from '../desktop/desktop-bridge-global.js';
import {
  clearCustomAudioCache,
  playCustomAudio,
  prefetchCustomAudioVersion,
  stopActiveCustomAudio,
} from './notification-sound-custom.js';
import {
  ensureRunningAudioContext,
  installNotificationSoundUnlock,
  playPresetTone,
  playUrgentTone,
  resetSharedAudioContext,
} from './notification-sound-presets.js';

export { installNotificationSoundUnlock };

/**
 * Единый движок звуков всплывающих уведомлений Nodus (#2017):
 * - пауза 3 с для обычных уведомлений, 1 с для срочных (независимые дорожки);
 * - защита от «отложенного залпа» при блокировке автоплея;
 * - дедупликация и синхронизация настроек между вкладками (`BroadcastChannel` + `localStorage`);
 * - делегирование загрузки/воспроизведения серверного аудио в `notification-sound-custom.ts`;
 * - защита от гонок смены сессии (`sessionEpoch`) и полный сброс при перелогине (AUD-005).
 */

export const NORMAL_SOUND_THROTTLE_MS = 3_000;
export const URGENT_SOUND_THROTTLE_MS = 1_000;
const DEDUP_WINDOW_MS = 5_000;
const MAX_DEDUP_KEYS = 200;
const BROADCAST_CHANNEL_NAME = 'nodus-notify-sound-v1';
const STORAGE_DEDUP_KEY = 'nodus:notify-sound:claim';

export interface PlayNotificationSoundOptions {
  /** Признак срочного («Важное») уведомления — отдельный акцент или серверный override. */
  urgent?: boolean;
  /** Идентификатор всплывающего уведомления для дедупликации между вкладками. */
  dedupKey?: string;
}

interface SoundRuntimeState {
  soundEnabled: boolean;
  soundPreset: NotificationSoundPreset;
  customSound: NotificationCustomSound | null;
  lastPlayedNormalMs: number;
  lastPlayedUrgentMs: number;
  seenDedupKeys: Map<string, number>;
  sessionEpoch: number;
}

const state: SoundRuntimeState = {
  soundEnabled: true,
  soundPreset: 'nodus',
  customSound: null,
  lastPlayedNormalMs: 0,
  lastPlayedUrgentMs: 0,
  seenDedupKeys: new Map(),
  sessionEpoch: 0,
};

let broadcastChannel: BroadcastChannel | null = null;
const getSessionEpoch = () => state.sessionEpoch;

/** Очищает устаревшие ключи дедупликации по TTL и ограничивает размер карты `MAX_DEDUP_KEYS`. */
function pruneDedupKeys(now: number): void {
  for (const [k, ts] of state.seenDedupKeys) {
    if (now - ts > DEDUP_WINDOW_MS) state.seenDedupKeys.delete(k);
  }
  while (state.seenDedupKeys.size > MAX_DEDUP_KEYS) {
    const oldest = state.seenDedupKeys.keys().next().value;
    if (oldest === undefined) break;
    state.seenDedupKeys.delete(oldest);
  }
}

function ensureBroadcastChannel(): BroadcastChannel | null {
  if (isDesktopShell() || typeof BroadcastChannel === 'undefined') return null;
  if (broadcastChannel) return broadcastChannel;
  try {
    broadcastChannel = new BroadcastChannel(BROADCAST_CHANNEL_NAME);
    broadcastChannel.onmessage = (
      event: MessageEvent<{
        type?: unknown;
        key?: unknown;
        soundEnabled?: unknown;
        soundPreset?: unknown;
      }>,
    ) => {
      const data = event.data;
      if (data?.type === 'settings') {
        if (typeof data.soundEnabled === 'boolean') state.soundEnabled = data.soundEnabled;
        if (
          data.soundPreset === 'nodus' ||
          data.soundPreset === 'knock' ||
          data.soundPreset === 'bamboo' ||
          data.soundPreset === 'glass'
        ) {
          state.soundPreset = data.soundPreset;
        }
        return;
      }
      if (typeof data?.key === 'string') {
        const now = Date.now();
        state.seenDedupKeys.set(data.key, now);
        pruneDedupKeys(now);
      }
    };
  } catch {
    broadcastChannel = null;
  }
  return broadcastChannel;
}

/** Рассылает изменение настроек звука другим открытым вкладкам браузера (без F5). */
export function broadcastNotificationSoundSettings(
  patch: Partial<Pick<NotificationSettings, 'soundEnabled' | 'soundPreset'>>,
): void {
  ensureBroadcastChannel()?.postMessage({ type: 'settings', ...patch });
}

/** Захватывает ключ уведомления, чтобы 2+ вкладки браузера не играли звук хором. */
function claimDedupKey(key: string | undefined, now: number): boolean {
  if (!key) return true;
  pruneDedupKeys(now);
  if (state.seenDedupKeys.has(key)) return false;

  if (!isDesktopShell()) {
    try {
      const raw = window.localStorage.getItem(STORAGE_DEDUP_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as { key?: string; at?: number };
        if (
          parsed.key === key &&
          typeof parsed.at === 'number' &&
          now - parsed.at < DEDUP_WINDOW_MS
        ) {
          state.seenDedupKeys.set(key, now);
          return false;
        }
      }
      window.localStorage.setItem(STORAGE_DEDUP_KEY, JSON.stringify({ key, at: now }));
    } catch {
      // Приватный режим / недоступный localStorage не блокируют звук.
    }
    ensureBroadcastChannel()?.postMessage({ type: 'claim', key, at: now });
  }

  state.seenDedupKeys.set(key, now);
  return true;
}

/** Синхронизирует клиентский аудио-движок с серверными настройками пользователя. */
export function syncNotificationSoundSettings(
  settings: Partial<Pick<NotificationSettings, 'soundEnabled' | 'soundPreset' | 'customSound'>>,
): void {
  ensureBroadcastChannel();
  if (settings.soundEnabled !== undefined) state.soundEnabled = settings.soundEnabled;
  if (settings.soundPreset !== undefined) state.soundPreset = settings.soundPreset;
  if (!('customSound' in settings)) return;

  state.customSound = settings.customSound ?? null;
  if (!state.customSound) {
    clearCustomAudioCache();
    return;
  }
  prefetchCustomAudioVersion(state.customSound.version, getSessionEpoch);
}

function shouldUseCustomSound(urgent: boolean): NotificationCustomSound | null {
  const custom = state.customSound;
  if (!custom) return null;
  return custom.scope === 'all' || (custom.scope === 'urgent' && urgent) ? custom : null;
}

/** Проигрывает звук для появившегося всплывающего уведомления (попапа или тоста). */
export async function playNotificationSound(
  options: PlayNotificationSoundOptions = {},
): Promise<boolean> {
  if (!state.soundEnabled) return false;
  const urgent = options.urgent === true;
  const now = Date.now();
  const epoch = state.sessionEpoch;
  const throttleMs = urgent ? URGENT_SOUND_THROTTLE_MS : NORMAL_SOUND_THROTTLE_MS;
  const prevPlayed = urgent ? state.lastPlayedUrgentMs : state.lastPlayedNormalMs;

  if (now - prevPlayed < throttleMs) return false;
  if (!claimDedupKey(options.dedupKey, now)) return false;

  if (urgent) state.lastPlayedUrgentMs = now;
  else state.lastPlayedNormalMs = now;

  const ctx = await ensureRunningAudioContext();
  if (!ctx || state.sessionEpoch !== epoch || !state.soundEnabled || ctx.state !== 'running') {
    if (state.sessionEpoch === epoch) {
      if (urgent) state.lastPlayedUrgentMs = prevPlayed;
      else state.lastPlayedNormalMs = prevPlayed;
      if (options.dedupKey) state.seenDedupKeys.delete(options.dedupKey);
    }
    return false;
  }

  const custom = shouldUseCustomSound(urgent);
  if (custom) {
    const played = await playCustomAudio(ctx, custom, epoch, getSessionEpoch);
    if (played) return true;
    if (state.sessionEpoch !== epoch || ctx.state !== 'running' || !state.soundEnabled) {
      return false;
    }
  }

  if (urgent) playUrgentTone(ctx);
  else playPresetTone(ctx, state.soundPreset);
  return true;
}

/**
 * Предпросмотр мелодии в меню настроек: игнорирует `soundEnabled` и паузу.
 * Обычные мелодии (`!urgent`) всегда проигрывают выбранный встроенный `preset`
 * (даже при `customSound.scope === 'all'`); для срочного (`urgent: true`)
 * воспроизводит активный звук срочного уведомления (включая серверный override).
 */
export async function previewNotificationSound(
  preset: NotificationSoundPreset,
  options?: { urgent?: boolean },
): Promise<boolean> {
  const epoch = state.sessionEpoch;
  const ctx = await ensureRunningAudioContext();
  if (!ctx || state.sessionEpoch !== epoch || ctx.state !== 'running') return false;
  const urgent = options?.urgent === true;
  const custom = urgent ? shouldUseCustomSound(true) : null;
  if (custom) {
    stopActiveCustomAudio();
    const played = await playCustomAudio(ctx, custom, epoch, getSessionEpoch);
    if (played) return true;
    if (state.sessionEpoch !== epoch || ctx.state !== 'running') return false;
  }
  if (urgent) playUrgentTone(ctx);
  else playPresetTone(ctx, preset);
  return true;
}

/** Полный сброс состояния, кэша кастомного звука и дедупликации при смене пользователя (AUD-005). */
export function resetNotificationSoundSession(): void {
  state.sessionEpoch += 1;
  clearCustomAudioCache();
  state.seenDedupKeys.clear();
  resetSharedAudioContext();
  Object.assign(state, {
    soundEnabled: true,
    soundPreset: 'nodus' as NotificationSoundPreset,
    customSound: null,
    lastPlayedNormalMs: 0,
    lastPlayedUrgentMs: 0,
  });
}
