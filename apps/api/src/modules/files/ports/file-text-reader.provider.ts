import { Injectable } from '@nestjs/common';

import type { FileTextExcerpt, FileTextReader } from '../../../core/ports/file-text-reader.port.js';
import { FileTextPagesRepository } from '../text/file-text-pages.repository.js';

/** Дефолтный лимит символов выжимки одного вложения для `search_documents.body`. */
const DEFAULT_EXCERPT_CHARS = 1_500;

/**
 * Реализация read-порта `FILE_TEXT_READER` (#1246, ADR-0012):
 * отдаёт другим модулям (в первую очередь `LetterSearchSourceProvider`)
 * короткие выжимки первых страниц вложений батчем без N+1.
 */
@Injectable()
export class FileTextReaderProvider implements FileTextReader {
  constructor(private readonly pages: FileTextPagesRepository) {}

  async excerpts(
    fileIds: readonly string[],
    maxCharsPerFile = DEFAULT_EXCERPT_CHARS,
  ): Promise<FileTextExcerpt[]> {
    return this.pages.findExcerptsByFileIds(fileIds, maxCharsPerFile);
  }
}
