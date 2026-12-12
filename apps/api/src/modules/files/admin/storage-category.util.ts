import type { StorageFileCategory } from '@nodus/contracts';

const VIDEO_EXT = new Set(['mp4', 'mov', 'avi', 'mkv', 'webm', 'wmv', 'm4v', '3gp']);
const AUDIO_EXT = new Set(['mp3', 'ogg', 'oga', 'wav', 'm4a', 'flac', 'aac', 'opus']);
const IMAGE_EXT = new Set([
  'jpg',
  'jpeg',
  'png',
  'webp',
  'gif',
  'bmp',
  'tiff',
  'tif',
  'heic',
  'svg',
]);
const PDF_CAD_EXT = new Set([
  'pdf',
  'dwg',
  'dxf',
  'rvt',
  'rfa',
  'ifc',
  'nwd',
  'nwc',
  'e57',
  'las',
  'laz',
  'rcp',
  'rcs',
  'skp',
  'step',
  'stp',
]);
const OFFICE_EXT = new Set([
  'doc',
  'docx',
  'xls',
  'xlsx',
  'ppt',
  'pptx',
  'odt',
  'ods',
  'odp',
  'rtf',
  'csv',
]);
const ARCHIVE_EXT = new Set(['zip', 'rar', '7z', 'tar', 'gz', 'tgz', 'bz2', 'xz']);

/** Извлекает нижнерегистровое расширение без точки (`Облёт.MP4` → `mp4`, без расширения → `''`). */
export function extractFileExtension(name: string): string {
  const trimmed = name.trim();
  const dot = trimmed.lastIndexOf('.');
  if (dot <= 0 || dot === trimmed.length - 1) return '';
  return trimmed
    .slice(dot + 1)
    .toLowerCase()
    .slice(0, 16);
}

/**
 * Классифицирует файл по имени и MIME в одну из 7 категорий экрана «Хранилище» (#1238):
 * видео, PDF/чертежи (включая BIM/облака точек), изображения, офисные, аудио/голосовые,
 * архивы, прочее.
 */
export function classifyFileCategory(name: string, mime: string): StorageFileCategory {
  const ext = extractFileExtension(name);
  const lowMime = mime.toLowerCase();

  if (lowMime.startsWith('video/') || VIDEO_EXT.has(ext)) return 'video';
  if (lowMime.startsWith('audio/') || AUDIO_EXT.has(ext)) return 'audio';
  if (lowMime === 'application/pdf' || PDF_CAD_EXT.has(ext)) return 'pdf_cad';
  if (lowMime.startsWith('image/') || IMAGE_EXT.has(ext)) return 'image';
  if (
    OFFICE_EXT.has(ext) ||
    lowMime.includes('wordprocessingml') ||
    lowMime.includes('spreadsheetml') ||
    lowMime.includes('presentationml') ||
    lowMime === 'application/msword' ||
    lowMime === 'application/vnd.ms-excel'
  ) {
    return 'office';
  }
  if (
    ARCHIVE_EXT.has(ext) ||
    lowMime.includes('zip') ||
    lowMime.includes('rar') ||
    lowMime.includes('7z') ||
    lowMime.includes('gzip')
  ) {
    return 'archive';
  }
  return 'other';
}
