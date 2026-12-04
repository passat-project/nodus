import { performance } from 'node:perf_hooks';

import type {
  SttProvider,
  SttTranscribeInput,
  SttTranscribeResult,
} from '../ports/stt-provider.port.js';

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

/** Ожидаемый JSON-ответ эндпоинта `POST /v1/audio/transcriptions`. */
interface OpenAiTranscriptionResponse {
  text?: unknown;
  language?: unknown;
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
  ) {
    this.endpointUrl = `${config.baseUrl.replace(/\/+$/, '')}/v1/audio/transcriptions`;
    this.authToken = config.authToken;
    this.model = config.model;
    this.timeoutMs = config.timeoutMs;
  }

  isAvailable(): boolean {
    return true;
  }

  async transcribe(input: SttTranscribeInput): Promise<SttTranscribeResult> {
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
    });

    if (!response.ok) {
      // Не логируем заголовки и тело с возможными внутренними деталями, только статус.
      throw new Error(`STT server responded with HTTP ${response.status}`);
    }

    const data = (await response.json()) as OpenAiTranscriptionResponse;
    if (typeof data.text !== 'string') {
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
