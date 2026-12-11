import sharp from 'sharp';

/**
 * Ограничитель параллелизма `sharp` на процесс API (#1431):
 * - ограничивает число внутренних потоков libvips до 2 (`sharp.concurrency(2)`),
 *   чтобы декодирование тяжёлого фото не забивало все потоки `libuv` и CPU;
 * - ограничивает одновременные операции ресайза семафором (по умолчанию 2 слота),
 *   защищая event loop и RAM при одновременной загрузке пачки фотографий.
 */
sharp.concurrency(2);

const MAX_CONCURRENT_SHARP_JOBS = 2;
let activeSlots = 0;
const waiters: Array<() => void> = [];

/** Захватывает слот `sharp` (строгая FIFO-очередь с атомарной передачей слота). */
export async function runWithSharpSlot<T>(task: () => Promise<T>): Promise<T> {
  if (activeSlots < MAX_CONCURRENT_SHARP_JOBS && waiters.length === 0) {
    activeSlots += 1;
  } else {
    await new Promise<void>((resolve) => {
      waiters.push(resolve);
    });
  }
  try {
    return await task();
  } finally {
    const next = waiters.shift();
    if (next) next();
    else activeSlots -= 1;
  }
}
