import {
  Inject,
  Injectable,
  Optional,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import type { OcrSourceKind } from '@nodus/contracts';
import { PinoLogger } from 'nestjs-pino';

import { OCR_PROVIDER, type OcrProvider } from '../../../core/ports/ocr-provider.port.js';
import { isWorkersDisabled } from '../../../core/redis/bullmq-helpers.js';
import { FILE_OCR_CONFIG, type FileOcrConfig } from './file-ocr.config.js';
import { FileOcrAutonomyRepository } from './file-ocr-autonomy.repository.js';
import { FileOcrQueue } from './file-ocr.queue.js';

/** Интервал фонового добора хвостов OCR (15 минут). */
const OCR_SWEEP_INTERVAL_MS = 15 * 60_000;
/** Мягкая пауза перед первым прогоном после старта API (2 минуты). */
const OCR_SWEEP_INITIAL_DELAY_MS = 2 * 60_000;
/** Сколько тиков пропустить после пустого прохода (backoff 15 → 60 мин в установившемся режиме). */
const IDLE_BACKOFF_TICKS = 3;
/** Порог глубины очереди `file-ocr`, ниже которого свипер подбрасывает следующую пачку. */
export const OCR_SWEEP_LOW_WATERMARK = 200;
/** Размер одной пачки авто-добора OCR. */
export const OCR_SWEEP_BATCH_SIZE = 100;
/** Предохранитель общей глубины очереди `file-ocr` для защиты Redis от OOM (#1861, #1941). */
export const OCR_SWEEP_MAX_TOTAL_QUEUE = 150_000;

/** Приоритетные деловые источники, которые не должны голодать за хвостом картинок чатов (#1941). */
const PRIORITY_DOC_SOURCES: readonly string[] = ['letter', 'kb', 'task', 'project'];
/** Источники вложений чатов (обрабатываются только когда общая глубина очереди < 200). */
const CHAT_SOURCES: readonly string[] = ['direct_chat', 'group_chat', 'letter_chat'];

/** Определяет `OcrSourceKind` по источнику и категории из `file_usage_index`. */
export function mapUsageToOcrSourceKind(source: string, category: string): OcrSourceKind {
  if (source === 'letter') return 'letter';
  if (source === 'kb' || source === 'task' || source === 'project') return 'document';
  return category === 'image' ? 'chat_image' : 'chat_doc';
}

/**
 * Автономный фоновый добор хвостов OCR (`file-ocr`, #1899):
 * раз в 15 минут (60 минут в простое) проверяет глубину очереди BullMQ fail-closed — если
 * Redis готов и глубина `< 200`, подбирает до 100 неконфиденциальных файлов без готового
 * `file_text_extracts` или с зависшими `pending`-страницами > 30 мин.
 * Использует строго таблицы модуля `files` через `FileOcrAutonomyRepository` (I3);
 * финальную проверку приватности выполняет `FileOcrService.processTriage` (ADR-0050).
 */
@Injectable()
export class FileOcrAutonomySweeper implements OnModuleInit, OnModuleDestroy {
  private initTimer: ReturnType<typeof setTimeout> | null = null;
  private intervalTimer: ReturnType<typeof setInterval> | null = null;
  private running = false;
  private idleSkipRemaining = 0;

  constructor(
    @Inject(FILE_OCR_CONFIG) private readonly config: FileOcrConfig,
    private readonly repository: FileOcrAutonomyRepository,
    private readonly queue: FileOcrQueue,
    private readonly logger: PinoLogger,
    @Optional() @Inject(OCR_PROVIDER) private readonly ocr?: OcrProvider,
  ) {
    this.logger.setContext(FileOcrAutonomySweeper.name);
  }

  onModuleInit(): void {
    const enabled = process.env.OCR_AUTO_BACKFILL_ENABLED?.trim().toLowerCase();
    if (
      enabled === 'false' ||
      enabled === '0' ||
      isWorkersDisabled() ||
      (this.ocr && !this.ocr.isAvailable())
    ) {
      return;
    }
    this.initTimer = setTimeout(() => {
      void this.sweepOnce();
      this.intervalTimer = setInterval(() => {
        if (this.idleSkipRemaining > 0) {
          this.idleSkipRemaining -= 1;
          return;
        }
        void this.sweepOnce();
      }, OCR_SWEEP_INTERVAL_MS);
      this.intervalTimer.unref?.();
    }, OCR_SWEEP_INITIAL_DELAY_MS);
    this.initTimer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.initTimer) clearTimeout(this.initTimer);
    if (this.intervalTimer) clearInterval(this.intervalTimer);
    this.initTimer = null;
    this.intervalTimer = null;
  }

  /** Один идемпотентный цикл добора хвоста OCR с fail-closed backpressure и анти-голоданием рабочих документов (#1899, #1941). */
  async sweepOnce(): Promise<number> {
    if (this.running || (this.ocr && !this.ocr.isAvailable())) return 0;
    this.running = true;
    try {
      const totalPending = await this.queue.getPendingCount();
      if (totalPending === null || totalPending >= OCR_SWEEP_MAX_TOTAL_QUEUE) return 0;

      let allowedSources: readonly string[];
      let effectivePending: number;
      if (totalPending < OCR_SWEEP_LOW_WATERMARK) {
        allowedSources = this.config.chatEnabled
          ? [...PRIORITY_DOC_SOURCES, ...CHAT_SOURCES]
          : PRIORITY_DOC_SOURCES;
        effectivePending = totalPending;
      } else {
        // Даже при длинном хвосте картинок чата (priority=20) добираем приоритетные документы
        // писем, БЗ, задач и проектов (priority=1..5), учитывая и их производные хвостовые чанки
        // многостраничных PDF (`tail`, priority=10): иначе хвост `priority=10` копится без backpressure
        // и старше 30 мин вызывает повторный triage тех же `partial`-файлов (#1941).
        const highPrioTargets = [
          this.config.priorities?.letter ?? 1,
          this.config.priorities?.document ?? 5,
          this.config.priorities?.tail ?? 10,
        ];
        const highPrioPending =
          typeof this.queue.getPendingCountForPriorities === 'function'
            ? await this.queue.getPendingCountForPriorities(highPrioTargets)
            : null;
        if (highPrioPending === null || highPrioPending >= OCR_SWEEP_LOW_WATERMARK) return 0;
        allowedSources = PRIORITY_DOC_SOURCES;
        effectivePending = highPrioPending;
      }

      const batchLimit = Math.min(OCR_SWEEP_BATCH_SIZE, OCR_SWEEP_LOW_WATERMARK - effectivePending);
      if (batchLimit <= 0) return 0;

      const rows = await this.repository.findCandidates({
        maxFileBytes: this.config.maxFileBytes,
        maxInMemoryFileBytes: this.config.maxInMemoryFileBytes,
        allowedSources,
        limit: batchLimit,
      });

      if (rows.length === 0) {
        this.idleSkipRemaining = IDLE_BACKOFF_TICKS;
        return 0;
      }
      this.idleSkipRemaining = 0;

      let enqueued = 0;
      for (const row of rows) {
        const sourceKind = mapUsageToOcrSourceKind(row.source, row.category);
        await this.queue.enqueueTriage(row.fileId, sourceKind, row.version);
        enqueued += 1;
      }
      if (enqueued > 0) {
        this.logger.info(
          {
            enqueued,
            pendingBefore: totalPending,
            priorityOnly: totalPending >= OCR_SWEEP_LOW_WATERMARK,
          },
          'Авто-добор OCR поставил пачку файлов',
        );
      }
      return enqueued;
    } catch (error) {
      this.logger.warn({ err: error }, 'Ошибка фонового авто-добора OCR');
      return 0;
    } finally {
      this.running = false;
    }
  }
}
