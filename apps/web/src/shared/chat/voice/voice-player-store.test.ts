// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { resetSessionState } from '../../session-reset.js';
import {
  resetVoiceAudioForTests,
  useVoicePlayerStore,
  type VoiceTrack,
} from './voice-player-store.js';

class FakeAudio {
  src = '';
  preload = '';
  currentTime = 0;
  duration = 30;
  playbackRate = 1;
  private listeners = new Map<string, Set<() => void>>();

  addEventListener(type: string, cb: () => void, opts?: { once?: boolean }) {
    const wrapped = opts?.once
      ? () => {
          this.removeEventListener(type, wrapped);
          cb();
        }
      : cb;
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(wrapped);
  }

  removeEventListener(type: string, cb: () => void) {
    this.listeners.get(type)?.delete(cb);
  }

  emit(type: string) {
    for (const cb of [...(this.listeners.get(type) ?? [])]) cb();
  }

  play = vi.fn(async () => {
    this.emit('playing');
  });

  pause = vi.fn(() => {
    this.emit('pause');
  });

  removeAttribute = vi.fn();
  load = vi.fn();
}

const TRACK_1: VoiceTrack = {
  messageId: 'msg-1',
  attachmentId: 'att-1',
  conversationId: 'conv-1',
  threadRootId: null,
  authorName: 'Иван Петров',
  url: '/api/v1/files/f1/content',
  durationMs: 30_000,
  waveform: [10, 40, 80],
};

const TRACK_2: VoiceTrack = {
  messageId: 'msg-2',
  attachmentId: 'att-2',
  conversationId: 'conv-1',
  threadRootId: null,
  authorName: 'Мария Сидорова',
  url: '/api/v1/files/f2/content',
  durationMs: 20_000,
  waveform: [20, 60, 30],
};

describe('useVoicePlayerStore (#1172)', () => {
  let fakeAudio: FakeAudio;

  beforeEach(() => {
    resetVoiceAudioForTests();
    fakeAudio = new FakeAudio();
    vi.stubGlobal(
      'Audio',
      vi.fn(function AudioMock() {
        return fakeAudio;
      }),
    );
    useVoicePlayerStore.getState().stop();
    useVoicePlayerStore.setState({ positions: {}, playbackRate: 1 });
  });

  afterEach(() => {
    useVoicePlayerStore.getState().stop();
    resetVoiceAudioForTests();
    vi.unstubAllGlobals();
  });

  it('играет одно голосовое за раз, сохраняет позицию при смене и переключает скорость', async () => {
    const onStart = vi.fn();
    useVoicePlayerStore.getState().toggle(TRACK_1, [TRACK_1, TRACK_2], onStart);
    await Promise.resolve();
    expect(useVoicePlayerStore.getState().active?.attachmentId).toBe('att-1');
    expect(useVoicePlayerStore.getState().playing).toBe(true);
    expect(onStart).toHaveBeenCalledWith(TRACK_1);

    // Перематываем трек 1 на 12 с и переключаемся на трек 2 — позиция 12 с сохраняется.
    useVoicePlayerStore.getState().seek('att-1', 12_000);
    expect(useVoicePlayerStore.getState().currentTimeMs).toBe(12_000);

    useVoicePlayerStore.getState().toggle(TRACK_2, [TRACK_1, TRACK_2], onStart);
    await Promise.resolve();
    expect(useVoicePlayerStore.getState().active?.attachmentId).toBe('att-2');
    expect(useVoicePlayerStore.getState().positions['att-1']).toBe(12_000);

    // Скорость циклится 1× → 1.5× → 2× → 1×.
    useVoicePlayerStore.getState().cycleSpeed();
    expect(useVoicePlayerStore.getState().playbackRate).toBe(1.5);
    useVoicePlayerStore.getState().cycleSpeed();
    expect(useVoicePlayerStore.getState().playbackRate).toBe(2);
    useVoicePlayerStore.getState().cycleSpeed();
    expect(useVoicePlayerStore.getState().playbackRate).toBe(1);
  });

  it('автоматически переходит к следующему голосовому по завершении текущего и останавливается при удалении', async () => {
    useVoicePlayerStore.getState().toggle(TRACK_1, [TRACK_1, TRACK_2]);
    await Promise.resolve();

    // Симулируем завершение первого трека — должен стартовать TRACK_2.
    fakeAudio.emit('ended');
    await Promise.resolve();
    expect(useVoicePlayerStore.getState().active?.attachmentId).toBe('att-2');

    // Завершение последнего трека в очереди закрывает мини-плеер и очищает позицию.
    fakeAudio.emit('ended');
    await Promise.resolve();
    expect(useVoicePlayerStore.getState().active).toBeNull();
    expect(useVoicePlayerStore.getState().queue).toEqual([]);
    expect(useVoicePlayerStore.getState().playing).toBe(false);
    expect(useVoicePlayerStore.getState().currentTimeMs).toBe(0);
    expect(useVoicePlayerStore.getState().durationMs).toBe(0);
    expect(useVoicePlayerStore.getState().positions['att-2']).toBeUndefined();

    // Повторный запуск очереди для проверки ручного переключения и удаления.
    useVoicePlayerStore.getState().toggle(TRACK_2, [TRACK_1, TRACK_2]);
    await Promise.resolve();

    // Ручное переключение назад/вперёд по очереди.
    useVoicePlayerStore.getState().playPrev();
    await Promise.resolve();
    expect(useVoicePlayerStore.getState().active?.attachmentId).toBe('att-1');
    useVoicePlayerStore.getState().playNext();
    await Promise.resolve();
    expect(useVoicePlayerStore.getState().active?.attachmentId).toBe('att-2');

    // Удаление активного сообщения останавливает плеер.
    useVoicePlayerStore.getState().stopIfMessage('msg-2');
    expect(useVoicePlayerStore.getState().active).toBeNull();
    expect(useVoicePlayerStore.getState().playing).toBe(false);
  });

  it('обрабатывает pause, loadedmetadata, timeupdate, error и seek для неактивного трека', async () => {
    useVoicePlayerStore.getState().toggle(TRACK_1, [TRACK_1]);
    await Promise.resolve();

    // Повторный toggle активного трека ставит его на паузу, ещё один — возобновляет.
    useVoicePlayerStore.getState().toggle(TRACK_1);
    expect(useVoicePlayerStore.getState().playing).toBe(false);
    useVoicePlayerStore.getState().toggle(TRACK_1);
    await Promise.resolve();
    expect(useVoicePlayerStore.getState().playing).toBe(true);

    // События аудио обновляют длительность, буферизацию и текущее время.
    fakeAudio.duration = 35;
    fakeAudio.emit('loadedmetadata');
    expect(useVoicePlayerStore.getState().durationMs).toBe(35_000);

    // Быстрая буферизация (<250 мс) не мигает спиннером, долгая включает loading.
    fakeAudio.emit('waiting');
    expect(useVoicePlayerStore.getState().loading).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 270));
    expect(useVoicePlayerStore.getState().loading).toBe(true);
    fakeAudio.emit('playing');
    expect(useVoicePlayerStore.getState().loading).toBe(false);

    fakeAudio.currentTime = 7.5;
    fakeAudio.emit('timeupdate');
    expect(useVoicePlayerStore.getState().currentTimeMs).toBe(7_500);

    // Перемотка неактивного трека сохраняет позицию без смены active.
    useVoicePlayerStore.getState().seek('att-2', 4_500);
    expect(useVoicePlayerStore.getState().positions['att-2']).toBe(4_500);
    expect(useVoicePlayerStore.getState().active?.attachmentId).toBe('att-1');

    // stopIfMessage для чужого сообщения не прерывает текущий трек.
    useVoicePlayerStore.getState().stopIfMessage('other-msg');
    expect(useVoicePlayerStore.getState().active?.attachmentId).toBe('att-1');

    // pause() ставит активный трек на паузу; ошибка аудио выставляет error-код.
    useVoicePlayerStore.getState().pause();
    expect(useVoicePlayerStore.getState().playing).toBe(false);
    fakeAudio.emit('error');
    expect(useVoicePlayerStore.getState().error).toBe('load_failed');
  });

  it('чистит очередь и позиции при удалении сообщения, исключении из беседы и смене сессии (security)', async () => {
    useVoicePlayerStore.getState().toggle(TRACK_1, [TRACK_1, TRACK_2]);
    await Promise.resolve();
    useVoicePlayerStore.getState().seek('att-2', 5_000);

    // Удаление следующего в очереди сообщения вычищает его из queue и positions, не прерывая active.
    useVoicePlayerStore.getState().stopIfMessage('msg-2');
    expect(useVoicePlayerStore.getState().active?.attachmentId).toBe('att-1');
    expect(useVoicePlayerStore.getState().queue).toHaveLength(1);
    expect(useVoicePlayerStore.getState().positions['att-2']).toBeUndefined();

    // Исключение из беседы останавливает активный трек этой беседы и чистит позиции.
    useVoicePlayerStore.getState().stopIfConversation('conv-1');
    expect(useVoicePlayerStore.getState().active).toBeNull();
    expect(useVoicePlayerStore.getState().queue).toEqual([]);

    // Сброс сессии (AUD-005): останавливает звук и очищает активный трек, очередь и позиции.
    useVoicePlayerStore.getState().toggle(TRACK_1, [TRACK_1, TRACK_2]);
    await Promise.resolve();
    useVoicePlayerStore.getState().seek('att-1', 9_000);
    resetSessionState();
    expect(useVoicePlayerStore.getState().active).toBeNull();
    expect(useVoicePlayerStore.getState().playing).toBe(false);
    expect(useVoicePlayerStore.getState().queue).toEqual([]);
    expect(useVoicePlayerStore.getState().positions).toEqual({});
  });
});
