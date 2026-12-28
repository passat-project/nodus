/**
 * Планировщик квитанций просмотров (#102 раунд 2; #770 — модель внимания;
 * #1127 — подтверждение сервера; #1516 — защита от фантомных прочтений):
 * «просмотр = видимость в вьюпорте» — источник сообщает seq самой НОВОЙ видимой
 * строки; квитанция уходит троттлом (~500 мс) и только ВПЕРЁД — вперёд от
 * ПОДТВЕРЖДЁННОГО сервером.
 *
 * Право запоминать даёт `canRead()` (окно на виду + не «Отошёл» + осмысленный
 * ввод за 60 с + видимая поверхность + нет модального слоя): `observe()` в фоне
 * НЕ копит. При потере внимания (`blur`, сворачивание, крестик в трей, `Alt+Tab`,
 * `Win+L`, простой 60 с, модалка) вызывается `cancelPending()` — невыдержанный
 * `pending` сбрасывается БЕЗ отправки (то, на что человек реально смотрел
 * ≥ 500 мс, уже ушло по таймеру). При штатной смене беседы (`flush`) квитанция
 * уходит только если внимание ещё активно и сообщение пробыло в вьюпорте не
 * меньше `minFlushDwellMs` (защита от мискликов и гонок закрытия).
 *
 * Отказ сервера не проглатывается (#1127): уже подтверждённое вниманием
 * возвращается по нарастающей паузе, пока беседа открыта. Одновременно летит
 * одна квитанция: накопленное за время полёта уходит сразу после подтверждения.
 */
export const READ_RECEIPT_THROTTLE_MS = 500;
/** Минимальная выдержка (мс) сообщения в вьюпорте, чтобы `flush()` при смене
 *  беседы имел право отправить квитанцию (#1516). */
export const READ_RECEIPT_MIN_FLUSH_DWELL_MS = 250;
/** Повтор после отказа: секунда, дальше вдвое, потолок 8 секунд. */
export const READ_RECEIPT_RETRY_BASE_MS = 1_000;
export const READ_RECEIPT_RETRY_MAX_MS = 8_000;
/** Максимум автоматических повторов после сетевых/5xx отказов (#1516). */
export const READ_RECEIPT_MAX_RETRIES = 5;

/** Перманентный 4xx (403/404 после исключения) — не повторяем; 408/429/5xx/сеть повторяем (#1516). */
export function isPermanentReadError(err: unknown): boolean {
  const status = typeof err === 'object' && err !== null && 'status' in err ? err.status : null;
  return (
    typeof status === 'number' && status >= 400 && status < 500 && status !== 408 && status !== 429
  );
}

/** Исход отправки квитанции: `true` — подтверждено, `false` — временный отказ
 *  (повторить по паузе), `'abort'` — перманентный отказ (4xx, не повторять). */
export type ReadReceiptSendOutcome = boolean | 'abort';

export interface ReadReceiptScheduler {
  /** Сообщить seq самой новой видимой строки (null — ничего не видно).
   *  `immediate: true` отправляет квитанцию сразу без 500 мс троттла (набор ответа в композере, #1638). */
  observe(maxVisibleSeq: number | null, options?: { immediate?: boolean }): void;
  /** Сбросить невыдержанное накопление без отправки (потеря внимания/фокуса/поверхности). */
  cancelPending(): void;
  /** Отправить накопленное при штатной смене беседы (`forceDwell: true` — при закрытии
   *  сразу после осознанного перехода по пуш-уведомлению, #1844). */
  flush(options?: { forceDwell?: boolean }): void;
  /** Сбросить без отправки и завершить работу. */
  dispose(): void;
}

export function createReadReceiptScheduler(options: {
  /** Отправить квитанцию; `done(true)` — подтверждено, `done(false)` — временный
   *  отказ (повтор с джиттером), `done('abort')` — перманентный 4xx без повтора. */
  send: (upToSeq: number, done: (ok: ReadReceiptSendOutcome) => void) => void;
  throttleMs?: number;
  /** Минимальная выдержка в вьюпорте перед `flush()` (мс; по умолчанию 250). */
  minFlushDwellMs?: number;
  /** Потолок автоматических повторов при временных отказах (по умолчанию 5). */
  maxRetries?: number;
  /** Источник случайности [0, 1) для ±20% джиттера паузы повтора (по умолчанию Math.random). */
  random?: () => number;
  canRead?: () => boolean;
  /** Стартовая подтверждённая планка (переживает пересоздание эффекта при скрытии `<Activity>`, Р8 #1992). */
  initialAckedSeq?: number;
  /** Колбэк фиксации новой подтверждённой планки `ackedSeq` во внешнем `useRef`. */
  onAcked?: (seq: number) => void;
  unread?: () => number | null;
}): ReadReceiptScheduler {
  const throttleMs = options.throttleMs ?? READ_RECEIPT_THROTTLE_MS;
  const minFlushDwellMs = options.minFlushDwellMs ?? READ_RECEIPT_MIN_FLUSH_DWELL_MS;
  const maxRetries = options.maxRetries ?? READ_RECEIPT_MAX_RETRIES;
  const random = options.random ?? Math.random;
  // Дефолт — старое поведение (видимость документа): потребители без модели
  // внимания (тесты, будущие ленты) не ломаются.
  const canRead = options.canRead ?? (() => typeof document === 'undefined' || !document.hidden);
  const unread = options.unread ?? (() => null);
  /** Невыдержанное наблюдение (сбрасывается при потере внимания без отправки). */
  let pending: number | null = null;
  /** Момент последнего продвижения `pending` (Date.now) для проверки dwell time. */
  let pendingSince: number | null = null;
  /** Уже подтверждённая вниманием и отправленная квитанция, ожидающая повтора
   *  после сетевого отказа — переживает `cancelPending()` (#1127, #1516). */
  let retryPending: number | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  /** Квитанция в полёте; ackedSeq — подтверждённая планка «вперёд». */
  let inflight: number | null = null;
  let ackedSeq = options.initialAckedSeq ?? 0;
  /** Непрочитанное беседы в кэше на момент подтверждения ackedSeq. */
  let ackedUnread: number | null = null;
  let failures = 0;
  let disposed = false;

  /** Догон правок на этом seq уже сделан: число сервера совпадает с кэшем. */
  const catchUpSettled = (seq: number): boolean =>
    ackedSeq === seq && ackedUnread !== null && ackedUnread === unread();

  const worthSending = (seq: number): boolean =>
    seq > ackedSeq || (seq === ackedSeq && (unread() ?? 0) > 0 && !catchUpSettled(seq));

  function clearPending(): void {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    pending = null;
    pendingSince = null;
  }

  function clearRetry(): void {
    if (retryTimer !== null) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
    retryPending = null;
  }

  /** Пауза повтора с ±20% джиттером, чтобы клиенты после рестарта API не били синхронной волной. */
  function retryDelayMs(attempt: number): number {
    const base = Math.min(
      READ_RECEIPT_RETRY_BASE_MS * 2 ** (attempt - 1),
      READ_RECEIPT_RETRY_MAX_MS,
    );
    const factor = 0.8 + random() * 0.4;
    return Math.max(1, Math.round(base * factor));
  }

  /** Ответ сервера на КОНКРЕТНУЮ квитанцию: повторный или чужой вызов игнорируется. */
  function settle(sent: number, outcome: ReadReceiptSendOutcome): void {
    if (disposed || inflight !== sent) return;
    inflight = null;
    if (outcome === true) {
      ackedSeq = Math.max(ackedSeq, sent);
      options.onAcked?.(ackedSeq);
      ackedUnread = unread();
      failures = 0;
      if (retryPending !== null && !worthSending(retryPending)) {
        clearRetry();
      }
      if (pending !== null) {
        firePending();
      } else if (retryPending !== null) {
        fireRetry();
      }
      return;
    }
    if (outcome === 'abort') {
      // Перманентный отказ (4xx, кроме 408/429): не сдвигаем ackedSeq, но прекращаем цикл повторов.
      failures = 0;
      clearRetry();
      return;
    }
    // Сервер временно не принял уже выдержанную квитанцию: увиденное не теряем —
    // держим в отдельном `retryPending` (переживает потерю внимания) в пределах потолка попыток.
    failures += 1;
    if (failures > maxRetries) {
      clearRetry();
      return;
    }
    retryPending = retryPending === null ? sent : Math.max(retryPending, sent);
    if (retryTimer === null) {
      retryTimer = setTimeout(() => {
        retryTimer = null;
        fireRetry();
      }, retryDelayMs(failures));
    }
  }

  /** Одновременно в полёте одна квитанция; накопленное за полёт уйдёт после подтверждения. */
  function dispatch(seq: number): void {
    if (inflight !== null) return;
    inflight = seq;
    try {
      options.send(seq, (outcome) => settle(seq, outcome));
    } catch {
      settle(seq, false);
    }
  }

  function firePending(): void {
    // Явно отменяем активный таймер: при синхронном вызове из `settle()` старый
    // отложенный таймер не должен осиротеть и пробить 500 мс троттл (#1516).
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (pending === null || !worthSending(pending)) {
      pending = null;
      pendingSince = null;
      return;
    }
    // Внимание ушло между observe и таймером — сбрасываем невыдержанный pending,
    // чтобы при возврате не ушло сообщение, промелькнувшее за мгновение до ухода.
    if (!canRead()) {
      clearPending();
      return;
    }
    if (inflight !== null) return;
    const seq = retryPending !== null ? Math.max(pending, retryPending) : pending;
    pending = null;
    pendingSince = null;
    if (retryPending !== null && retryPending <= seq) {
      clearRetry();
    }
    dispatch(seq);
  }

  function fireRetry(): void {
    if (retryTimer !== null) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
    if (retryPending === null || !worthSending(retryPending)) {
      retryPending = null;
      return;
    }
    if (inflight !== null) return;
    // Повтор уже подтверждённой вниманием квитанции внимания не спрашивает (#1127).
    let seq = retryPending;
    retryPending = null;
    if (pending !== null && canRead() && pending >= seq) {
      seq = pending;
      clearPending();
    }
    dispatch(seq);
  }

  return {
    observe(maxVisibleSeq, observeOptions) {
      if (maxVisibleSeq === null || maxVisibleSeq <= 0 || !worthSending(maxVisibleSeq)) return;
      // Фон не просматривает: не копим даже «геометрически видимое».
      if (!canRead()) return;
      const immediate = observeOptions?.immediate === true;
      if (pending !== null && maxVisibleSeq <= pending) {
        if (immediate) {
          firePending();
          return;
        }
        if (timer === null) timer = setTimeout(firePending, throttleMs);
        return;
      }
      pending = maxVisibleSeq;
      pendingSince = Date.now();
      if (immediate) {
        firePending();
        return;
      }
      if (timer === null) {
        timer = setTimeout(firePending, throttleMs);
      }
    },
    cancelPending() {
      // Потеря внимания (сворачивание, крестик в трей, Alt+Tab, Win+L, 30 с простоя,
      // модальный слой): отменяем ТОЛЬКО невыдержанный `pending` без отправки (#1516).
      // Повтор уже ушедшей квитанции (`retryPending`/`retryTimer`) не трогаем — её человек видел.
      clearPending();
    },
    flush(flushOptions) {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      if (retryTimer !== null) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
      const forceDwell = flushOptions?.forceDwell === true;
      const dwelled =
        pending !== null &&
        worthSending(pending) &&
        (forceDwell ||
          (pendingSince !== null && canRead() && Date.now() - pendingSince >= minFlushDwellMs));
      const retryCandidate =
        retryPending !== null && worthSending(retryPending) ? retryPending : null;
      const seq =
        dwelled && pending !== null
          ? retryCandidate !== null
            ? Math.max(pending, retryCandidate)
            : pending
          : retryCandidate;
      pending = null;
      pendingSince = null;
      retryPending = null;
      if (seq !== null) dispatch(seq);
    },
    dispose() {
      disposed = true;
      clearPending();
      clearRetry();
    },
  };
}
