import type { OcrProvider, OcrResult } from '../ports/ocr-provider.port.js';

/**
 * Заглушка `OcrProvider` при `OCR_ENABLED=false` (#1246, I10/I13):
 * портал полностью работоспособен без OCR-контейнера; фоновый OCR
 * пропускается без ошибок, а синхронный вызов честно сообщает об отключении.
 */
export class NoopOcrProvider implements OcrProvider {
  isAvailable(): boolean {
    return false;
  }

  recognizeImage(): Promise<OcrResult> {
    return Promise.reject(new Error('OCR provider is disabled'));
  }

  recognizePdfPages(): Promise<OcrResult> {
    return Promise.reject(new Error('OCR provider is disabled'));
  }
}
