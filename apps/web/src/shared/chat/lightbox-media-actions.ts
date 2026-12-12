/**
 * Утилиты нижней панели медиа-просмотрщика (#1465): форматирование даты
 * отправки, скачивание файла и копирование изображения в буфер обмена (PNG).
 */

/** Короткий локальный формат даты и времени отправки медиа («12 дек., 14:25»). */
export function formatMediaTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const now = new Date();
  const sameYear = date.getFullYear() === now.getFullYear();
  const datePart = new Intl.DateTimeFormat('ru-RU', {
    day: 'numeric',
    month: 'short',
    ...(sameYear ? {} : { year: 'numeric' }),
  }).format(date);
  const timePart = new Intl.DateTimeFormat('ru-RU', {
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
  return `${datePart}, ${timePart}`;
}

/** Проверяет, что URL относится к текущему origin или локальному blob (защита от утечек). */
export function isSafeMediaUrl(url: string): boolean {
  return (url.startsWith('/') && !url.startsWith('//')) || url.startsWith('blob:');
}

/** Скачивает файл по подписанному URL с оригинальным именем. */
export function triggerMediaDownload(url: string, fileName: string): void {
  if (!isSafeMediaUrl(url)) return;
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
}

/** Конвертирует изображение в PNG-Blob через canvas (Chromium Clipboard API принимает image/png). */
async function blobToPng(blob: Blob): Promise<Blob> {
  if (blob.type === 'image/png') return blob;
  const bitmap = await createImageBitmap(blob);
  try {
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context unavailable');
    ctx.drawImage(bitmap, 0, 0);
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (out) => (out ? resolve(out) : reject(new Error('PNG encode failed'))),
        'image/png',
      );
    });
  } finally {
    bitmap.close();
  }
}

/** Копирует изображение по URL в системный буфер обмена. */
export async function copyMediaImageToClipboard(url: string): Promise<void> {
  if (
    typeof navigator === 'undefined' ||
    !navigator.clipboard ||
    typeof ClipboardItem === 'undefined'
  ) {
    throw new Error('Clipboard image API unavailable');
  }
  if (!isSafeMediaUrl(url)) {
    throw new Error('Unsafe media URL');
  }
  const response = await fetch(url, { credentials: 'same-origin' });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const pngBlob = await blobToPng(await response.blob());
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlob })]);
}
