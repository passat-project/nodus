import { performance } from 'node:perf_hooks';

import type {
  OcrImageInput,
  OcrPdfPagesInput,
  OcrProvider,
  OcrRecognizedPage,
  OcrResult,
} from '../ports/ocr-provider.port.js';

/** Параметры HTTP-клиента локального OCR-сервера (`nodus_ocr`, #1246). */
export interface HttpRapidOcrConfig {
  /** Базовый URL сервиса без завершающего слэша (например `http://ocr:9008`). */
  baseUrl: string;
  /** Необязательный Bearer-токен (`AUTH_TOKEN` контейнера `nodus_ocr`). */
  authToken?: string;
  /** Таймаут одного HTTP-запроса пачки страниц (мс). */
  timeoutMs: number;
}

/** Потолок размера JSON-ответа от OCR-сервера (4 МБ на пачку страниц — защита от OOM). */
export const MAX_OCR_RESPONSE_BYTES = 4 * 1024 * 1024;

interface RawOcrPage {
  page?: unknown;
  text?: unknown;
  confidence?: unknown;
  rotation?: unknown;
  error?: unknown;
  skipped?: unknown;
}

interface RawOcrResponse {
  totalPages?: unknown;
  pages?: unknown;
  elapsedMs?: unknown;
  skipped?: unknown;
}

/**
 * Потоково читает тело HTTP-ответа OCR с жёстким лимитом в байтах:
 * при превышении `maxBytes` немедленно отменяет чтение потока и бросает ошибку.
 */
async function readBoundedResponseText(response: Response, maxBytes: number): Promise<string> {
  const contentLength = Number(response.headers?.get?.('content-length'));
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    // Отменяем поток до броска, чтобы undici освободил keep-alive сокет (#1264).
    await response.body?.cancel().catch(() => undefined);
    throw new Error(`OCR response exceeds ${maxBytes} bytes`);
  }

  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel();
          throw new Error(`OCR response exceeds ${maxBytes} bytes`);
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    return Buffer.concat(chunks, total).toString('utf8');
  }

  const fallbackText =
    typeof response.text === 'function'
      ? await response.text()
      : JSON.stringify(await response.json());
  if (Buffer.byteLength(fallbackText, 'utf8') > maxBytes) {
    throw new Error(`OCR response exceeds ${maxBytes} bytes`);
  }
  return fallbackText;
}

/** Валидирует и нормализует распарсенный JSON-ответ сервиса `nodus_ocr`. */
function parseOcrPayload(raw: RawOcrResponse, fallbackElapsedMs: number): OcrResult {
  if (!raw || !Array.isArray(raw.pages)) {
    throw new Error('OCR server returned invalid response payload (missing pages)');
  }
  const pages: OcrRecognizedPage[] = [];
  for (const entry of raw.pages as RawOcrPage[]) {
    if (!entry || typeof entry !== 'object') continue;
    if (typeof entry.page !== 'number' || !Number.isInteger(entry.page) || entry.page < 1) {
      continue;
    }
    const text = typeof entry.text === 'string' ? entry.text : '';
    const rawConf =
      typeof entry.confidence === 'number' && Number.isFinite(entry.confidence)
        ? entry.confidence
        : 0;
    const confidence = Math.max(0, Math.min(1, rawConf));
    const rotation =
      entry.rotation === 90 || entry.rotation === 180 || entry.rotation === 270
        ? entry.rotation
        : 0;
    const error = typeof entry.error === 'string' && entry.error.length > 0 ? entry.error : null;
    const skipped = entry.skipped === true;
    pages.push({
      page: entry.page,
      text,
      confidence,
      rotation,
      error,
      ...(skipped ? { skipped } : {}),
    });
  }
  const totalPages =
    typeof raw.totalPages === 'number' && Number.isInteger(raw.totalPages) && raw.totalPages >= 0
      ? raw.totalPages
      : pages.length;
  const elapsedMs =
    typeof raw.elapsedMs === 'number' && Number.isFinite(raw.elapsedMs) && raw.elapsedMs >= 0
      ? Math.round(raw.elapsedMs)
      : fallbackElapsedMs;
  const skipped = raw.skipped === true;
  return { totalPages, pages, elapsedMs, ...(skipped ? { skipped } : {}) };
}

/**
 * Реализация `OcrProvider` поверх локального FastAPI-контейнера `nodus_ocr`
 * (`infra/ocr/`, RapidOCR PP-OCRv5 ONNX, I11/I13). Передаёт байты через
 * `FormData`/`Blob` без создания временных файлов на диске.
 */
export class HttpRapidOcrProvider implements OcrProvider {
  private readonly baseUrl: string;
  private readonly authToken?: string;
  private readonly timeoutMs: number;

  constructor(
    config: HttpRapidOcrConfig,
    private readonly fetchFn: typeof fetch = fetch,
  ) {
    this.baseUrl = config.baseUrl.replace(/\/+$/, '');
    this.authToken = config.authToken;
    this.timeoutMs = config.timeoutMs;
  }

  isAvailable(): boolean {
    return true;
  }

  async recognizeImage(input: OcrImageInput): Promise<OcrResult> {
    const form = new FormData();
    const bytes = new Uint8Array(input.buffer.byteLength);
    bytes.set(input.buffer);
    form.append('file', new Blob([bytes], { type: input.mime }), input.filename);
    if (input.prefilter) {
      form.append('prefilter', 'true');
    }
    return this.postForm(`${this.baseUrl}/v1/ocr/image`, form, input.signal);
  }

  async recognizePdfPages(input: OcrPdfPagesInput): Promise<OcrResult> {
    if (input.pages.length === 0) {
      return { totalPages: 0, pages: [], elapsedMs: 0 };
    }
    const form = new FormData();
    const bytes = new Uint8Array(input.buffer.byteLength);
    bytes.set(input.buffer);
    form.append('file', new Blob([bytes], { type: 'application/pdf' }), input.filename);
    form.append('pages', input.pages.join(','));
    if (input.dpi !== undefined) {
      form.append('dpi', String(input.dpi));
    }
    return this.postForm(`${this.baseUrl}/v1/ocr/pdf-pages`, form, input.signal);
  }

  /** Выполняет авторизованный POST-запрос и безопасно разбирает JSON-ответ. */
  private async postForm(
    url: string,
    form: FormData,
    externalSignal?: AbortSignal,
  ): Promise<OcrResult> {
    const started = performance.now();
    const headers: Record<string, string> = {};
    if (this.authToken) {
      headers.Authorization = `Bearer ${this.authToken}`;
    }

    const timeoutSignal = AbortSignal.timeout(this.timeoutMs);
    const signal = externalSignal
      ? AbortSignal.any([externalSignal, timeoutSignal])
      : timeoutSignal;

    const response = await this.fetchFn(url, {
      method: 'POST',
      headers,
      body: form,
      signal,
    });

    if (!response.ok) {
      // Отменяем поток ответа для возврата сокета в пул undici, не раскрывая тело в ошибке (#1264).
      await response.body?.cancel().catch(() => undefined);
      throw new Error(`OCR server responded with HTTP ${response.status}`);
    }

    const rawBody = await readBoundedResponseText(response, MAX_OCR_RESPONSE_BYTES);
    let parsed: RawOcrResponse;
    try {
      parsed = JSON.parse(rawBody) as RawOcrResponse;
    } catch {
      throw new Error('OCR server returned invalid JSON payload');
    }
    const fallbackElapsed = Math.max(0, Math.round(performance.now() - started));
    return parseOcrPayload(parsed, fallbackElapsed);
  }
}
