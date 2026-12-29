import type { NotificationCustomSound } from '@nodus/contracts';

import { useAuthStore } from '../auth-store.js';

/**
 * Загрузка, кэширование и безопасное воспроизведение серверного кастомного
 * аудио уведомлений (#2017): таймаут 4 с, один прозрачный refresh при 401,
 * permanent negative cache на 404, 30-секундный retry cooldown при временном
 * сбое и защита от гонок смены сессии (`sessionEpoch`).
 */

const CUSTOM_SOUND_FETCH_TIMEOUT_MS = 4_000;
const CUSTOM_SOUND_RETRY_COOLDOWN_MS = 30_000;

interface CustomAudioState {
  version: string | null;
  bytes: ArrayBuffer | null;
  buffer: AudioBuffer | null;
  loadPromise: Promise<ArrayBuffer | null> | null;
  abort: AbortController | null;
  permanentFailVersion: string | null;
  retryAfterMs: number;
  activeSource: AudioBufferSourceNode | null;
}

const cache: CustomAudioState = {
  version: null,
  bytes: null,
  buffer: null,
  loadPromise: null,
  abort: null,
  permanentFailVersion: null,
  retryAfterMs: 0,
  activeSource: null,
};

type FetchCustomResult =
  { status: 'ok'; bytes: ArrayBuffer } | { status: 'not_found' } | { status: 'transient_error' };

async function fetchCustomSoundBytes(parentSignal: AbortSignal): Promise<FetchCustomResult> {
  const actorId = useAuthStore.getState().user?.id ?? null;
  const timeoutCtrl = new AbortController();
  const onParentAbort = () => timeoutCtrl.abort();
  parentSignal.addEventListener('abort', onParentAbort, { once: true });
  const timer = setTimeout(() => timeoutCtrl.abort(), CUSTOM_SOUND_FETCH_TIMEOUT_MS);

  try {
    const doFetch = () => {
      const token = useAuthStore.getState().accessToken;
      const headers: Record<string, string> = token ? { authorization: `Bearer ${token}` } : {};
      return fetch('/api/v1/notifications/custom-sound', {
        method: 'GET',
        headers,
        credentials: 'same-origin',
        signal: timeoutCtrl.signal,
      });
    };
    let response = await doFetch();
    if (response.status === 401) {
      const refreshed = await useAuthStore.getState().tryRefresh();
      if (refreshed && (useAuthStore.getState().user?.id ?? null) === actorId) {
        response = await doFetch();
      }
    }
    if (response.status === 404) return { status: 'not_found' };
    if (!response.ok) return { status: 'transient_error' };
    return { status: 'ok', bytes: await response.arrayBuffer() };
  } catch {
    return { status: 'transient_error' };
  } finally {
    clearTimeout(timer);
    parentSignal.removeEventListener('abort', onParentAbort);
  }
}

/** Загружает байты серверного аудио один раз на `version` с negative cache и retry cooldown. */
export function loadCustomSoundBytes(
  version: string,
  getSessionEpoch: () => number,
): Promise<ArrayBuffer | null> {
  if (cache.version === version && cache.bytes) return Promise.resolve(cache.bytes);
  if (cache.permanentFailVersion === version) return Promise.resolve(null);
  if (cache.version === version && cache.loadPromise) return cache.loadPromise;
  if (cache.version === version && Date.now() < cache.retryAfterMs) return Promise.resolve(null);

  cache.abort?.abort();
  const abort = new AbortController();
  const epoch = getSessionEpoch();
  cache.abort = abort;
  cache.version = version;
  cache.bytes = null;
  cache.buffer = null;

  const promise = fetchCustomSoundBytes(abort.signal)
    .then((result) => {
      if (getSessionEpoch() !== epoch || cache.version !== version) return null;
      if (result.status === 'ok') {
        cache.bytes = result.bytes;
        cache.retryAfterMs = 0;
        return result.bytes;
      }
      if (result.status === 'not_found') {
        cache.permanentFailVersion = version;
        return null;
      }
      cache.retryAfterMs = Date.now() + CUSTOM_SOUND_RETRY_COOLDOWN_MS;
      return null;
    })
    .finally(() => {
      if (cache.loadPromise === promise) cache.loadPromise = null;
    });

  cache.loadPromise = promise;
  return promise;
}

/** Останавливает текущее воспроизведение кастомного клипа (например, при повторном превью). */
export function stopActiveCustomAudio(): void {
  if (!cache.activeSource) return;
  try {
    cache.activeSource.stop();
  } catch {
    // уже завершён
  }
  cache.activeSource = null;
}

/** Полностью очищает кэш байтов, декодированный буфер и отменяет активную загрузку. */
export function clearCustomAudioCache(): void {
  cache.abort?.abort();
  stopActiveCustomAudio();
  Object.assign(cache, {
    version: null,
    bytes: null,
    buffer: null,
    loadPromise: null,
    abort: null,
    permanentFailVersion: null,
    retryAfterMs: 0,
  });
}

/** Предзагружает аудио при смене `version` (сброс negative cache для новой версии). */
export function prefetchCustomAudioVersion(version: string, getSessionEpoch: () => number): void {
  if (cache.version === version) return;
  cache.permanentFailVersion = null;
  cache.retryAfterMs = 0;
  void loadCustomSoundBytes(version, getSessionEpoch);
}

/** Проигрывает декодированный буфер серверного аудио через `GainNode` с защитой от гонок. */
export async function playCustomAudio(
  ctx: AudioContext,
  custom: NotificationCustomSound,
  epoch: number,
  getSessionEpoch: () => number,
): Promise<boolean> {
  if (cache.activeSource) return true;

  let buffer = cache.version === custom.version ? cache.buffer : null;
  if (!buffer) {
    const bytes = await loadCustomSoundBytes(custom.version, getSessionEpoch);
    if (!bytes || getSessionEpoch() !== epoch || ctx.state !== 'running') return false;
    try {
      buffer = await ctx.decodeAudioData(bytes.slice(0));
      if (getSessionEpoch() !== epoch || ctx.state !== 'running') return false;
      if (cache.version === custom.version) cache.buffer = buffer;
    } catch {
      return false;
    }
  }

  if (getSessionEpoch() !== epoch || ctx.state !== 'running') return false;
  if (cache.activeSource) return true;

  let source: AudioBufferSourceNode | null = null;
  let gainNode: GainNode | null = null;
  try {
    source = ctx.createBufferSource();
    gainNode = ctx.createGain();
    source.buffer = buffer;
    gainNode.gain.value = Math.min(1, Math.max(0.1, custom.volume));
    source.connect(gainNode);
    gainNode.connect(ctx.destination);
    cache.activeSource = source;
    const activeSource = source;
    const activeGain = gainNode;
    source.onended = () => {
      if (cache.activeSource === activeSource) cache.activeSource = null;
      activeSource.disconnect();
      activeGain.disconnect();
    };
    source.start(0);
    return true;
  } catch {
    if (cache.activeSource === source) cache.activeSource = null;
    try {
      source?.disconnect();
      gainNode?.disconnect();
    } catch {
      // ignore cleanup error
    }
    return false;
  }
}
