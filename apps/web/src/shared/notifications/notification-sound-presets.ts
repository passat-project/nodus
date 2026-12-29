import type { NotificationSoundPreset } from '@nodus/contracts';

import {
  ensureRunningAudioContext,
  getRoomBus,
  installNotificationSoundUnlock,
  resetSharedAudioContext,
  triggerClick,
  triggerFmVoice,
  triggerSparkSweep,
} from './notification-sound-audio.js';

export { ensureRunningAudioContext, installNotificationSoundUnlock, resetSharedAudioContext };

/**
 * Рецепты фирменных мелодий Nodus (#2017):
 * - `nodus` — тактильный клик коннектора + тёплый FM-импульс узла;
 * - `knock` — органический двойной деревянный стук в духе Slack Knock Brush;
 * - `bamboo` — полый резонансный поп-отклик (Apple Bamboo / Telegram);
 * - `glass` — кристальный FM-перезвон с воздушным стерео-хвостом;
 * - `urgent` — плотный двойной резонансный акцент для «Важных» сообщений с молнией.
 */

function playNodusSignature(ctx: AudioContext, t0: number): void {
  const bus = getRoomBus(ctx);
  triggerClick(ctx, bus, t0, { duration: 0.012, freq: 3100, q: 2.2, gain: 0.24 });
  triggerFmVoice(ctx, bus, t0, {
    freq: 740,
    endFreq: 698.46,
    pitchDecay: 0.035,
    duration: 0.14,
    gain: 0.26,
    modRatio: 2,
    modIndex: 0.85,
    modDecay: 0.04,
    wetSend: 0.35,
  });
  triggerClick(ctx, bus, t0 + 0.068, { duration: 0.01, freq: 4200, q: 3, gain: 0.14, wet: true });
  triggerFmVoice(ctx, bus, t0 + 0.068, {
    freq: 1046.5,
    duration: 0.26,
    gain: 0.25,
    modRatio: 2.76,
    modIndex: 0.65,
    modDecay: 0.055,
    wetSend: 0.55,
  });
  triggerFmVoice(ctx, bus, t0 + 0.072, {
    freq: 1567.98,
    duration: 0.22,
    gain: 0.09,
    modRatio: 2,
    modIndex: 0.3,
    modDecay: 0.04,
    wetSend: 0.65,
  });
}

function playKnockPreset(ctx: AudioContext, t0: number): void {
  const bus = getRoomBus(ctx);
  triggerClick(ctx, bus, t0, { duration: 0.014, freq: 1650, q: 3.4, gain: 0.42 });
  triggerFmVoice(ctx, bus, t0, {
    freq: 520,
    endFreq: 310,
    pitchDecay: 0.028,
    duration: 0.075,
    gain: 0.34,
    modRatio: 1.41,
    modIndex: 1.2,
    modDecay: 0.02,
    wetSend: 0.2,
  });
  triggerClick(ctx, bus, t0 + 0.082, {
    duration: 0.026,
    freq: 2450,
    q: 2.1,
    gain: 0.34,
    wet: true,
  });
  triggerFmVoice(ctx, bus, t0 + 0.082, {
    freq: 680,
    endFreq: 420,
    pitchDecay: 0.032,
    duration: 0.095,
    gain: 0.32,
    modRatio: 1.5,
    modIndex: 0.95,
    modDecay: 0.025,
    wetSend: 0.3,
  });
}

function playBambooPreset(ctx: AudioContext, t0: number): void {
  const bus = getRoomBus(ctx);
  triggerClick(ctx, bus, t0, { duration: 0.011, freq: 2100, q: 2.8, gain: 0.25 });
  triggerFmVoice(ctx, bus, t0, {
    freq: 1080,
    endFreq: 560,
    pitchDecay: 0.026,
    duration: 0.13,
    gain: 0.28,
    modRatio: 2,
    modIndex: 0.7,
    modDecay: 0.03,
    wetSend: 0.3,
  });
  triggerFmVoice(ctx, bus, t0 + 0.055, {
    freq: 640,
    endFreq: 960,
    pitchDecay: 0.05,
    duration: 0.16,
    gain: 0.22,
    modRatio: 1.5,
    modIndex: 0.45,
    modDecay: 0.04,
    wetSend: 0.45,
  });
}

function playGlassPreset(ctx: AudioContext, t0: number): void {
  const bus = getRoomBus(ctx);
  triggerClick(ctx, bus, t0, { duration: 0.008, freq: 5200, q: 3.5, gain: 0.16, wet: true });
  triggerFmVoice(ctx, bus, t0, {
    freq: 1318.51,
    duration: 0.32,
    gain: 0.21,
    modRatio: 2.756,
    modIndex: 1.05,
    modDecay: 0.065,
    wetSend: 0.7,
  });
  triggerFmVoice(ctx, bus, t0 + 0.045, {
    freq: 1760,
    duration: 0.3,
    gain: 0.16,
    modRatio: 2.756,
    modIndex: 0.85,
    modDecay: 0.055,
    wetSend: 0.8,
  });
}

/** Проигрывает выбранную встроенную мелодию обычного уведомления. */
export function playPresetTone(ctx: AudioContext, preset: NotificationSoundPreset): void {
  const t0 = ctx.currentTime + 0.005;
  switch (preset) {
    case 'knock':
      playKnockPreset(ctx, t0);
      return;
    case 'bamboo':
      playBambooPreset(ctx, t0);
      return;
    case 'glass':
      playGlassPreset(ctx, t0);
      return;
    case 'nodus':
    default:
      playNodusSignature(ctx, t0);
  }
}

/**
 * Штатный сигнал срочного («Важное» с фиолетовой молнией) уведомления:
 * «Электрический импульс узла» — весомый мягкий суб-удар + искровой фильтр-свип +
 * стремительный футуристичный каскад Dmaj9 (D5 → A5 → E6 → F#6) и короткий
 * кристальный отклик-эхо, растворяющийся в стерео-пространстве (~550 мс).
 */
export function playUrgentTone(ctx: AudioContext): void {
  const bus = getRoomBus(ctx);
  const t0 = ctx.currentTime + 0.005;

  // 1. Тактильный искровой разряд молнии (быстрый свип фильтра 6.8 кГц → 1.9 кГц)
  triggerSparkSweep(ctx, bus, t0, {
    duration: 0.045,
    fromFreq: 6800,
    toFreq: 1900,
    q: 3.2,
    gain: 0.28,
  });

  // 2. Весомый кинематографический суб-пульс (ощущение «важного события»)
  triggerFmVoice(ctx, bus, t0, {
    freq: 175,
    endFreq: 73.42,
    pitchDecay: 0.11,
    duration: 0.2,
    gain: 0.34,
    modRatio: 1,
    modIndex: 0.35,
    modDecay: 0.05,
    wetSend: 0.15,
  });

  // 3. Молниеносный восходящий каскад по узлам (Dmaj9: D5 → A5 → E6 → F#6)
  const cascade = [
    { offset: 0.0, freq: 587.33, dur: 0.24, gain: 0.22, modRatio: 2.0, modIdx: 1.1 },
    { offset: 0.042, freq: 880.0, dur: 0.24, gain: 0.21, modRatio: 2.756, modIdx: 0.9 },
    { offset: 0.082, freq: 1318.51, dur: 0.28, gain: 0.2, modRatio: 2.756, modIdx: 0.85 },
    { offset: 0.125, freq: 1479.98, dur: 0.34, gain: 0.18, modRatio: 3.0, modIdx: 0.7 },
  ] as const;

  for (const n of cascade) {
    triggerFmVoice(ctx, bus, t0 + n.offset, {
      freq: n.freq,
      duration: n.dur,
      gain: n.gain,
      modRatio: n.modRatio,
      modIndex: n.modIdx,
      modDecay: 0.055,
      wetSend: 0.65,
    });
  }

  // 4. Короткий второй импульс-отклик (двойная вспышка молнии через 195 мс)
  triggerClick(ctx, bus, t0 + 0.195, { duration: 0.012, freq: 4400, q: 2.8, gain: 0.2, wet: true });
  triggerFmVoice(ctx, bus, t0 + 0.195, {
    freq: 1760,
    endFreq: 1765,
    pitchDecay: 0.18,
    duration: 0.32,
    gain: 0.16,
    modRatio: 2.756,
    modIndex: 0.6,
    modDecay: 0.06,
    wetSend: 0.85,
  });
  triggerFmVoice(ctx, bus, t0 + 0.2, {
    freq: 1174.66,
    duration: 0.28,
    gain: 0.14,
    modRatio: 2.0,
    modIndex: 0.45,
    modDecay: 0.05,
    wetSend: 0.75,
  });
}
