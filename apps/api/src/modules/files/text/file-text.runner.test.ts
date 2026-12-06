import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fake = vi.hoisted(() => {
  type Handler = (arg: unknown) => void;
  class FakeWorker {
    static instances: FakeWorker[] = [];
    readonly handlers = new Map<string, Handler[]>();
    readonly terminate = vi.fn(async () => 0);
    constructor(
      readonly url: URL,
      readonly options: unknown,
    ) {
      FakeWorker.instances.push(this);
    }
    once(event: string, handler: Handler): this {
      const list = this.handlers.get(event) ?? [];
      list.push(handler);
      this.handlers.set(event, list);
      return this;
    }
    emit(event: string, arg?: unknown): void {
      for (const handler of this.handlers.get(event) ?? []) handler(arg);
    }
  }
  return { FakeWorker };
});

vi.mock('node:worker_threads', () => ({ Worker: fake.FakeWorker }));

import { FILE_TEXT_LIMITS } from './file-text.config.js';
import {
  HEAVY_FILE_THRESHOLD_BYTES,
  HEAVY_WORKER_OLD_GEN_MB,
  HEAVY_WORKER_WEIGHT,
  LIGHT_WORKER_OLD_GEN_MB,
  LIGHT_WORKER_WEIGHT,
  MAX_CONCURRENT_WORKERS,
  runExtractionInWorker,
} from './file-text.runner.js';

/**
 * Изоляция разбора в worker-потоке (#922, ADR-0050 п. 7): крафтовый файл не
 * должен блокировать event loop API. Тест держит контракт раннера: ответ,
 * ошибка с кодом, таймаут и обрыв запроса УБИВАЮТ поток (`terminate`).
 */

const extracted = {
  kind: 'docx' as const,
  pages: [{ page: 1, text: 'Текст' }],
  totalPages: null,
  chars: 5,
  truncated: false,
  scannedPages: [],
};

const lastWorker = (): (typeof fake.FakeWorker.instances)[number] =>
  fake.FakeWorker.instances[fake.FakeWorker.instances.length - 1]!;

beforeEach(() => {
  fake.FakeWorker.instances = [];
});

afterEach(() => {
  vi.useRealTimers();
});

describe('runExtractionInWorker', () => {
  it('возвращает результат из потока и отпускает его terminate', async () => {
    const source = Buffer.from('data');
    const promise = runExtractionInWorker(source, 'docx');
    const worker = lastWorker();
    worker.emit('message', { ok: true, value: extracted });
    await expect(promise).resolves.toEqual(extracted);
    expect(worker.terminate).toHaveBeenCalled();
    expect(worker.url.pathname).toContain('file-text.worker.js');
    // Потолок кучи воркера: OOM не должен ронять процесс API; буфер передаётся через transferList.
    const opts = worker.options as {
      workerData: { bytes: Uint8Array };
      transferList: ArrayBuffer[];
      resourceLimits: { maxOldGenerationSizeMb: number; maxYoungGenerationSizeMb: number };
    };
    expect(opts.resourceLimits).toEqual({
      maxOldGenerationSizeMb: LIGHT_WORKER_OLD_GEN_MB,
      maxYoungGenerationSizeMb: 64,
    });
    expect(opts.workerData.bytes).toBeInstanceOf(Uint8Array);
    expect(opts.transferList).toEqual([opts.workerData.bytes.buffer]);
    // Исходный буфер вызывающего не отчуждается и не совпадает по ArrayBuffer с переданным.
    expect(opts.workerData.bytes.buffer).not.toBe(source.buffer);
    expect(source.toString('utf8')).toBe('data');
  });

  it('уважает переопределённый options.timeoutMs (например 90 с для фонового PDF triage)', async () => {
    vi.useFakeTimers();
    const promise = runExtractionInWorker(Buffer.from('data'), 'pdf', undefined, {
      timeoutMs: 90_000,
    });
    const worker = lastWorker();
    let rejected = false;
    const expectation = promise.catch((err: { code?: string }) => {
      rejected = true;
      return err;
    });
    await vi.advanceTimersByTimeAsync(FILE_TEXT_LIMITS.timeoutMs + 100);
    expect(rejected).toBe(false);
    expect(worker.terminate).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(90_000);
    const err = await expectation;
    expect(err).toMatchObject({ code: 'FILE_TEXT_TIMEOUT' });
    expect(worker.terminate).toHaveBeenCalled();
  });

  it('код ошибки разбора доезжает до сервиса', async () => {
    const promise = runExtractionInWorker(Buffer.from('data'), 'docx');
    const expectation = expect(promise).rejects.toMatchObject({
      code: 'FILE_TEXT_TOO_LARGE',
    });
    lastWorker().emit('message', { ok: false, code: 'FILE_TEXT_TOO_LARGE' });
    await expectation;
    expect(lastWorker().terminate).toHaveBeenCalled();
  });

  it('неизвестный ответ/падение потока — FILE_TEXT_INVALID', async () => {
    const promise = runExtractionInWorker(Buffer.from('data'), 'docx');
    const expectation = expect(promise).rejects.toMatchObject({ code: 'FILE_TEXT_INVALID' });
    lastWorker().emit('error', new Error('boom'));
    await expectation;
  });

  it('поток завершился без ответа — FILE_TEXT_INVALID, а не зависание', async () => {
    const promise = runExtractionInWorker(Buffer.from('data'), 'docx');
    const expectation = expect(promise).rejects.toMatchObject({ code: 'FILE_TEXT_INVALID' });
    lastWorker().emit('exit', 1);
    await expectation;
  });

  it('таймаут уничтожает поток и отвечает FILE_TEXT_TIMEOUT', async () => {
    vi.useFakeTimers();
    const promise = runExtractionInWorker(Buffer.from('data'), 'docx');
    const worker = lastWorker();
    const expectation = expect(promise).rejects.toMatchObject({ code: 'FILE_TEXT_TIMEOUT' });
    await vi.advanceTimersByTimeAsync(FILE_TEXT_LIMITS.timeoutMs + 1);
    await expectation;
    expect(worker.terminate).toHaveBeenCalled();
  });

  it('обрыв запроса клиентом убивает поток, если результат больше не нужен', async () => {
    const controller = new AbortController();
    const promise = runExtractionInWorker(Buffer.from('data'), 'docx', controller.signal);
    const worker = lastWorker();
    const expectation = expect(promise).rejects.toMatchObject({ code: 'FILE_TEXT_TIMEOUT' });
    controller.abort();
    await expectation;
    expect(worker.terminate).toHaveBeenCalled();
  });

  it('уже оборванный signal не запускает поток', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      runExtractionInWorker(Buffer.from('data'), 'docx', controller.signal),
    ).rejects.toMatchObject({ code: 'FILE_TEXT_TIMEOUT' });
    expect(fake.FakeWorker.instances).toHaveLength(0);
  });

  it('семафор ограничивает одновременные лёгкие воркеры до MAX_CONCURRENT_WORKERS (3)', async () => {
    expect(MAX_CONCURRENT_WORKERS).toBe(3);
    expect(HEAVY_WORKER_WEIGHT).toBe(2);
    expect(LIGHT_WORKER_WEIGHT).toBe(1);
    const p1 = runExtractionInWorker(Buffer.from('a'), 'docx');
    const p2 = runExtractionInWorker(Buffer.from('b'), 'docx');
    const p3 = runExtractionInWorker(Buffer.from('c'), 'docx');
    const p4 = runExtractionInWorker(Buffer.from('d'), 'docx');
    // Микротаски на вход в async-функции.
    await Promise.resolve();
    expect(fake.FakeWorker.instances).toHaveLength(3);

    fake.FakeWorker.instances[0]!.emit('message', { ok: true, value: extracted });
    await p1;
    // После освобождения слота стартует 4-й воркер.
    expect(fake.FakeWorker.instances).toHaveLength(4);

    fake.FakeWorker.instances[1]!.emit('message', { ok: true, value: extracted });
    fake.FakeWorker.instances[2]!.emit('message', { ok: true, value: extracted });
    fake.FakeWorker.instances[3]!.emit('message', { ok: true, value: extracted });
    await Promise.all([p2, p3, p4]);
  });

  it('лёгкий интерактивный воркер проходит параллельно с тяжёлым фоновым (2+1=3), а два тяжёлых сериализуются (2+2>3)', async () => {
    const heavy1 = Buffer.alloc(HEAVY_FILE_THRESHOLD_BYTES + 1);
    const heavy2 = Buffer.alloc(HEAVY_FILE_THRESHOLD_BYTES + 1);

    // 1. Запускаем фоновый тяжёлый PDF (weight = 2) → проверяем его resourceLimits.
    const pHeavy1 = runExtractionInWorker(heavy1, 'pdf');
    await Promise.resolve();
    expect(fake.FakeWorker.instances).toHaveLength(1);
    const heavyOpts = fake.FakeWorker.instances[0]!.options as {
      resourceLimits: { maxOldGenerationSizeMb: number; maxYoungGenerationSizeMb: number };
    };
    expect(heavyOpts.resourceLimits).toEqual({
      maxOldGenerationSizeMb: HEAVY_WORKER_OLD_GEN_MB,
      maxYoungGenerationSizeMb: 64,
    });

    // 2. Интерактивный лёгкий запрос (weight = 1) проходит немедленно в резервный 3-й слот!
    const pLightInteractive = runExtractionInWorker(Buffer.from('small-interactive'), 'pdf');
    await Promise.resolve();
    expect(fake.FakeWorker.instances).toHaveLength(2);

    // Освобождаем лёгкий интерактивный воркер: занято снова 2 слота (только heavy1).
    fake.FakeWorker.instances[1]!.emit('message', { ok: true, value: extracted });
    await pLightInteractive;

    // 3. Второй тяжёлый PDF (weight = 2) НЕ запускается параллельно с первым (2 + 2 > 3) и ждёт в очереди,
    //    а лёгкий интерактивный запрос за ним (weight = 1) ПРОХОДИТ немедленно в свободный 3-й слот!
    const pHeavy2 = runExtractionInWorker(heavy2, 'pdf');
    await Promise.resolve();
    expect(fake.FakeWorker.instances).toHaveLength(2);

    const pLightAfterHeavy2 = runExtractionInWorker(Buffer.from('small-after'), 'pdf');
    await Promise.resolve();
    expect(fake.FakeWorker.instances).toHaveLength(3);

    // Пока все 3 слота заняты (heavy1 = 2 + pLightAfterHeavy2 = 1), отмена нового ожидающего
    // запроса через AbortSignal немедленно снимает его из очереди с FILE_TEXT_TIMEOUT.
    const cancelCtrl = new AbortController();
    const pCancelled = runExtractionInWorker(Buffer.from('cancel-me'), 'pdf', cancelCtrl.signal);
    cancelCtrl.abort();
    await expect(pCancelled).rejects.toMatchObject({ code: 'FILE_TEXT_TIMEOUT' });

    // Ещё один лёгкий (Light#4) ждёт в очереди, пока заняты все 3 слота (heavy1 + pLightAfterHeavy2).
    const pLightQueued = runExtractionInWorker(Buffer.from('small-queued'), 'pdf');
    await Promise.resolve();
    expect(fake.FakeWorker.instances).toHaveLength(3);

    // Завершаем первый тяжёлый (used: 3 → 1) → стоящий в голове очереди heavy2 (weight = 2)
    // гарантированно получает 2 слота без голодания (1 + 2 = 3), параллельно с pLightAfterHeavy2!
    fake.FakeWorker.instances[0]!.emit('message', { ok: true, value: extracted });
    await pHeavy1;
    expect(fake.FakeWorker.instances).toHaveLength(4);
    const heavy2Opts = fake.FakeWorker.instances[3]!.options as {
      resourceLimits: { maxOldGenerationSizeMb: number; maxYoungGenerationSizeMb: number };
    };
    expect(heavy2Opts.resourceLimits.maxOldGenerationSizeMb).toBe(HEAVY_WORKER_OLD_GEN_MB);

    // После завершения pLightAfterHeavy2 (used: 3 → 2) стоящий в очереди pLightQueued берёт 3-й слот.
    fake.FakeWorker.instances[2]!.emit('message', { ok: true, value: extracted });
    await pLightAfterHeavy2;
    expect(fake.FakeWorker.instances).toHaveLength(5);

    fake.FakeWorker.instances[3]!.emit('message', { ok: true, value: extracted });
    fake.FakeWorker.instances[4]!.emit('message', { ok: true, value: extracted });
    await Promise.all([pHeavy2, pLightQueued]);
  });

  it('anti-starvation: поток из 4 лёгких запросов обходит ожидающего тяжёлого не более 1 раза и не доводит его до голодания', async () => {
    const heavy = Buffer.alloc(HEAVY_FILE_THRESHOLD_BYTES + 1);
    // 2 лёгких занимают 2 из 3 слотов; тяжёлый встаёт в голову очереди (2 + 2 > 3).
    const pInit1 = runExtractionInWorker(Buffer.from('i1'), 'pdf');
    const pInit2 = runExtractionInWorker(Buffer.from('i2'), 'pdf');
    await Promise.resolve();
    const pHeavy = runExtractionInWorker(heavy, 'pdf');
    await Promise.resolve();
    expect(fake.FakeWorker.instances).toHaveLength(2);

    // Поток из 4 лёгких: 1-й (pL1) обходит heavy в 3-й слот, остальные 3 встают за heavy.
    const pL1 = runExtractionInWorker(Buffer.from('l1'), 'pdf');
    await Promise.resolve();
    expect(fake.FakeWorker.instances).toHaveLength(3);

    const pL2 = runExtractionInWorker(Buffer.from('l2'), 'pdf');
    await Promise.resolve();
    // Освобождаем 1-й слот (used: 3 → 2): pL2/pL3/pL4 НЕ имеют права снова обходить heavy!
    fake.FakeWorker.instances[0]!.emit('message', { ok: true, value: extracted });
    await pInit1;
    const pL3 = runExtractionInWorker(Buffer.from('l3'), 'pdf');
    const pL4 = runExtractionInWorker(Buffer.from('l4'), 'pdf');
    await Promise.resolve();
    expect(fake.FakeWorker.instances).toHaveLength(3);

    // Освобождаем 2-й слот (used: 2 → 1): тяжёлый немедленно получает 2 слота без голодания!
    fake.FakeWorker.instances[1]!.emit('message', { ok: true, value: extracted });
    await pInit2;
    expect(fake.FakeWorker.instances).toHaveLength(4);
    const heavyOpts = fake.FakeWorker.instances[3]!.options as {
      resourceLimits: { maxOldGenerationSizeMb: number };
    };
    expect(heavyOpts.resourceLimits.maxOldGenerationSizeMb).toBe(HEAVY_WORKER_OLD_GEN_MB);

    // Завершаем оставшиеся воркеры по цепочке: pL1 → pL2 → heavy → pL3, pL4.
    fake.FakeWorker.instances[2]!.emit('message', { ok: true, value: extracted });
    await pL1;
    expect(fake.FakeWorker.instances).toHaveLength(5);
    fake.FakeWorker.instances[3]!.emit('message', { ok: true, value: extracted });
    await pHeavy;
    expect(fake.FakeWorker.instances).toHaveLength(7);
    fake.FakeWorker.instances[4]!.emit('message', { ok: true, value: extracted });
    fake.FakeWorker.instances[5]!.emit('message', { ok: true, value: extracted });
    fake.FakeWorker.instances[6]!.emit('message', { ok: true, value: extracted });
    await Promise.all([pL2, pL3, pL4]);
  });
});
