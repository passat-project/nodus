import type {
  NotificationCustomSound,
  NotificationSettings,
  NotificationSoundPreset,
} from '@nodus/contracts';

import { useAuthStore } from '../auth-store.js';
import { isDesktopShell } from '../desktop/desktop-bridge-global.js';
import {
  ensureRunningAudioContext,
  installNotificationSoundUnlock,
  playPresetTone,
  playUrgentTone,
  resetSharedAudioContext,
} from './notification-sound-presets.js';

export { installNotificationSoundUnlock };

/**
 * Единый движок звуков всплывающих уведомлений Nodus (#2017).
 *
 * Реализует проверенные практики мессенджеров (Element, Telegram Web, Discourse, Mattermost):
 * - троттлинг: 3 с для обычных уведомлений, 1 с для срочных (независимые дорожки,
 *   чтобы обычный пуш не глушил прилетевшее «Важное»);
 * - защита от «отложенного залпа» при блокировке автоплея: `resume()` с таймаутом 400 мс,
 *   при неудаче звук молча отбрасывается и окно паузы откатывается;
 * - дедупликация между вкладками браузера через `BroadcastChannel` + `localStorage`;
 * - предзагрузка и кэширование серверного кастомного аудио в памяти по `version`;
 * - полный сброс состояния и кэша при смене пользователя (AUD-005).
 */

/** Пауза между обычными звуками уведомлений (паттерн Discourse Chat). */
export const NORMAL_SOUND_THROTTLE_MS = 3_000;
/** Пауза между срочными звуками уведомлений (паттерн Element/Telegram). */
export const URGENT_SOUND_THROTTLE_MS = 1_000;
/** Окно дедупликации одного уведомления между вкладками браузера. */
const DEDUP_WINDOW_MS = 5_000;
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
  customVersion: string | null;
  customBytes: ArrayBuffer | null;
  customBuffer: AudioBuffer | null;
  customLoadPromise: Promise<ArrayBuffer | null> | null;
  customAbort: AbortController | null;
  lastPlayedNormalMs: number;
  lastPlayedUrgentMs: number;
  activeCustomSource: AudioBufferSourceNode | null;
  seenDedupKeys: Map<string, number>;
  /** Номер сессии: защищает от записи кэша из отменённой загрузки после перелогина. */
  sessionEpoch: number;
}

const state: SoundRuntimeState = {
  soundEnabled: true,
  soundPreset: 'nodus',
  customSound: null,
  customVersion: null,
  customBytes: null,
  customBuffer: null,
  customLoadPromise: null,
  customAbort: null,
  lastPlayedNormalMs: 0,
  lastPlayedUrgentMs: 0,
  activeCustomSource: null,
  seenDedupKeys: new Map(),
  sessionEpoch: 0,
};

let broadcastChannel: BroadcastChannel | null = null;

function ensureBroadcastChannel(): BroadcastChannel | null {
  if (broadcastChannel || typeof BroadcastChannel === 'undefined') return broadcastChannel;
  try {
    broadcastChannel = new BroadcastChannel(BROADCAST_CHANNEL_NAME);
    broadcastChannel.onmessage = (event: MessageEvent<{ key?: unknown; at?: unknown }>) => {
      if (typeof event.data?.key === 'string') {
        state.seenDedupKeys.set(event.data.key, Date.now());
      }
    };
  } catch {
    broadcastChannel = null;
  }
  return broadcastChannel;
}

/** Проверяет и захватывает ключ уведомления, чтобы 2+ вкладки браузера не играли звук хором. */
function claimDedupKey(key: string | undefined, now: number): boolean {
  if (!key) return true;
  for (const [k, ts] of state.seenDedupKeys) {
    if (now - ts > DEDUP_WINDOW_MS) state.seenDedupKeys.delete(k);
  }
  if (state.seenDedupKeys.has(key)) return false;

  // В десктоп-оболочке окно портала одно — межвкладочная синхронизация не нужна.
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
    ensureBroadcastChannel()?.postMessage({ key, at: now });
  }

  state.seenDedupKeys.set(key, now);
  return true;
}

/** Авторизованно загружает бинарник серверного аудио с одним прозрачным refresh при 401. */
async function fetchCustomSoundBytes(signal: AbortSignal): Promise<ArrayBuffer | null> {
  const actorId = useAuthStore.getState().user?.id ?? null;
  const doFetch = () => {
    const token = useAuthStore.getState().accessToken;
    const headers: Record<string, string> = token ? { authorization: `Bearer ${token}` } : {};
    return fetch('/api/v1/notifications/custom-sound', {
      method: 'GET',
      headers,
      credentials: 'same-origin',
      signal,
    });
  };
  let response = await doFetch();
  if (response.status === 401) {
    const refreshed = await useAuthStore.getState().tryRefresh();
    if (refreshed && (useAuthStore.getState().user?.id ?? null) === actorId) {
      response = await doFetch();
    }
  }
  if (!response.ok) return null;
  return response.arrayBuffer();
}

/** Загружает байты серверного кастомного аудио один раз на `version` (с дедупликацией промиса). */
function loadCustomSoundBytes(version: string): Promise<ArrayBuffer | null> {
  if (state.customVersion === version && state.customBytes) {
    return Promise.resolve(state.customBytes);
  }
  if (state.customVersion === version && state.customLoadPromise) {
    return state.customLoadPromise;
  }

  state.customAbort?.abort();
  const abort = new AbortController();
  const epoch = state.sessionEpoch;
  state.customAbort = abort;
  state.customVersion = version;
  state.customBytes = null;
  state.customBuffer = null;

  const promise = fetchCustomSoundBytes(abort.signal)
    .then((bytes) => {
      if (!bytes || state.sessionEpoch !== epoch || state.customVersion !== version) return null;
      state.customBytes = bytes;
      return bytes;
    })
    .catch(() => null)
    .finally(() => {
      if (state.customLoadPromise === promise) state.customLoadPromise = null;
    });

  state.customLoadPromise = promise;
  return promise;
}

/** Синхронизирует клиентский аудио-движок с серверными настройками пользователя. */
export function syncNotificationSoundSettings(
  settings: Pick<NotificationSettings, 'soundEnabled' | 'soundPreset' | 'customSound'>,
): void {
  state.soundEnabled = settings.soundEnabled ?? true;
  state.soundPreset = settings.soundPreset ?? 'nodus';
  state.customSound = settings.customSound ?? null;

  if (!state.customSound) {
    state.customAbort?.abort();
    Object.assign(state, {
      customAbort: null,
      customVersion: null,
      customBytes: null,
      customBuffer: null,
      customLoadPromise: null,
    });
    return;
  }

  // Лениво предзагружаем аудио, чтобы к первому пушу воспроизведение было мгновенным.
  if (state.customVersion !== state.customSound.version) {
    void loadCustomSoundBytes(state.customSound.version);
  }
}

/** Проверяет, активно ли серверное переопределение звука для данного уровня срочности. */
function shouldUseCustomSound(urgent: boolean): NotificationCustomSound | null {
  const custom = state.customSound;
  if (!custom) return null;
  return custom.scope === 'all' || (custom.scope === 'urgent' && urgent) ? custom : null;
}

/** Проигрывает декодированный буфер серверного аудио через `GainNode` с заданной громкостью. */
async function playCustomAudio(
  ctx: AudioContext,
  custom: NotificationCustomSound,
): Promise<boolean> {
  // Не накладываем второй длинный клип поверх уже звучащего.
  if (state.activeCustomSource) return true;

  let buffer = state.customVersion === custom.version ? state.customBuffer : null;
  if (!buffer) {
    const bytes = await loadCustomSoundBytes(custom.version);
    if (!bytes) return false;
    try {
      // `decodeAudioData` detach-ит переданный ArrayBuffer — всегда копируем через `.slice(0)`.
      buffer = await ctx.decodeAudioData(bytes.slice(0));
      if (state.customVersion === custom.version) {
        state.customBuffer = buffer;
      }
    } catch {
      return false;
    }
  }

  const source = ctx.createBufferSource();
  const gainNode = ctx.createGain();
  source.buffer = buffer;
  gainNode.gain.value = Math.min(1, Math.max(0.1, custom.volume));
  source.connect(gainNode);
  gainNode.connect(ctx.destination);
  state.activeCustomSource = source;
  source.onended = () => {
    if (state.activeCustomSource === source) state.activeCustomSource = null;
    source.disconnect();
    gainNode.disconnect();
  };
  source.start(0);
  return true;
}

/**
 * Проигрывает звук для появившегося всплывающего уведомления (попапа или тоста).
 * Тихо возвращает `false`, если звук выключен, подавлен паузой/дедупом или заблокирован браузером.
 */
export async function playNotificationSound(
  options: PlayNotificationSoundOptions = {},
): Promise<boolean> {
  if (!state.soundEnabled) return false;
  const urgent = options.urgent === true;
  const now = Date.now();
  const throttleMs = urgent ? URGENT_SOUND_THROTTLE_MS : NORMAL_SOUND_THROTTLE_MS;
  const prevPlayed = urgent ? state.lastPlayedUrgentMs : state.lastPlayedNormalMs;

  if (now - prevPlayed < throttleMs) return false;
  if (!claimDedupKey(options.dedupKey, now)) return false;

  // Захватываем окно паузы ДО `await`, чтобы параллельные вызовы не проскочили оба.
  if (urgent) state.lastPlayedUrgentMs = now;
  else state.lastPlayedNormalMs = now;

  const ctx = await ensureRunningAudioContext();
  if (!ctx) {
    // Автоплей заблокировал звук — возвращаем окно паузы обратно (урок Discourse).
    if (urgent) state.lastPlayedUrgentMs = prevPlayed;
    else state.lastPlayedNormalMs = prevPlayed;
    if (options.dedupKey) state.seenDedupKeys.delete(options.dedupKey);
    return false;
  }

  const custom = shouldUseCustomSound(urgent);
  if (custom) {
    const played = await playCustomAudio(ctx, custom);
    if (played) return true;
  }

  if (urgent) playUrgentTone(ctx);
  else playPresetTone(ctx, state.soundPreset);
  return true;
}

/**
 * Предпросмотр мелодии в меню настроек: игнорирует `soundEnabled` и паузу.
 * Для срочного (`urgent: true`) играет актуальный активный звук срочного
 * (включая серверный `customSound`, если он назначен текущему пользователю).
 */
export async function previewNotificationSound(
  preset: NotificationSoundPreset,
  options?: { urgent?: boolean },
): Promise<boolean> {
  const ctx = await ensureRunningAudioContext();
  if (!ctx) return false;
  const urgent = options?.urgent === true;
  const custom = shouldUseCustomSound(urgent);
  if (custom) {
    if (state.activeCustomSource) {
      try {
        state.activeCustomSource.stop();
      } catch {
        // уже завершён
      }
      state.activeCustomSource = null;
    }
    const played = await playCustomAudio(ctx, custom);
    if (played) return true;
  }
  if (urgent) playUrgentTone(ctx);
  else playPresetTone(ctx, preset);
  return true;
}

/** Полный сброс состояния, кэша кастомного звука и дедупликации при смене пользователя (AUD-005). */
export function resetNotificationSoundSession(): void {
  state.customAbort?.abort();
  if (state.activeCustomSource) {
    try {
      state.activeCustomSource.stop();
    } catch {
      // уже остановлен
    }
  }
  state.seenDedupKeys.clear();
  resetSharedAudioContext();
  Object.assign(state, {
    sessionEpoch: state.sessionEpoch + 1,
    soundEnabled: true,
    soundPreset: 'nodus' as NotificationSoundPreset,
    customSound: null,
    customVersion: null,
    customBytes: null,
    customBuffer: null,
    customLoadPromise: null,
    customAbort: null,
    lastPlayedNormalMs: 0,
    lastPlayedUrgentMs: 0,
    activeCustomSource: null,
  });
}
