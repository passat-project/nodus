import { performance } from 'node:perf_hooks';

import type {
  SttProvider,
  SttTranscribeInput,
  SttTranscribeResult,
} from '../ports/stt-provider.port.js';
import { SttLimiter } from './stt-limiter.js';

/** Параметры HTTP-клиента OpenAI-совместимого локального STT-сервера (#1241). */
export interface HttpOpenAiSttConfig {
  /** Базовый URL сервера без завершающего слэша (например `http://nodus_stt:9007`). */
  baseUrl: string;
  /** Необязательный Bearer-токен (`AUTH_TOKEN` контейнера `nodus_stt`). */
  authToken?: string;
  /** Имя модели распознавания (например `gigaam-v3-e2e-ctc`). */
  model: string;
  /** Таймаут HTTP-запроса (мс) — с запасом под холодный старт модели. */
  timeoutMs: number;
}

/** Потолок размера JSON-ответа от STT-сервера (512 КБ — защита от OOM на аномальном ответе). */
export const MAX_STT_RESPONSE_BYTES = 512 * 1024;

/** Ожидаемый JSON-ответ эндпоинта `POST /v1/audio/transcriptions`. */
interface OpenAiTranscriptionResponse {
  text?: unknown;
  language?: unknown;
}

/**
 * Потоково читает тело HTTP-ответа STT с жёстким лимитом в байтах:
 * при превышении `MAX_STT_RESPONSE_BYTES` немедленно отменяет чтение потока
 * и бросает ошибку, не раздувая память воркера.
 */
async function readBoundedResponseText(response: Response, maxBytes: number): Promise<string> {
  const contentLength = Number(response.headers?.get?.('content-length'));
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    // Явно отменяем нечитаемый поток, чтобы освободить keep-alive сокет undici (#1431).
    await response.body?.cancel().catch(() => undefined);
    throw new Error(`STT response exceeds ${maxBytes} bytes`);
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
          throw new Error(`STT response exceeds ${maxBytes} bytes`);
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
    throw new Error(`STT response exceeds ${maxBytes} bytes`);
  }
  return fallbackText;
}

/**
 * Реализация `SttProvider` поверх OpenAI-совместимого HTTP API локального
 * контейнера `nodus_stt` (`vvpreo/up-and-run-stt`, GigaAM v3 ONNX CUDA, I11/I13).
 * Отправляет аудио напрямую из `Buffer` через `FormData`/`Blob` без записи
 * временных файлов на диск.
 */
export class HttpOpenAiSttProvider implements SttProvider {
  private readonly endpointUrl: string;
  private readonly authToken?: string;
  private readonly model: string;
  private readonly timeoutMs: number;

  constructor(
    config: HttpOpenAiSttConfig,
    private readonly fetchFn: typeof fetch = fetch,
    private readonly limiter: SttLimiter = new SttLimiter(),
  ) {
    const parsedUrl = new URL(config.baseUrl);
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      throw new Error(`STT baseUrl must use http: or https: protocol (got ${parsedUrl.protocol})`);
    }
    this.endpointUrl = `${config.baseUrl.replace(/\/+$/, '')}/v1/audio/transcriptions`;
    this.authToken = config.authToken;
    this.model = config.model;
    this.timeoutMs = config.timeoutMs;
  }

  isAvailable(): boolean {
    return true;
  }

  tryAcquire(): boolean {
    return this.limiter.tryAcquire();
  }

  release(): void {
    this.limiter.release();
  }

  async transcribe(input: SttTranscribeInput): Promise<SttTranscribeResult> {
    await this.limiter.acquire();
    try {
      return await this.transcribeHeld(input);
    } finally {
      this.limiter.release();
    }
  }

  async transcribeHeld(input: SttTranscribeInput): Promise<SttTranscribeResult> {
    const started = performance.now();
    const form = new FormData();
    // Копируем в ArrayBuffer-backed Uint8Array для строгой совместимости с BlobPart.
    const bytes = new Uint8Array(input.audio.byteLength);
    bytes.set(input.audio);
    form.append('file', new Blob([bytes], { type: input.mime }), input.filename);
    form.append('model', this.model);
    form.append('language', input.language ?? 'ru');
    form.append('response_format', 'json');

    const headers: Record<string, string> = {};
    if (this.authToken) {
      headers.Authorization = `Bearer ${this.authToken}`;
    }

    const response = await this.fetchFn(this.endpointUrl, {
      method: 'POST',
      headers,
      body: form,
      signal: AbortSignal.timeout(this.timeoutMs),
      redirect: 'error',
    });

    if (!response.ok) {
      // Дренируем/отменяем тело ошибки для возврата сокета в пул undici (#1431).
      await response.body?.cancel().catch(() => undefined);
      // Не логируем заголовки и тело с возможными внутренними деталями, только статус.
      throw new Error(`STT server responded with HTTP ${response.status}`);
    }

    const rawBody = await readBoundedResponseText(response, MAX_STT_RESPONSE_BYTES);
    let data: OpenAiTranscriptionResponse;
    try {
      data = JSON.parse(rawBody) as OpenAiTranscriptionResponse;
    } catch {
      throw new Error('STT server returned invalid JSON payload');
    }
    if (!data || typeof data.text !== 'string') {
      throw new Error('STT server returned invalid response payload (missing text)');
    }

    const durationMs = Math.max(0, Math.round(performance.now() - started));
    const detectedLanguage =
      typeof data.language === 'string' && data.language.trim().length > 0
        ? data.language.trim()
        : undefined;

    return {
      text: data.text.trim(),
      ...(detectedLanguage ? { detectedLanguage } : {}),
      durationMs,
    };
  }
}
