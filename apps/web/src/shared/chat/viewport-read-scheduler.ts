/**
 * Планировщик квитанций просмотров (#102 раунд 2; #770 — модель внимания;
 * #1127 — подтверждение сервера): «просмотр = видимость в вьюпорте» — источник
 * (visibility-стор MessageScroller или свой IntersectionObserver ленты каналов)
 * сообщает seq самой НОВОЙ видимой строки; квитанция уходит троттлом (~500 мс)
 * и только ВПЕРЁД — вперёд от ПОДТВЕРЖДЁННОГО сервером.
 *
 * Право запоминать даёт `canRead()` (окно на виду + ввод за 30 с + видимая
 * поверхность): `observe()` в фоне НЕ копит — сообщения, приехавшие в трей,
 * не становятся «просмотренными» при возврате. `flush()` отправляет только
 * накопленное при внимании и не спрашивает разрешения — так уход (blur,
 * закрытие карточки, смена беседы) фиксирует реально увиденное.
 *
 * Отказ сервера не проглатывается (#1127): сообщение на экране, а счётчик
 * стоял бы до следующего прокрута. Увиденное возвращается по нарастающей
 * паузе, пока беседа открыта. Одновременно летит одна квитанция: накопленное
 * за время полёта уходит сразу после подтверждения.
 */
export const READ_RECEIPT_THROTTLE_MS = 500;
/** Повтор после отказа: секунда, дальше вдвое, потолок 8 секунд. */
export const READ_RECEIPT_RETRY_BASE_MS = 1_000;
export const READ_RECEIPT_RETRY_MAX_MS = 8_000;

export interface ReadReceiptScheduler {
  /** Сообщить seq самой новой видимой строки (null — ничего не видно). */
  observe(maxVisibleSeq: number | null): void;
  /** Отправить накопленное немедленно (без guard-а внимания: это видели). */
  flush(): void;
  /** Сбросить без отправки. */
  dispose(): void;
}

export function createReadReceiptScheduler(options: {
  /** Отправить квитанцию; `done(true)` — сервер подтвердил, `done(false)` — отказ. */
  send: (upToSeq: number, done: (ok: boolean) => void) => void;
  throttleMs?: number;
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
  // Дефолт — старое поведение (видимость документа): потребители без модели
  // внимания (тесты, будущие ленты) не ломаются.
  const canRead = options.canRead ?? (() => typeof document === 'undefined' || !document.hidden);
  const unread = options.unread ?? (() => null);
  let pending: number | null = null;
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
    // Сервер не принял: увиденное не теряем — вернёмся сами.
    failures += 1;
    pending = pending === null ? sent : Math.max(pending, sent);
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
    try {
      options.send(seq, (ok) => settle(seq, ok));
    } catch {
      settle(seq, false);
    }
  }

  function fire(retry = false): void {
    timer = null;
    if (pending === null || !worthSending(pending)) {
      pending = null;
      return;
    }
    // Внимание ушло между observe и таймером — pending ждёт возврата
    // (следующий observe/подписка на внимание перевзведёт таймер). Повтор
    // отказа — уже увиденное, внимания не спрашивает.
    if (!retry && !canRead()) return;
    dispatch();
  }

  return {
    observe(maxVisibleSeq) {
      if (maxVisibleSeq === null || !worthSending(maxVisibleSeq)) return;
      // Фон не просматривает: не копим даже «геометрически видимое».
      if (!canRead()) return;
      if (pending !== null && maxVisibleSeq <= pending) {
        // назад — не двигаем; но если прошлый fire заблокировало внимание,
        // перевзводим таймер (pending ждёт возврата внимания)
        if (timer === null) timer = setTimeout(fire, throttleMs);
        return;
      }
      pending = maxVisibleSeq;
      if (timer === null) {
        timer = setTimeout(fire, throttleMs);
      }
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
        return;
      }
      dispatch();
    },
    dispose() {
      disposed = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      if (retryTimer !== null) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
      pending = null;
    },
  };
}
