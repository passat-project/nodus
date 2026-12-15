import { Injectable } from '@nestjs/common';

import type { SttProvider, SttTranscribeResult } from '../ports/stt-provider.port.js';

/**
 * Заглушка `SttProvider` при выключенной транскрибации (`STT_ENABLED` не задан
 * или `false`, I10/I13, #1241): честно сообщает о недоступности без сетевых вызовов.
 */
@Injectable()
export class NoopSttProvider implements SttProvider {
  isAvailable(): boolean {
    return false;
  }

  tryAcquire(): boolean {
    return false;
  }

  release(): void {
    // Слота нет: провайдер выключен.
  }

  transcribe(): Promise<SttTranscribeResult> {
    return Promise.reject(new Error('STT provider is disabled'));
  }

  transcribeHeld(): Promise<SttTranscribeResult> {
    return this.transcribe();
  }
}
