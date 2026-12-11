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

/** Захватывает слот `sharp` (FIFO-очередь) и выполняет переданную операцию. */
export async function runWithSharpSlot<T>(task: () => Promise<T>): Promise<T> {
  if (activeSlots >= MAX_CONCURRENT_SHARP_JOBS) {
    await new Promise<void>((resolve) => {
      waiters.push(resolve);
    });
  }
  activeSlots += 1;
  try {
    return await task();
  } finally {
    activeSlots -= 1;
    const next = waiters.shift();
    if (next) next();
  }
}
