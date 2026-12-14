/**
 * Планировщик квитанций просмотров (#102 раунд 2; #770 — модель внимания;
 * #1127 — подтверждение сервера; #1516 — защита от фантомных прочтений):
 * «просмотр = видимость в вьюпорте» — источник сообщает seq самой НОВОЙ видимой
 * строки; квитанция уходит троттлом (~500 мс) и только ВПЕРЁД — вперёд от
 * ПОДТВЕРЖДЁННОГО сервером.
 *
 * Право запоминать даёт `canRead()` (окно на виду + не «Отошёл» + осмысленный
 * ввод за 30 с + видимая поверхность + нет модального слоя): `observe()` в фоне
 * НЕ копит. При потере внимания (`blur`, сворачивание, крестик в трей, `Alt+Tab`,
 * `Win+L`, простой 30 с, модалка) вызывается `cancelPending()` — невыдержанный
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

export interface ReadReceiptScheduler {
  /** Сообщить seq самой новой видимой строки (null — ничего не видно). */
  observe(maxVisibleSeq: number | null): void;
  /** Сбросить невыдержанное накопление без отправки (потеря внимания/фокуса/поверхности). */
  cancelPending(): void;
  /** Отправить накопленное при штатной смене беседы, только если внимание активно
   *  и сообщение пробыло в вьюпорте не меньше `minFlushDwellMs`. */
  flush(): void;
  /** Сбросить без отправки и завершить работу. */
  dispose(): void;
}

export function createReadReceiptScheduler(options: {
  /** Отправить квитанцию; `done(true)` — сервер подтвердил, `done(false)` — отказ. */
  send: (upToSeq: number, done: (ok: boolean) => void) => void;
  throttleMs?: number;
  /** Минимальная выдержка в вьюпорте перед `flush()` (мс; по умолчанию 250). */
  minFlushDwellMs?: number;
  canRead?: () => boolean;
  /** Непрочитанное беседы по кэшу списка (null — строки нет в кэше). Догон
   *  правок (#880): правка старого сообщения не двигает seq, но считается
   *  непрочитанной по edited_at > last_read_at. Квитанция на ТОМ ЖЕ seq
   *  обновляет last_read_at и гасит правку. Спам гасится подтверждением:
   *  сервер ответил на этом seq, и его число совпадает с кэшем — посылать
   *  нечего (в канале остаток — непрочитанные ответы наблюдаемых тредов, их
   *  гасит чтение треда, а не повтор квитанции ленты). */
  unread?: () => number | null;
}): ReadReceiptScheduler {
  const throttleMs = options.throttleMs ?? READ_RECEIPT_THROTTLE_MS;
  const minFlushDwellMs = options.minFlushDwellMs ?? READ_RECEIPT_MIN_FLUSH_DWELL_MS;
  // Дефолт — старое поведение (видимость документа): потребители без модели
  // внимания (тесты, будущие ленты) не ломаются.
  const canRead = options.canRead ?? (() => typeof document === 'undefined' || !document.hidden);
  const unread = options.unread ?? (() => null);
  let pending: number | null = null;
  /** Момент последнего продвижения `pending` (Date.now) для проверки dwell time. */
  let pendingSince: number | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  /** Квитанция в полёте; ackedSeq — подтверждённая планка «вперёд». */
  let inflight: number | null = null;
  let ackedSeq = 0;
  /** Непрочитанное беседы в кэше на момент подтверждения ackedSeq. */
  let ackedUnread: number | null = null;
  let failures = 0;
  let disposed = false;

  /** Догон правок на этом seq уже сделан: число сервера совпадает с кэшем. */
  const catchUpSettled = (seq: number): boolean =>
    ackedSeq === seq && ackedUnread !== null && ackedUnread === unread();

  const worthSending = (seq: number): boolean =>
    seq > ackedSeq || (seq === ackedSeq && (unread() ?? 0) > 0 && !catchUpSettled(seq));

  /** Ответ сервера на КОНКРЕТНУЮ квитанцию: повторный или чужой вызов игнорируется. */
  function settle(sent: number, ok: boolean): void {
    if (disposed || inflight !== sent) return;
    inflight = null;
    if (ok) {
      ackedSeq = Math.max(ackedSeq, sent);
      ackedUnread = unread();
      failures = 0;
      if (pending !== null) fire();
      return;
    }
    // Сервер не принял уже выдержанную квитанцию: увиденное не теряем — вернёмся сами.
    failures += 1;
    pending = pending === null ? sent : Math.max(pending, sent);
    pendingSince = 0;
    if (retryTimer === null) {
      retryTimer = setTimeout(
        () => {
          retryTimer = null;
          fire(true);
        },
        Math.min(READ_RECEIPT_RETRY_BASE_MS * 2 ** (failures - 1), READ_RECEIPT_RETRY_MAX_MS),
      );
    }
  }

  /** Одновременно в полёте одна квитанция; накопленное за полёт уйдёт после подтверждения. */
  function dispatch(): void {
    if (pending === null || inflight !== null) return;
    const seq = pending;
    inflight = seq;
    pending = null;
    pendingSince = null;
    try {
      options.send(seq, (ok) => settle(seq, ok));
    } catch {
      settle(seq, false);
    }
  }

  function clearPending(): void {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    pending = null;
    pendingSince = null;
  }

  function fire(retry = false): void {
    timer = null;
    if (pending === null || !worthSending(pending)) {
      pending = null;
      pendingSince = null;
      return;
    }
    // Внимание ушло между observe и таймером — сбрасываем невыдержанный pending,
    // чтобы при возврате не ушло сообщение, промелькнувшее за мгновение до ухода.
    // Повтор отказа — уже увиденное и отправленное, внимания не спрашивает.
    if (!retry && !canRead()) {
      clearPending();
      return;
    }
    dispatch();
  }

  return {
    observe(maxVisibleSeq) {
      if (maxVisibleSeq === null || !worthSending(maxVisibleSeq)) return;
      // Фон не просматривает: не копим даже «геометрически видимое».
      if (!canRead()) return;
      if (pending !== null && maxVisibleSeq <= pending) {
        if (timer === null) timer = setTimeout(fire, throttleMs);
        return;
      }
      pending = maxVisibleSeq;
      pendingSince = Date.now();
      if (timer === null) {
        timer = setTimeout(fire, throttleMs);
      }
    },
    cancelPending() {
      // Потеря внимания (сворачивание, крестик в трей, Alt+Tab, Win+L, 30 с простоя,
      // модальный слой): отменяем невыдержанный pending без отправки (#1516).
      // Повтор уже ушедшей квитанции (`retryTimer`) не трогаем — её человек видел.
      clearPending();
    },
    flush() {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      if (retryTimer !== null) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
      if (pending === null || !worthSending(pending)) {
        pending = null;
        pendingSince = null;
        return;
      }
      const dwelled = pendingSince !== null && Date.now() - pendingSince >= minFlushDwellMs;
      if (!canRead() || !dwelled) {
        pending = null;
        pendingSince = null;
        return;
      }
      dispatch();
    },
    dispose() {
      disposed = true;
      clearPending();
      if (retryTimer !== null) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
    },
  };
}
