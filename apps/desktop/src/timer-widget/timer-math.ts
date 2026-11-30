/** Payload мини-UI: контракт timerWidgetStateSchema + геометрия дока от Rust. */
export interface TimerWidgetPayload {
  entryId: string;
  task: { id: string; number: number; title: string };
  state: 'running' | 'paused';
  elapsedSeconds: number;
  updatedAt: string;
  theme?: 'light' | 'dark';
  settings: { expanded: boolean; showSeconds: boolean };
  dock?: {
    edge: 'top' | 'left' | 'right';
    mirror: boolean;
    touch?: { top: boolean; right: boolean; bottom: boolean; left: boolean };
  };
}

/** Миллисекундная точность якоря не нужна — секундный тик. */
function anchorMs(iso: string): number {
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : Date.now();
}

/** Текущее показанное время таймера в секундах: якорь + локальный дотик
 *  (paused заморожен на якоре). Чистая функция — без побочек. */
export function elapsedNow(payload: TimerWidgetPayload, nowMs: number): number {
  const base = Math.max(0, Math.floor(payload.elapsedSeconds));
  if (payload.state !== 'running') return base;
  const drift = Math.max(0, Math.floor((nowMs - anchorMs(payload.updatedAt)) / 1000));
  return base + drift;
}

/** HH:MM или HH:MM:SS; часы — суммарные (модель таймеров учёта времени). */
export function formatElapsed(totalSeconds: number, showSeconds: boolean): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(s / 3600);
  const minutes = Math.floor((s % 3600) / 60);
  const seconds = s % 60;
  const hh = String(hours).padStart(2, '0');
  const mm = String(minutes).padStart(2, '0');
  if (!showSeconds) return `${hh}:${mm}`;
  return `${hh}:${mm}:${String(seconds).padStart(2, '0')}`;
}
