import { openAsBlob } from 'node:fs';
import { performance } from 'node:perf_hooks';

import type {
  OcrImageInput,
  OcrPdfInfoInput,
  OcrPdfNativeTextInput,
  OcrPdfNativeTextResult,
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
/** Потолок размера JSON-ответа нативного текста PDF (`/v1/ocr/pdf-text`, 8 МБ, #1899). */
export const MAX_PDF_TEXT_RESPONSE_BYTES = 8 * 1024 * 1024;
/** Максимальный таймаут лёгкого запроса `/v1/ocr/pdf-info` (мс): быстрый подсчёт страниц без рендера. */
export const PDF_INFO_MAX_TIMEOUT_MS = 30_000;
/** Таймаут нативного извлечения текста крупного PDF через `pypdfium2` (90 с, #1899). */
export const PDF_TEXT_MAX_TIMEOUT_MS = 90_000;

/** HTTP-ошибка сервиса `nodus_ocr` со статус-кодом для различения 4xx (терминальных) и 5xx (ретраемых). */
export class OcrHttpError extends Error {
  constructor(readonly status: number) {
    super(`OCR server responded with HTTP ${status}`);
    this.name = 'OcrHttpError';
  }
}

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

/** Создаёт `Blob` из `Buffer` или потоково с диска (`openAsBlob`, 0 МБ RAM в V8, #1899). */
async function sourceToBlob(
  source: { buffer?: Buffer; filePath?: string },
  mime: string,
): Promise<Blob> {
  if (source.filePath) {
    return openAsBlob(source.filePath, { type: mime });
  }
  if (!source.buffer) {
    throw new Error('OCR input requires either buffer or filePath');
  }
  return bufferToBlob(source.buffer, mime);
}
function bufferToBlob(buffer: Buffer, mime: string): Blob {
  // Buffer в Node.js живёт на ArrayBuffer (не SharedArrayBuffer); передаём view без лишней промежуточной копии.
  const view = new Uint8Array(buffer.buffer as ArrayBuffer, buffer.byteOffset, buffer.byteLength);
  return new Blob([view], { type: mime });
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
    const parsedUrl = new URL(config.baseUrl);
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      throw new Error(`OCR baseUrl must use http: or https: protocol (got ${parsedUrl.protocol})`);
    }
    this.baseUrl = config.baseUrl.replace(/\/+$/, '');
    this.authToken = config.authToken;
    this.timeoutMs = config.timeoutMs;
  }

  isAvailable(): boolean {
    return true;
  }

  async recognizeImage(input: OcrImageInput): Promise<OcrResult> {
    const form = new FormData();
    form.append('file', bufferToBlob(input.buffer, input.mime), input.filename);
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
    form.append('file', await sourceToBlob(input, 'application/pdf'), input.filename);
    form.append('pages', input.pages.join(','));
    if (input.dpi !== undefined) {
      form.append('dpi', String(input.dpi));
    }
    return this.postForm(`${this.baseUrl}/v1/ocr/pdf-pages`, form, input.signal);
  }

  /** Быстро запрашивает общее число страниц PDF через `/v1/ocr/pdf-info` (`pypdfium2`). */
  async inspectPdfPages(input: OcrPdfInfoInput): Promise<number> {
    const form = new FormData();
    form.append('file', await sourceToBlob(input, 'application/pdf'), input.fileName);
    const { parsed } = await this.postFormJson(
      `${this.baseUrl}/v1/ocr/pdf-info`,
      form,
      input.signal,
      Math.min(this.timeoutMs, PDF_INFO_MAX_TIMEOUT_MS),
    );
    const totalPages = parsed.totalPages;
    if (typeof totalPages !== 'number' || !Number.isInteger(totalPages) || totalPages < 0) {
      throw new Error('OCR server returned invalid pdf-info payload (missing totalPages)');
    }
    return totalPages;
  }

  /** Потоково извлекает нативный текстовый слой PDF через `/v1/ocr/pdf-text` (`pypdfium2`, #1899). */
  async extractPdfText(input: OcrPdfNativeTextInput): Promise<OcrPdfNativeTextResult> {
    const form = new FormData();
    form.append('file', await sourceToBlob(input, 'application/pdf'), input.fileName);
    if (input.maxPages !== undefined) {
      form.append('max_pages', String(input.maxPages));
    }
    const { parsed, elapsedMs } = await this.postFormJson(
      `${this.baseUrl}/v1/ocr/pdf-text`,
      form,
      input.signal,
      Math.min(this.timeoutMs, PDF_TEXT_MAX_TIMEOUT_MS),
      MAX_PDF_TEXT_RESPONSE_BYTES,
    );
    const rawPages = Array.isArray(parsed.pages) ? (parsed.pages as RawOcrPage[]) : null;
    if (!rawPages) {
      throw new Error('OCR server returned invalid pdf-text payload (missing pages)');
    }
    const pages = rawPages
      .filter((p) => typeof p?.page === 'number' && Number.isInteger(p.page) && p.page >= 1)
      .map((p) => ({ page: p.page as number, text: typeof p.text === 'string' ? p.text : '' }));
    const totalPages =
      typeof parsed.totalPages === 'number' && Number.isInteger(parsed.totalPages)
        ? parsed.totalPages
        : pages.length;
    const resolvedElapsed =
      typeof parsed.elapsedMs === 'number' && Number.isFinite(parsed.elapsedMs)
        ? parsed.elapsedMs
        : elapsedMs;
    return { totalPages, pages, elapsedMs: resolvedElapsed };
  }

  /** Выполняет авторизованный POST-запрос и разбирает JSON-ответ распознавания страниц. */
  private async postForm(
    url: string,
    form: FormData,
    externalSignal?: AbortSignal,
  ): Promise<OcrResult> {
    const { parsed, elapsedMs } = await this.postFormJson(url, form, externalSignal);
    return parseOcrPayload(parsed, elapsedMs);
  }

  /** Выполняет авторизованный POST-запрос с FormData и безопасно парсит ограниченный JSON. */
  private async postFormJson(
    url: string,
    form: FormData,
    externalSignal?: AbortSignal,
    timeoutMs: number = this.timeoutMs,
    maxResponseBytes: number = MAX_OCR_RESPONSE_BYTES,
  ): Promise<{ parsed: RawOcrResponse; elapsedMs: number }> {
    const started = performance.now();
    const headers: Record<string, string> = {};
    if (this.authToken) {
      headers.Authorization = `Bearer ${this.authToken}`;
    }

    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const signal = externalSignal
      ? AbortSignal.any([externalSignal, timeoutSignal])
      : timeoutSignal;

    const response = await this.fetchFn(url, {
      method: 'POST',
      headers,
      body: form,
      signal,
      redirect: 'error',
    });

    if (!response.ok) {
      // Отменяем поток ответа для возврата сокета в пул undici, не раскрывая тело в ошибке (#1264).
      await response.body?.cancel().catch(() => undefined);
      throw new OcrHttpError(response.status);
    }

    const rawBody = await readBoundedResponseText(response, maxResponseBytes);
    let parsed: RawOcrResponse;
    try {
      parsed = JSON.parse(rawBody) as RawOcrResponse;
    } catch {
      throw new Error('OCR server returned invalid JSON payload');
    }
    const elapsedMs = Math.max(0, Math.round(performance.now() - started));
    return { parsed, elapsedMs };
  }
}
