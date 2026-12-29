/**
 * Низкоуровневый Web Audio движок для синтеза UI-звуков Nodus (#2017):
 * - общий `AudioContext` с разблокировкой на первом жесте и таймаутом `resume()`;
 * - стерео-реверберация `ConvolverNode` (короткий рум 220 мс) + мягкий лимитер;
 * - строительные блоки живых звуков: полосовой шумовой транзиент и FM-голос.
 */

const RESUME_TIMEOUT_MS = 400;

let sharedAudioCtx: AudioContext | null = null;
let sharedBusCtx: AudioContext | null = null;
let sharedReverb: ConvolverNode | null = null;
let sharedNoiseBuffer: AudioBuffer | null = null;
let sharedMaster: GainNode | null = null;
let unlockHandler: (() => void) | null = null;

export interface RoomAudioBus {
  dry: AudioNode;
  wet: AudioNode;
}

function getAudioContextCtor(): typeof AudioContext | null {
  if (typeof window === 'undefined') return null;
  return (
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext ??
    null
  );
}

function getOrCreateAudioContext(): AudioContext | null {
  if (sharedAudioCtx && sharedAudioCtx.state !== 'closed') return sharedAudioCtx;
  const Ctor = getAudioContextCtor();
  if (!Ctor) return null;
  try {
    sharedAudioCtx = new Ctor();
    sharedBusCtx = null;
    sharedReverb = null;
    sharedNoiseBuffer = null;
    sharedMaster = null;
    return sharedAudioCtx;
  } catch {
    return null;
  }
}

/** Пытается разбудить `AudioContext` не дольше `RESUME_TIMEOUT_MS`; возвращает `null`, если заблокирован. */
export async function ensureRunningAudioContext(): Promise<AudioContext | null> {
  const ctx = getOrCreateAudioContext();
  if (!ctx) return null;
  if (ctx.state === 'running') return ctx;
  if (ctx.state === 'suspended') {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        ctx.resume().catch(() => undefined),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, RESUME_TIMEOUT_MS);
        }),
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }
  return (ctx.state as AudioContextState) === 'running' ? ctx : null;
}

function removeUnlockListeners(): void {
  if (!unlockHandler || typeof window === 'undefined') return;
  window.removeEventListener('pointerdown', unlockHandler, true);
  window.removeEventListener('keydown', unlockHandler, true);
  unlockHandler = null;
}

/** Устанавливает одноразовую разблокировку `AudioContext` на первом пользовательском действии. */
export function installNotificationSoundUnlock(): void {
  if (unlockHandler || typeof window === 'undefined') return;

  const unlock = () => {
    const ctx = getOrCreateAudioContext();
    if (!ctx) return;
    if (ctx.state === 'running') {
      removeUnlockListeners();
      return;
    }
    if (ctx.state === 'suspended') {
      void ctx
        .resume()
        .then(() => {
          if ((ctx.state as AudioContextState) === 'running') {
            removeUnlockListeners();
          }
        })
        .catch(() => undefined);
    }
  };

  unlockHandler = unlock;
  window.addEventListener('pointerdown', unlock, { capture: true, passive: true });
  window.addEventListener('keydown', unlock, { capture: true, passive: true });
}

/** Закрывает и сбрасывает общий `AudioContext` и слушатели (смена сессии AUD-005 и изоляция тестов). */
export function resetSharedAudioContext(): void {
  removeUnlockListeners();
  if (sharedAudioCtx && sharedAudioCtx.state !== 'closed') {
    void sharedAudioCtx.close?.().catch(() => undefined);
  }
  sharedAudioCtx = null;
  sharedBusCtx = null;
  sharedReverb = null;
  sharedNoiseBuffer = null;
  sharedMaster = null;
}

/** Мастер-шина с лимитером и коротким стерео-рум ревербом (220 мс), привязанная к экземпляру `ctx`. */
export function getRoomBus(ctx: AudioContext): RoomAudioBus {
  if (sharedBusCtx !== ctx) {
    sharedBusCtx = ctx;
    sharedMaster = null;
    sharedReverb = null;
    sharedNoiseBuffer = null;
  }
  if (!sharedMaster) {
    const master = ctx.createGain();
    master.gain.value = 0.92;
    if (typeof ctx.createDynamicsCompressor === 'function') {
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -10;
      comp.knee.value = 12;
      comp.ratio.value = 4;
      comp.attack.value = 0.003;
      comp.release.value = 0.12;
      master.connect(comp);
      comp.connect(ctx.destination);
    } else {
      master.connect(ctx.destination);
    }
    sharedMaster = master;
  }

  if (
    !sharedReverb &&
    typeof ctx.createConvolver === 'function' &&
    typeof ctx.createBuffer === 'function'
  ) {
    const sampleRate = ctx.sampleRate || 44_100;
    const length = Math.floor(sampleRate * 0.22);
    const ir = ctx.createBuffer(2, length, sampleRate);
    for (let ch = 0; ch < 2; ch += 1) {
      const data = ir.getChannelData(ch);
      let prev = 0;
      for (let i = 0; i < length; i += 1) {
        const decay = Math.pow(1 - i / length, 2.8);
        const white = Math.random() * 2 - 1;
        prev = prev * 0.62 + white * 0.38;
        data[i] = prev * decay * 0.42;
      }
    }
    const convolver = ctx.createConvolver();
    convolver.buffer = ir;
    const wetGain = ctx.createGain();
    wetGain.gain.value = 0.28;
    convolver.connect(wetGain);
    wetGain.connect(sharedMaster);
    sharedReverb = convolver;
  }

  return { dry: sharedMaster, wet: sharedReverb ?? sharedMaster };
}

function getNoiseBuffer(ctx: AudioContext): AudioBuffer | null {
  if (sharedNoiseBuffer) return sharedNoiseBuffer;
  if (typeof ctx.createBuffer !== 'function') return null;
  const sampleRate = ctx.sampleRate || 44_100;
  const len = Math.floor(sampleRate * 0.08);
  const buf = ctx.createBuffer(1, len, sampleRate);
  const ch = buf.getChannelData(0);
  for (let i = 0; i < len; i += 1) ch[i] = Math.random() * 2 - 1;
  sharedNoiseBuffer = buf;
  return buf;
}

/** Тактильный отфильтрованный шумовой транзиент (удар молоточка / щелчок коннектора / щётка). */
export function triggerClick(
  ctx: AudioContext,
  bus: RoomAudioBus,
  t0: number,
  opts: { duration: number; freq: number; q: number; gain: number; wet?: boolean },
): void {
  const noiseBuf = getNoiseBuffer(ctx);
  if (
    !noiseBuf ||
    typeof ctx.createBufferSource !== 'function' ||
    typeof ctx.createBiquadFilter !== 'function'
  ) {
    return;
  }
  const src = ctx.createBufferSource();
  src.buffer = noiseBuf;
  const filter = ctx.createBiquadFilter();
  filter.type = 'bandpass';
  filter.frequency.setValueAtTime(opts.freq, t0);
  filter.Q.setValueAtTime(opts.q, t0);
  const env = ctx.createGain();
  env.gain.setValueAtTime(0.0001, t0);
  env.gain.linearRampToValueAtTime(opts.gain, t0 + 0.002);
  env.gain.exponentialRampToValueAtTime(0.0001, t0 + opts.duration);
  src.connect(filter);
  filter.connect(env);
  env.connect(bus.dry);
  if (opts.wet) env.connect(bus.wet);
  src.start(t0);
  src.stop(t0 + opts.duration + 0.01);
  src.onended = () => {
    src.disconnect();
    filter.disconnect();
    env.disconnect();
  };
}

/** Искровой микро-свип фильтра для «молнии» срочного уведомления (движение полосы `fromFreq → toFreq`). */
export function triggerSparkSweep(
  ctx: AudioContext,
  bus: RoomAudioBus,
  t0: number,
  opts: { duration: number; fromFreq: number; toFreq: number; q: number; gain: number },
): void {
  const noiseBuf = getNoiseBuffer(ctx);
  if (
    !noiseBuf ||
    typeof ctx.createBufferSource !== 'function' ||
    typeof ctx.createBiquadFilter !== 'function'
  ) {
    return;
  }
  const src = ctx.createBufferSource();
  src.buffer = noiseBuf;
  const filter = ctx.createBiquadFilter();
  filter.type = 'bandpass';
  filter.frequency.setValueAtTime(opts.fromFreq, t0);
  filter.frequency.exponentialRampToValueAtTime(opts.toFreq, t0 + opts.duration);
  filter.Q.setValueAtTime(opts.q, t0);
  const env = ctx.createGain();
  env.gain.setValueAtTime(0.0001, t0);
  env.gain.linearRampToValueAtTime(opts.gain, t0 + 0.004);
  env.gain.exponentialRampToValueAtTime(0.0001, t0 + opts.duration);
  src.connect(filter);
  filter.connect(env);
  env.connect(bus.dry);
  env.connect(bus.wet);
  src.start(t0);
  src.stop(t0 + opts.duration + 0.015);
  src.onended = () => {
    src.disconnect();
    filter.disconnect();
    env.disconnect();
  };
}

/** Резонансный FM-голос: живая деревянная или стеклянная фактура вместо плоской синусоиды. */
export function triggerFmVoice(
  ctx: AudioContext,
  bus: RoomAudioBus,
  t0: number,
  opts: {
    freq: number;
    endFreq?: number;
    pitchDecay?: number;
    duration: number;
    gain: number;
    modRatio: number;
    modIndex: number;
    modDecay?: number;
    carrierType?: OscillatorType;
    wetSend?: number;
  },
): void {
  const carrier = ctx.createOscillator();
  const mod = ctx.createOscillator();
  const modGain = ctx.createGain();
  const amp = ctx.createGain();

  carrier.type = opts.carrierType ?? 'sine';
  carrier.frequency.setValueAtTime(opts.freq, t0);
  if (opts.endFreq !== undefined && opts.endFreq !== opts.freq) {
    carrier.frequency.exponentialRampToValueAtTime(
      opts.endFreq,
      t0 + (opts.pitchDecay ?? opts.duration * 0.45),
    );
  }

  mod.type = 'sine';
  mod.frequency.setValueAtTime(opts.freq * opts.modRatio, t0);
  modGain.gain.setValueAtTime(Math.max(0.001, opts.freq * opts.modIndex), t0);
  modGain.gain.exponentialRampToValueAtTime(0.001, t0 + (opts.modDecay ?? opts.duration * 0.35));

  amp.gain.setValueAtTime(0.0001, t0);
  amp.gain.linearRampToValueAtTime(opts.gain, t0 + 0.004);
  amp.gain.exponentialRampToValueAtTime(0.0001, t0 + opts.duration);

  mod.connect(modGain);
  modGain.connect(carrier.frequency);
  carrier.connect(amp);
  amp.connect(bus.dry);
  let sendNode: GainNode | null = null;
  if (opts.wetSend && opts.wetSend > 0) {
    sendNode = ctx.createGain();
    sendNode.gain.value = opts.wetSend;
    amp.connect(sendNode);
    sendNode.connect(bus.wet);
  }

  const stopAt = t0 + opts.duration + 0.02;
  mod.start(t0);
  carrier.start(t0);
  mod.stop(stopAt);
  carrier.stop(stopAt);
  carrier.onended = () => {
    mod.disconnect();
    modGain.disconnect();
    carrier.disconnect();
    amp.disconnect();
    sendNode?.disconnect();
  };
}
