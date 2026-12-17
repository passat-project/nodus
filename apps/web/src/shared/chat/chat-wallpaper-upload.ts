import { MAX_CUSTOM_WALLPAPER_DATA_URL_LEN } from './chat-wallpapers.js';

/** Потолок размера исходного файла до декодирования в браузере (15 МБ). */
const MAX_INPUT_FILE_BYTES = 15 * 1024 * 1024;

/** Ступени сжатия: уменьшаем габарит и качество, пока Data URL не уложится в квоту localStorage. */
const COMPRESS_STEPS: ReadonlyArray<{ maxDim: number; quality: number }> = [
  { maxDim: 1600, quality: 0.82 },
  { maxDim: 1280, quality: 0.72 },
  { maxDim: 960, quality: 0.64 },
  { maxDim: 720, quality: 0.56 },
];

/**
 * Сжимает выбранный пользователем файл изображения в компактный растровый Data URL
 * (WebP/JPEG ≤ 400 КБ), чтобы собственная картинка безопасно хранилась в `localStorage`
 * рядом с черновиками чата и без риска OOM.
 */
export async function compressCustomWallpaper(file: File): Promise<string> {
  if (file.size > MAX_INPUT_FILE_BYTES) {
    throw new Error('Файл изображения превышает допустимый размер');
  }
  const objectUrl = URL.createObjectURL(file);
  const canvas = document.createElement('canvas');
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Не удалось прочитать изображение'));
      el.src = objectUrl;
    });
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Контекст canvas недоступен');

    for (const step of COMPRESS_STEPS) {
      const scale = Math.min(1, step.maxDim / Math.max(img.naturalWidth, img.naturalHeight));
      canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

      const webp = canvas.toDataURL('image/webp', step.quality);
      const dataUrl = webp.startsWith('data:image/webp')
        ? webp
        : canvas.toDataURL('image/jpeg', step.quality);
      if (dataUrl.length <= MAX_CUSTOM_WALLPAPER_DATA_URL_LEN) {
        return dataUrl;
      }
    }
    throw new Error('Изображение слишком велико после сжатия');
  } finally {
    canvas.width = 0;
    canvas.height = 0;
    URL.revokeObjectURL(objectUrl);
  }
}
