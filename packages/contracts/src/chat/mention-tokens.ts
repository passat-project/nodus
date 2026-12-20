/**
 * Токены @упоминаний в тексте сообщения (#176, модель Slack `<@id|name>`):
 * inline-токен `@[отображаемый текст](user:uuid)` с привязкой по id и
 * свободным отображаемым текстом (склонения, подписи). Текст сообщения —
 * источник истины: токен переживает любые правки, привязка не меняется.
 *
 * Парсер живёт в contracts: он нужен api (mentionedUserIds при
 * отправке/правке), web (рендер чипов во всех хостах пузыря) и мокам —
 * одна грамматика на три потребителя (I3). Устойчив к обрыву: незакрытый
 * или невалидный токен — обычный текст, а не ошибка.
 */

/** Лимит токенов одного сообщения (защита от «@ всех подряд»); сервер
 *  урезает упоминания до этого количества, остальные — просто текст. */
export const MENTION_TOKENS_MAX = 20;

/** Сентинел «Все» (#224): токен `@[Все](user:all)` сервер резолвит во всех
 *  активных участников беседы кроме автора. */
export const MENTION_ALL_ID = 'all';

/** Длина канонического UUID (`8-4-4-4-12`). */
const UUID_LENGTH = 36;

/** Разделитель между подписью и идентификатором пользователя внутри токена. */
const TOKEN_MID = '](user:';

/** Проверяет, является ли код символа шестнадцатеричной цифрой ASCII (`0-9`, `a-f`, `A-F`). */
function isAsciiHex(code: number): boolean {
  return (code >= 48 && code <= 57) || (code >= 65 && code <= 70) || (code >= 97 && code <= 102);
}

/** Проверяет наличие валидного 36-символьного UUID на позиции `start` без regex-бэктрекинга. */
function isUuidAt(text: string, start: number): boolean {
  if (start + UUID_LENGTH > text.length) return false;
  for (let i = 0; i < UUID_LENGTH; i += 1) {
    const code = text.charCodeAt(start + i);
    if (i === 8 || i === 13 || i === 18 || i === 23) {
      if (code !== 45 /* '-' */) return false;
    } else if (!isAsciiHex(code)) {
      return false;
    }
  }
  return true;
}

/** Ищет первый запрещённый в label символ (`]` или `\n`) в полуинтервале `[start, end)`. */
function findInvalidLabelChar(text: string, start: number, end: number): number {
  for (let i = start; i < end; i += 1) {
    const code = text.charCodeAt(i);
    if (code === 93 /* ']' */ || code === 10 /* '\n' */) return i;
  }
  return -1;
}

/**
 * Линейный `O(N)` сканер токенов `@[label](user:uuid|all)` (#1705, W16-34):
 * исключает полиномиальный бэктрекинг на незакрытых `@[` при полном сохранении
 * грамматики (label — любые символы кроме `]` и `\n`, id — строгий UUID или `all`).
 */
function forEachMentionToken(
  text: string,
  onToken: (start: number, end: number, id: string, label: string) => void,
): void {
  // Монотонный курсор ближайшего `](user:` — гарантирует строго линейное O(N) сканирование
  // даже на входах с десятками тысяч ложных `@[]` перед единственным `](user:` в хвосте (W16-34).
  // Ранний выход ДО `while` обязателен: `&& nextClose !== -1` в заголовке цикла провоцирует
  // повторный `indexOf` в V8 TurboFan (Node 24 / V8 13.6).
  let nextClose = text.indexOf(TOKEN_MID, 0);
  if (nextClose === -1) return;
  let pos = 0;
  while (pos < text.length) {
    const open = text.indexOf('@[', pos);
    if (open === -1) break;
    if (nextClose < open + 2) {
      nextClose = text.indexOf(TOKEN_MID, open + 2);
      if (nextClose === -1) break;
    }
    const close = nextClose;
    const invalidIdx = findInvalidLabelChar(text, open + 2, close);
    if (invalidIdx !== -1) {
      pos = invalidIdx + 1;
      continue;
    }
    const idStart = close + TOKEN_MID.length;
    let idEnd = -1;
    if (text.startsWith('all)', idStart)) {
      idEnd = idStart + 3;
    } else if (isUuidAt(text, idStart) && text.charCodeAt(idStart + UUID_LENGTH) === 41 /* ')' */) {
      idEnd = idStart + UUID_LENGTH;
    }
    if (idEnd === -1) {
      pos = close + 1;
      continue;
    }
    const tokenEnd = idEnd + 1;
    onToken(open, tokenEnd, text.slice(idStart, idEnd).toLowerCase(), text.slice(open + 2, close));
    pos = tokenEnd;
  }
}

/** Сегмент текста сообщения: обычный текст либо упоминание-чип (токен из
 *  текста убирается — его заменит чип с персональным цветом #180). */
export type MentionSegment =
  { kind: 'text'; value: string } | { kind: 'mention'; id: string; label: string };

/** Разбить текст на текстовые сегменты и упоминания. Пустых текстовых
 *  сегментов нет; токены без валидного UUID остаются текстом. */
export function parseMentionSegments(text: string): MentionSegment[] {
  if (!text.includes('@[')) return [{ kind: 'text', value: text }];
  const segments: MentionSegment[] = [];
  let cursor = 0;
  forEachMentionToken(text, (start, end, id, label) => {
    if (start > cursor) segments.push({ kind: 'text', value: text.slice(cursor, start) });
    segments.push({ kind: 'mention', id, label });
    cursor = end;
  });
  if (cursor < text.length) segments.push({ kind: 'text', value: text.slice(cursor) });
  return segments.filter((s) => s.kind !== 'text' || s.value.length > 0);
}

/** Уникальные userId упомянутых в порядке появления (дедуп, лимит
 *  MENTION_TOKENS_MAX) — серверный снапшот mentionedUserIds. Сентинел
 *  «все» не вытесняется лимитом: 20 индивидуальных токенов до него не
 *  обязаны гасить общий пинг (security-ревью #224). */
export function extractMentionIds(text: string): string[] {
  if (!text.includes('@[')) return [];
  const all: string[] = [];
  const seen = new Set<string>();
  forEachMentionToken(text, (_start, _end, id) => {
    if (seen.has(id)) return;
    seen.add(id);
    all.push(id);
  });
  // Сентинел первым, индивидуальные — капом; линейный скан гарантирует O(N):
  // сентинел в конце не вытесняется лимитом.
  const sentinel = all.filter((id) => id === MENTION_ALL_ID);
  const individual = all.filter((id) => id !== MENTION_ALL_ID).slice(0, MENTION_TOKENS_MAX);
  return [...sentinel, ...individual];
}

/** Обрезка текста с токенами упоминаний БЕЗ разрезания токена (#224):
 *  срез идёт по границам сегментов — цитата-ответ/снапшот никогда не
 *  хранят огрызок `@[Имя](user:4242-…`; текстовый кусок режется свободно
 *  (токенов внутри него нет по построению парсера). */
export function truncateMentionText(text: string, max: number): string {
  if (text.length <= max) return text;
  let out = '';
  for (const segment of parseMentionSegments(text)) {
    const raw =
      segment.kind === 'mention' ? buildMentionToken(segment.label, segment.id) : segment.value;
    if (out.length + raw.length > max) {
      if (segment.kind === 'text' && out.length < max)
        out += segment.value.slice(0, max - out.length);
      break;
    }
    out += raw;
  }
  return out;
}

/** Разворот токенов в отображаемый текст (копирование сообщения, сниппеты
 *  без чипов): `@[Артём](user:id)` → `Артём`. Пустой label → `@`. */
export function stripMentionTokens(text: string): string {
  if (!text.includes('@[')) return text;
  const parts: string[] = [];
  let cursor = 0;
  forEachMentionToken(text, (start, end, _id, label) => {
    if (start > cursor) parts.push(text.slice(cursor, start));
    parts.push(label || '@');
    cursor = end;
  });
  if (cursor === 0) return text;
  if (cursor < text.length) parts.push(text.slice(cursor));
  return parts.join('');
}

/**
 * Однопроходное линейное `O(N)` снятие вложенных токенов `@[...](user:uuid|all)`
 * произвольной глубины через стек буферов (W16-34, #1705).
 */
export function stripNestedMentionTokensOnce(text: string): string {
  if (!text.includes('@[') || !text.includes(TOKEN_MID)) return text;
  const stack: string[] = [''];
  let pos = 0;

  /** Сворачивает все незакрытые уровни `@[` обратно в корневой буфер. */
  const flushStackToRoot = () => {
    while (stack.length > 1) {
      const top = stack.pop()!;
      stack[stack.length - 1] += `@[${top}`;
    }
  };

  while (pos < text.length) {
    const code = text.charCodeAt(pos);
    if (code === 64 /* '@' */ && text.charCodeAt(pos + 1) === 91 /* '[' */) {
      stack.push('');
      pos += 2;
      continue;
    }
    if (code === 10 /* '\n' */) {
      flushStackToRoot();
      stack[0] += '\n';
      pos += 1;
      continue;
    }
    if (code === 93 /* ']' */) {
      if (stack.length > 1 && text.startsWith(TOKEN_MID, pos)) {
        const idStart = pos + TOKEN_MID.length;
        let idEnd = -1;
        if (text.startsWith('all)', idStart)) {
          idEnd = idStart + 3;
        } else if (
          isUuidAt(text, idStart) &&
          text.charCodeAt(idStart + UUID_LENGTH) === 41 /* ')' */
        ) {
          idEnd = idStart + UUID_LENGTH;
        }
        if (idEnd !== -1) {
          const label = stack.pop()!;
          stack[stack.length - 1] += label || '@';
          pos = idEnd + 1;
          continue;
        }
      }
      flushStackToRoot();
      stack[0] += ']';
      pos += 1;
      continue;
    }
    // Сканируем обычный текстовый кусок до ближайшего `@`, `]` или `\n`.
    let next = pos + 1;
    while (next < text.length) {
      const c = text.charCodeAt(next);
      if (c === 64 || c === 93 || c === 10) break;
      next += 1;
    }
    stack[stack.length - 1] += text.slice(pos, next);
    pos = next;
  }

  flushStackToRoot();
  return stack[0]!;
}

/** Сборка токена (автокомплит композера, правка чипа). `]` в label вырезается:
 *  первый `]` закрывает скобку грамматики — неподчищенный label молча
 *  деградировал бы токен до плоского текста (подозрение security-ревью). */
export function buildMentionToken(label: string, userId: string): string {
  return `@[${label.replace(/]/g, '')}](user:${userId})`;
}
