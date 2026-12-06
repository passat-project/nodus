/**
 * Векторная математика, калибровка скоров кросс-энкодера и ограниченное чтение HTTP-ответов (#1251).
 */

/**
 * Обрезает вектор до целевой размерности `targetDim` (Matryoshka Representation Learning,
 * например Qwen3-Embedding 2560d → 1024d) и выполняет строгую L2-нормализацию (`||v||_2 = 1`).
 */
export function truncateAndNormalizeVector(vec: readonly number[], targetDim: number): number[] {
  if (!Number.isInteger(targetDim) || targetDim <= 0) {
    throw new Error(`Некорректная целевая размерность вектора: ${targetDim}`);
  }
  if (vec.length < targetDim) {
    throw new Error(
      `Размерность вектора от модели (${vec.length}) меньше ожидаемой (${targetDim})`,
    );
  }
  const sliced = new Array<number>(targetDim);
  let sumSq = 0;
  for (let i = 0; i < targetDim; i++) {
    const value = vec[i]!;
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new Error(`Невалидный компонент вектора в позиции ${i}`);
    }
    sliced[i] = value;
    sumSq += value * value;
  }
  const norm = Math.sqrt(sumSq);
  if (!Number.isFinite(norm) || norm <= 1e-12) {
    throw new Error('Нулевая L2-норма вектора эмбеддинга');
  }
  for (let i = 0; i < targetDim; i++) {
    sliced[i] = sliced[i]! / norm;
  }
  return sliced;
}

/**
 * Численно устойчивая логистическая функция `sigmoid(x) = 1 / (1 + e^-x)` в `[0, 1]`.
 * Преобразует неограниченные сырые логиты кросс-энкодера (`bge-reranker-v2-m3`) в вероятность.
 */
export function sigmoid(logit: number): number {
  if (!Number.isFinite(logit)) return 0;
  if (logit >= 0) {
    const z = Math.exp(-logit);
    return 1 / (1 + z);
  }
  const z = Math.exp(logit);
  return z / (1 + z);
}

/**
 * Калибрует сырую оценку реранкера в `[0, 1]`:
 * - `'logit'` (по умолчанию для `llama-server` + `bge-reranker-v2-m3`): применяет `sigmoid`;
 * - `'probability'` (если провайдер уже отдаёт `[0, 1]`): ограничивает интервалом `[0, 1]`.
 */
export function normalizeRerankScore(raw: number, mode: 'logit' | 'probability' = 'logit'): number {
  if (!Number.isFinite(raw)) return 0;
  const score = mode === 'probability' ? raw : sigmoid(raw);
  return Math.max(0, Math.min(1, score));
}

/**
 * Сериализует L2-нормализованный вектор в текстовый литерал `pgvector` (`[v0,v1,...]`)
 * с проверкой конечных чисел (защита от NaN/Infinity и инъекций в SQL-параметре).
 */
export function toPgVectorLiteral(vec: readonly number[]): string {
  if (vec.length === 0) {
    throw new Error('Пустой вектор нельзя сериализовать для pgvector');
  }
  const parts = new Array<string>(vec.length);
  for (let i = 0; i < vec.length; i++) {
    const v = vec[i]!;
    if (typeof v !== 'number' || !Number.isFinite(v)) {
      throw new Error(`Неконечное значение вектора в позиции ${i}`);
    }
    parts[i] = Number(v.toFixed(7)).toString();
  }
  return `[${parts.join(',')}]`;
}

/**
 * Безопасно режет строку по границе UTF-16 без разрыва суррогатной пары эмодзи (#1269),
 * чтобы JSON в `llama-server` (`nlohmann::json`) никогда не получал одиночный high surrogate.
 */
export function safeUtf16Slice(text: string, maxUnits: number): string {
  if (maxUnits <= 0) return '';
  if (text.length <= maxUnits) return text;
  const last = text.charCodeAt(maxUnits - 1);
  return last >= 0xd800 && last <= 0xdbff ? text.slice(0, maxUnits - 1) : text.slice(0, maxUnits);
}

/**
 * Безопасно читает тело HTTP-ответа потоком с жёстким потолком байт (защита от OOM).
 */
export async function readBoundedResponseText(
  response: Response,
  maxBytes: number,
  label: string,
): Promise<string> {
  const declared = Number(response.headers.get('content-length') ?? '');
  if (Number.isFinite(declared) && declared > maxBytes) {
    // Отменяем поток ответа до броска, чтобы undici вернул keep-alive сокет в пул (#1264).
    await response.body?.cancel().catch(() => undefined);
    throw new Error(`${label} response exceeds ${maxBytes} bytes`);
  }
  if (!response.body) {
    const text = await response.text();
    if (Buffer.byteLength(text, 'utf8') > maxBytes) {
      throw new Error(`${label} response exceeds ${maxBytes} bytes`);
    }
    return text;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error(`${label} response exceeds ${maxBytes} bytes`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString('utf8');
}
