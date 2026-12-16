/**
 * Общий слот локального STT (#1241, #1300): один GPU в `nodus_stt`, поэтому
 * чат-воркер и голосовой ввод ассистента обязаны сериализоваться одним
 * лимитером. `tryAcquire` — неблокирующий путь HTTP (429 при занятом слоте),
 * `acquire` — очередь BullMQ-воркера чата (ждёт своей очереди).
 */
export class SttLimiter {
  private active = 0;
  private readonly waiters: Array<() => void> = [];

  constructor(private readonly max = 1) {}

  tryAcquire(): boolean {
    // Очередь чата не обгоняем: если ждут, новый HTTP-запрос получает 429.
    if (this.active >= this.max || this.waiters.length > 0) return false;
    this.active += 1;
    return true;
  }

  async acquire(): Promise<void> {
    if (this.tryAcquire()) return;
    await new Promise<void>((resolve) => {
      this.waiters.push(resolve);
    });
  }

  release(): void {
    const next = this.waiters.shift();
    if (next) {
      // Слот передаётся ожидающему без промежуточного уменьшения active.
      next();
      return;
    }
    this.active = Math.max(0, this.active - 1);
  }
}
