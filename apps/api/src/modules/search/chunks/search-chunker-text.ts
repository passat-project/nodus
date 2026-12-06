/**
 * Низкоуровневые функции нормализации и рекурсивной нарезки текста для чанкера (#1251, #1269).
 * Вынесены из `search-chunker.ts` для соблюдения лимита размера файла (I5).
 */

/** Порог, до которого глава/страница/описание не дробится (с запасом под `--ubatch-size 2048` на сметах/OCR, #1269). */
export const CHUNK_SINGLE_MAX_CHARS = 850;
/** Целевой размер дочернего чанка при дроблении длинных страниц/глав. */
export const CHUNK_TARGET_CHARS = 750;
/** Перекрытие соседних дочерних чанков (1–2 строки) для сохранения связности контекста. */
export const CHUNK_OVERLAP_CHARS = 150;

/** Безопасно режет строку по границе UTF-16 без разрыва суррогатной пары эмодзи (#1269). */
export function safeSlice(text: string, maxUnits: number): string {
  if (maxUnits <= 0) return '';
  if (text.length <= maxUnits) return text;
  const last = text.charCodeAt(maxUnits - 1);
  // High surrogate (\uD800–\uDBFF) в конце среза отбрасываем, чтобы не получить невалидный JSON/UTF-8.
  return last >= 0xd800 && last <= 0xdbff ? text.slice(0, maxUnits - 1) : text.slice(0, maxUnits);
}

/** Линейно удаляет хвостовые пробелы и табуляции у каждой строки (защита от ReDoS в V8). */
function stripTrailingHorizontalSpaces(input: string): string {
  const lines = input.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    let end = line.length;
    while (end > 0 && (line.charCodeAt(end - 1) === 32 || line.charCodeAt(end - 1) === 9)) end--;
    if (end !== line.length) lines[i] = line.slice(0, end);
  }
  return lines.join('\n');
}

/** Нормализует переводы строк и сжимает избыточные пустые строки, сохраняя абзацы. */
export function normalizeChunkText(raw: string): string {
  return stripTrailingHorizontalSpaces(raw.replace(/\r\n?/g, '\n'))
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Ищет лучшую границу разреза текста в диапазоне `[minPos, maxPos]`. */
function findNaturalBoundary(text: string, minPos: number, maxPos: number): number {
  const window = text.slice(minPos, maxPos);
  const separators = ['\n\n', '\n', '. ', '! ', '? ', '; ', ' '];
  for (const sep of separators) {
    const idx = window.lastIndexOf(sep);
    if (idx >= 0) {
      return minPos + idx + sep.length;
    }
  }
  return maxPos;
}

/** Выравнивает начало перекрывающегося окна на начало слова, чтобы не рвать слово посередине. */
function advanceToWordStart(text: string, pos: number, fallback: number): number {
  if (pos <= 0 || pos >= text.length) return pos;
  if (/\s/.test(text[pos - 1]!)) {
    let i = pos;
    while (i < fallback && /\s/.test(text[i]!)) i++;
    return i < fallback ? i : pos;
  }
  let ws = pos;
  while (ws < fallback && !/\s/.test(text[ws]!)) ws++;
  while (ws < fallback && /\s/.test(text[ws]!)) ws++;
  return ws < fallback ? ws : pos;
}

/**
 * Рекурсивно режет длинный текст на окна ≤ `targetChars` с перекрытием `overlapChars`.
 * Границы выбираются мягко: сначала абзацы (`\n\n`), затем строки (`\n`), предложения
 * (`. ` / `! ` / `? `), слова (` `), и только в крайнем случае — жёсткий срез.
 */
export function splitTextRecursively(
  rawText: string,
  maxSingleChars = CHUNK_SINGLE_MAX_CHARS,
  targetChars = CHUNK_TARGET_CHARS,
  overlapChars = CHUNK_OVERLAP_CHARS,
): string[] {
  const text = normalizeChunkText(rawText);
  if (!text) return [];
  if (text.length <= maxSingleChars) return [text];

  const safeTarget = Math.max(100, targetChars);
  const safeOverlap = Math.max(0, Math.min(overlapChars, Math.floor(safeTarget / 3)));
  const result: string[] = [];
  let start = 0;

  while (start < text.length) {
    const remaining = text.length - start;
    if (remaining <= maxSingleChars) {
      const tail = text.slice(start).trim();
      if (tail.length > 0) result.push(tail);
      break;
    }

    const hardEnd = Math.min(text.length, start + safeTarget);
    const minCut = start + Math.floor(safeTarget * 0.45);
    const rawCut = findNaturalBoundary(text, minCut, hardEnd);
    // На жёстком срезе не рассекаем суррогатную пару UTF-16 (эмодзи) посередине (#1269).
    const cut =
      rawCut > start + 1 &&
      rawCut < text.length &&
      text.charCodeAt(rawCut - 1) >= 0xd800 &&
      text.charCodeAt(rawCut - 1) <= 0xdbff
        ? rawCut - 1
        : rawCut;
    const piece = text.slice(start, cut).trim();
    if (piece.length > 0) result.push(piece);

    // Сдвигаемся вперёд с перекрытием `safeOverlap`, гарантируя строгий прогресс и целостность UTF-16.
    const nextStart = Math.max(start + 1, cut - safeOverlap);
    let aligned = advanceToWordStart(text, nextStart, cut);
    // Low surrogate (\uDC00–\uDFFF) в начале перекрытия пропускаем, чтобы не получить битый UTF-8/JSON (#1269).
    if (aligned < text.length) {
      const firstCode = text.charCodeAt(aligned);
      if (firstCode >= 0xdc00 && firstCode <= 0xdfff) {
        aligned += 1;
      }
    }
    start = aligned;
  }

  return result;
}
