import { Worker } from 'node:worker_threads';

import { FILE_TEXT_LIMITS, FileTextError } from './file-text.config.js';
import type {
  AttachmentTextKind,
  ExtractedAttachmentText,
  ParseAttachmentOptions,
} from './file-text.parse.js';

/**
 * Разбор вложения в отдельном потоке (#922, ADR-0050 п. 7).
 *
 * PDF.js и синхронная распаковка DOCX — CPU-работа. В event loop API даже
 * «быстрый» разбор крафтового файла останавливает все маршруты портала
 * (security-ревью 18.11.2026), а `setTimeout` не прерывает синхронные фазы.
 * Поэтому разбор живёт в `worker_threads`: таймаут и обрыв запроса УБИВАЮТ
 * поток (`terminate`), а не просто отвечают 504 впустую.
 *
 * Поток создаётся на одно извлечение: извлечения редки (10/мин на сотрудника,
 * до 3 весовых слотов на процесс), а плата за старт (~30–50 мс) меньше риска
 * держать в памяти документ прошлого запроса. Для передачи создаётся ровно одна
 * отчуждаемая копия (`transferList`), чтобы не клонировать буфер при structured
 * clone и сохранить исходный `buffer` у вызывающего (например для fallback OCR).
 */

/** Максимальное число весовых слотов одновременно активных worker-потоков разбора в процессе API. */
export const MAX_CONCURRENT_WORKERS = 3;
/** Вес тяжёлого файла (> 20 МБ): занимает 2 из 3 слотов — два тяжёлых сериализуются, 1 слот свободен для лёгких. */
export const HEAVY_WORKER_WEIGHT = 2;
/** Вес обычного файла (≤ 20 МБ): занимает 1 слот и проходит параллельно с фоновым тяжёлым PDF. */
export const LIGHT_WORKER_WEIGHT = 1;
/** Порог тяжёлого файла (20 МБ): занимает `HEAVY_WORKER_WEIGHT` слотов во избежание OOM. */
export const HEAVY_FILE_THRESHOLD_BYTES = 20 * 1024 * 1024;
/** Потолок old-gen кучи воркера для тяжёлого файла (> 20 МБ): 1 тяжёлый + 1 лёгкий укладываются в `mem_limit: 2560m`. */
export const HEAVY_WORKER_OLD_GEN_MB = 448;
/** Потолок old-gen кучи воркера для обычного файла (≤ 20 МБ): 3 лёгких ≤ 1248 МБ (< 1.25 ГБ запаса API). */
export const LIGHT_WORKER_OLD_GEN_MB = 352;
/** Потолок young-gen кучи worker-потока PDF.js/DOCX. */
const WORKER_YOUNG_GEN_MB = 64;

interface SemaphoreWaiter {
  weight: number;
  resolve: () => void;
  cleanup: () => void;
}

/** Максимум лёгких обходов подряд перед ожидающим в голове очереди тяжёлым воркером (anti-starvation). */
const MAX_LIGHT_BYPASS = 1;

/**
 * Единый процессный взвешенный семафор для `worker_threads` разбора файлов.
 * Гарантирует суммарный вес не более `MAX_CONCURRENT_WORKERS` (3): тяжёлый файл > 20 МБ
 * (`HEAVY_WORKER_WEIGHT = 2`) оставляет 1 резервный слот лёгкому интерактивному `/files/:id/text`
 * (`LIGHT_WORKER_WEIGHT = 1`). При ожидающем тяжёлом в голове очереди лёгкий запрос может обойти
 * его не более `MAX_LIGHT_BYPASS` (1) раза подряд — это одновременно устраняет head-of-line
 * блокировку на 3-м слоте и гарантирует отсутствие голодания (starvation) тяжёлого PDF под потоком лёгких.
 */
class WeightedWorkerSemaphore {
  private used = 0;
  /** Счётчик последовательных лёгких обходов стоящего в голове очереди тяжёлого запроса. */
  private lightBypassCount = 0;
  private readonly queue: SemaphoreWaiter[] = [];

  constructor(private readonly capacity: number) {}

  /**
   * Захватывает `weight` слотов. При пустой очереди — синхронно, если хватает ёмкости; при ожидающем
   * в голове тяжёлом — разрешает лёгкому не более `MAX_LIGHT_BYPASS` обхода подряд, иначе ставит в очередь.
   * При срабатывании `signal` снимается из очереди с `FILE_TEXT_TIMEOUT`.
   */
  acquire(weight: number, signal?: AbortSignal): Promise<void> | null {
    if (signal?.aborted) return Promise.reject(new FileTextError('FILE_TEXT_TIMEOUT'));
    if (this.queue.length === 0) {
      if (this.used + weight <= this.capacity) {
        this.used += weight;
        this.lightBypassCount = 0;
        return null;
      }
    } else {
      const head = this.queue[0]!;
      const hasEarlierSameOrLighter = this.queue.some((waiter) => waiter.weight <= weight);
      if (
        !hasEarlierSameOrLighter &&
        weight < head.weight &&
        this.lightBypassCount < MAX_LIGHT_BYPASS &&
        this.used + weight <= this.capacity
      ) {
        this.used += weight;
        this.lightBypassCount += 1;
        return null;
      }
    }
    return new Promise<void>((resolve, reject) => {
      const onAbort = (): void => {
        const index = this.queue.indexOf(waiter);
        if (index >= 0) {
          this.queue.splice(index, 1);
          if (index === 0) this.lightBypassCount = 0;
        }
        this.drain();
        reject(new FileTextError('FILE_TEXT_TIMEOUT'));
      };
      const waiter: SemaphoreWaiter = {
        weight,
        resolve,
        cleanup: () => signal?.removeEventListener('abort', onAbort),
      };
      this.queue.push(waiter);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  /** Освобождает `weight` слотов и выдаёт освободившиеся слоты ожидающим в порядке очереди. */
  release(weight: number): void {
    this.used = Math.max(0, this.used - weight);
    this.drain();
  }

  /**
   * Проходит очередь от головы к хвосту: при достаточной ёмкости запускает голову очереди и сбрасывает
   * `lightBypassCount`; если голова (тяжёлый) не помещается, разрешает обход более лёгкому ожидающему
   * не более `MAX_LIGHT_BYPASS` (1) раза подряд, после чего остальные лёгкие ждут запуска тяжёлого.
   */
  private drain(): void {
    let i = 0;
    while (i < this.queue.length && this.used < this.capacity) {
      const candidate = this.queue[i]!;
      if (i === 0) {
        if (this.used + candidate.weight <= this.capacity) {
          this.queue.splice(0, 1);
          this.used += candidate.weight;
          this.lightBypassCount = 0;
          candidate.cleanup();
          candidate.resolve();
        } else if (this.lightBypassCount >= MAX_LIGHT_BYPASS) {
          break;
        } else {
          i += 1;
        }
        continue;
      }
      if (this.lightBypassCount >= MAX_LIGHT_BYPASS) break;
      const head = this.queue[0]!;
      if (candidate.weight < head.weight && this.used + candidate.weight <= this.capacity) {
        this.queue.splice(i, 1);
        this.used += candidate.weight;
        this.lightBypassCount += 1;
        candidate.cleanup();
        candidate.resolve();
      } else {
        i += 1;
      }
    }
    if (this.queue.length === 0) {
      this.lightBypassCount = 0;
    }
  }
}

/** Общий на процесс API семафор worker-потоков PDF.js/DOCX (защита 2.5 ГБ контейнера от OOM). */
const workerSemaphore = new WeightedWorkerSemaphore(MAX_CONCURRENT_WORKERS);

interface WorkerReply {
  ok: boolean;
  value?: ExtractedAttachmentText;
  code?: string;
}

export async function runExtractionInWorker(
  buffer: Buffer,
  kind: AttachmentTextKind,
  signal?: AbortSignal,
  options?: ParseAttachmentOptions,
): Promise<ExtractedAttachmentText> {
  if (signal?.aborted) throw new FileTextError('FILE_TEXT_TIMEOUT');
  const effectiveTimeoutMs =
    typeof options?.timeoutMs === 'number' &&
    Number.isFinite(options.timeoutMs) &&
    options.timeoutMs > 0
      ? options.timeoutMs
      : FILE_TEXT_LIMITS.timeoutMs;
  const deadline = Date.now() + effectiveTimeoutMs;
  // Ожидание слота семафора ограничено общим `effectiveTimeoutMs`, чтобы интерактивные
  // запросы не висели до 90 с за фоновым триажем тяжёлого PDF (#1269).
  const waitSignal = signal
    ? AbortSignal.any([signal, AbortSignal.timeout(effectiveTimeoutMs)])
    : AbortSignal.timeout(effectiveTimeoutMs);
  const isHeavy = buffer.byteLength > HEAVY_FILE_THRESHOLD_BYTES;
  const weight = isHeavy ? HEAVY_WORKER_WEIGHT : LIGHT_WORKER_WEIGHT;
  const maxOldGenerationSizeMb = isHeavy ? HEAVY_WORKER_OLD_GEN_MB : LIGHT_WORKER_OLD_GEN_MB;
  const waitSlot = workerSemaphore.acquire(weight, waitSignal);
  if (waitSlot) await waitSlot;
  try {
    const remainingMs = deadline - Date.now();
    if (signal?.aborted || remainingMs <= 0) throw new FileTextError('FILE_TEXT_TIMEOUT');
    // Единственная копия в собственный ArrayBuffer для zero-copy переноса в воркер
    // через `transferList` (исходный `buffer` вызывающего не отчуждается).
    const bytes = new Uint8Array(buffer.byteLength);
    bytes.set(buffer);
    const worker = new Worker(new URL('./file-text.worker.js', import.meta.url), {
      workerData: { kind, bytes, ...(options ? { options } : {}) },
      transferList: [bytes.buffer],
      // Потолок кучи воркера: PDF.js распаковывает потоки без своего лимита, и
      // без resourceLimits OOM воркера мог уронить весь процесс API. При
      // превышении поток получает ERR_WORKER_OUT_OF_MEMORY и уничтожается.
      resourceLimits: { maxOldGenerationSizeMb, maxYoungGenerationSizeMb: WORKER_YOUNG_GEN_MB },
    });
    try {
      return await waitForWorker(worker, signal, remainingMs);
    } finally {
      // Успех: поток уже закрыт; таймаут/обрыв — terminate освобождает CPU и
      // память немедленно ДО отдачи слота семафора следующему воркеру.
      await worker.terminate().catch(() => undefined);
    }
  } finally {
    workerSemaphore.release(weight);
  }
}

/** Ожидает ответ воркера с учётом пользовательского таймаута (`customTimeoutMs`) и `AbortSignal`. */
function waitForWorker(
  worker: Worker,
  signal?: AbortSignal,
  customTimeoutMs?: number,
): Promise<ExtractedAttachmentText> {
  return new Promise<ExtractedAttachmentText>((resolve, reject) => {
    let settled = false;
    const finish = (error: FileTextError | null, value?: ExtractedAttachmentText): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if (error) reject(error);
      else resolve(value as ExtractedAttachmentText);
    };
    const timeoutMs =
      typeof customTimeoutMs === 'number' && Number.isFinite(customTimeoutMs) && customTimeoutMs > 0
        ? customTimeoutMs
        : FILE_TEXT_LIMITS.timeoutMs;
    // Таймаут и обрыв — разные причины, для клиента обе «504»: ответ всё
    // равно некому отдавать, а работа гарантированно остановлена.
    const timer = setTimeout(() => finish(new FileTextError('FILE_TEXT_TIMEOUT')), timeoutMs);
    const onAbort = (): void => finish(new FileTextError('FILE_TEXT_TIMEOUT'));
    signal?.addEventListener('abort', onAbort, { once: true });
    worker.once('message', (reply: WorkerReply) => {
      if (reply.ok) finish(null, reply.value);
      else finish(new FileTextError(reply.code ?? 'FILE_TEXT_INVALID'));
    });
    worker.once('error', (error: Error) => {
      finish(error instanceof FileTextError ? error : new FileTextError('FILE_TEXT_INVALID'));
    });
    // Поток умер, не прислав ответ (OOM/abort): ошибка, а не зависание.
    worker.once('exit', () => finish(new FileTextError('FILE_TEXT_INVALID')));
  });
}
