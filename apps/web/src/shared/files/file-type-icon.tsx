import {
  File,
  FileArchive,
  FileAudio,
  FileImage,
  FileSpreadsheet,
  FileText,
  FileVideo,
  Presentation,
  type LucideIcon,
} from 'lucide-react';

import { fileExtension, officeFormat } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

interface FileKindVisual {
  icon: LucideIcon;
  color: string;
}

/**
 * Иконка типа файла — ЕДИНАЯ точка маппинга mime/имени → глиф + цвет (#144, #1649):
 * цвета по референсу Битрикс24 (pdf красный, офис синий, таблицы зелёные,
 * презентации кораллово-оранжевые, архивы янтарные, медиа фиолетовые) — токены
 * --file-* в globals.css обеих тем; формат без рода (txt и т.п.) — нейтральный
 * File. Размер задаёт хозяин className (дефолт size-4), цвет глифа — только
 * токены типа.
 */
const FILE_KINDS: (FileKindVisual & { test: RegExp })[] = [
  { test: /pdf/, icon: FileText, color: 'text-file-pdf' },
  {
    test: /msword|wordprocessingml|opendocument\.text|rtf/,
    icon: FileText,
    color: 'text-file-doc',
  },
  {
    test: /sheet|excel|csv|opendocument\.spreadsheet|tab-separated-values/,
    icon: FileSpreadsheet,
    color: 'text-file-sheet',
  },
  {
    test: /powerpoint|presentation|keynote|impress/,
    icon: Presentation,
    color: 'text-file-slide',
  },
  { test: /zip|rar|7z|tar|gz/, icon: FileArchive, color: 'text-file-archive' },
  { test: /^image\//, icon: FileImage, color: 'text-file-media' },
  { test: /^audio\//, icon: FileAudio, color: 'text-file-media' },
  { test: /^video\//, icon: FileVideo, color: 'text-file-media' },
];

/** Простые текстовые расширения внутри word-группы ONLYOFFICE — остаются нейтральным File. */
const PLAIN_TEXT_WORD_EXTENSIONS = new Set(['txt', 'html', 'htm', 'mht', 'mhtml', 'md', 'xml']);

/** Подбор иконки и цветового токена: сначала по MIME, затем по офисному расширению имени. */
function resolveFileKind(mime: string, name?: string): FileKindVisual | undefined {
  const byMime = FILE_KINDS.find((k) => k.test.test(mime));
  if (byMime) return byMime;
  if (!name) return undefined;

  const office = officeFormat(name);
  if (!office) return undefined;
  if (office.documentType === 'slide') {
    return { icon: Presentation, color: 'text-file-slide' };
  }
  if (office.documentType === 'cell') {
    return { icon: FileSpreadsheet, color: 'text-file-sheet' };
  }
  if (office.documentType === 'pdf') {
    return { icon: FileText, color: 'text-file-pdf' };
  }
  if (
    office.documentType === 'word' &&
    !mime.startsWith('text/') &&
    !PLAIN_TEXT_WORD_EXTENSIONS.has(fileExtension(name))
  ) {
    return { icon: FileText, color: 'text-file-doc' };
  }
  return undefined;
}

export function FileTypeIcon({
  mime,
  name,
  className,
}: {
  mime: string;
  name?: string;
  className?: string;
}) {
  const kind = resolveFileKind(mime, name);
  const Icon = kind?.icon ?? File;
  return (
    <Icon
      aria-hidden
      strokeWidth={1.75}
      className={cn('size-4', kind?.color ?? 'text-muted-foreground', className)}
    />
  );
}
