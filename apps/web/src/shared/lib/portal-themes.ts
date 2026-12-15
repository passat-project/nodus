/**
 * Каталог персональных фонов периметра портала (#1566):
 * 5 базовых/спокойных цветовых тонов + 10 размытых HD-пейзажей природы
 * (Pexels License, локальные WebP `1600px` + миниатюры `320px`).
 * Все фоны действуют только по периметру на десктопе — парящий островок
 * остаётся цельным и непрозрачным; полноразмерное фото грузится лениво
 * только когда пользователь выбрал конкретный фон.
 */

export const COLOR_BACKDROP_IDS = [
  'default',
  'soft-indigo',
  'soft-sage',
  'soft-sand',
  'aurora-perimeter',
] as const;

export const PHOTO_BACKDROP_IDS = [
  'tropical-lagoon',
  'golden-meadow',
  'alpine-meadow',
  'white-dunes',
  'pastel-sea',
  'warm-sunrise-forest',
  'sunrise-lake',
  'misty-lake-dawn',
  'pine-mountains',
  'foggy-mountains',
] as const;

export const PORTAL_BACKDROP_IDS = [...COLOR_BACKDROP_IDS, ...PHOTO_BACKDROP_IDS] as const;

export type ColorBackdropId = (typeof COLOR_BACKDROP_IDS)[number];
export type PhotoBackdropId = (typeof PHOTO_BACKDROP_IDS)[number];
export type PortalBackdropId = (typeof PORTAL_BACKDROP_IDS)[number];

/** Описание цветовой темы периметра (согласована с контуром Nodus в обеих темах). */
export interface ColorBackdropDef {
  id: ColorBackdropId;
  /** CSS-фон периметра и миниатюры в светлой теме. */
  lightBg: string;
  /** CSS-фон периметра и миниатюры в тёмной теме. */
  darkBg: string;
}

/** Описание фото-обоев природы (полноразмерный WebP + быстрая миниатюра 320px). */
export interface PhotoBackdropDef {
  id: PhotoBackdropId;
  /** Полноразмерный WebP (1600px), грузится только при выборе. */
  imageUrl: string;
  /** Лёгкая миниатюра (320px, ~5 КБ) для поповера и окна «Оформление». */
  thumbUrl: string;
}

/** 5 базовых и спокойных тонов периметра (1 строка × 5 карточек в окне «Оформление»). */
export const COLOR_BACKDROPS: readonly ColorBackdropDef[] = [
  {
    id: 'default',
    lightBg: '#f4f2f0',
    darkBg: '#0a0a0b',
  },
  {
    id: 'soft-indigo',
    lightBg: 'linear-gradient(145deg, #e7eaf6 0%, #dde3f4 52%, #e9ebf5 100%)',
    darkBg: 'linear-gradient(145deg, #0c1020 0%, #13182e 50%, #0a0d19 100%)',
  },
  {
    id: 'soft-sage',
    lightBg: 'linear-gradient(145deg, #e5eee9 0%, #dbe8e2 52%, #e8efe9 100%)',
    darkBg: 'linear-gradient(145deg, #0b1614 0%, #11211e 50%, #091210 100%)',
  },
  {
    id: 'soft-sand',
    lightBg: 'linear-gradient(145deg, #ebe5dc 0%, #e2dad0 50%, #eae4dc 100%)',
    darkBg: 'linear-gradient(145deg, #171411 0%, #201b17 52%, #12100e 100%)',
  },
  {
    id: 'aurora-perimeter',
    lightBg:
      'radial-gradient(60% 55% at 6% 12%, rgba(120, 140, 234, 0.22), transparent 68%), radial-gradient(55% 50% at 94% 16%, rgba(82, 192, 178, 0.18), transparent 68%), radial-gradient(55% 60% at 14% 92%, rgba(232, 174, 134, 0.22), transparent 68%), #efedf4',
    darkBg:
      'radial-gradient(60% 55% at 8% 10%, rgba(94, 106, 210, 0.30), transparent 70%), radial-gradient(50% 50% at 92% 18%, rgba(45, 168, 152, 0.22), transparent 70%), radial-gradient(55% 60% at 15% 92%, rgba(168, 92, 184, 0.20), transparent 70%), #0b0c12',
  },
];

/** 10 пейзажей природы (2 строки × 5 карточек в окне «Оформление»). */
export const PHOTO_BACKDROPS: readonly PhotoBackdropDef[] = PHOTO_BACKDROP_IDS.map((id) => ({
  id,
  imageUrl: `/themes/${id}.webp`,
  thumbUrl: `/themes/${id}-thumb.webp`,
}));

/** 5 быстрых обоев для компактного поповера рядом со «Стандартом». */
export const QUICK_PHOTO_BACKDROPS: readonly PhotoBackdropDef[] = PHOTO_BACKDROPS.slice(0, 5);

const COLOR_MAP = new Map<PortalBackdropId, ColorBackdropDef>(
  COLOR_BACKDROPS.map((item) => [item.id, item]),
);
const PHOTO_MAP = new Map<PortalBackdropId, PhotoBackdropDef>(
  PHOTO_BACKDROPS.map((item) => [item.id, item]),
);

/** Вычисленные параметры применения фона к `document.documentElement`. */
export interface ResolvedBackdrop {
  kind: 'default' | 'color' | 'photo';
  imageUrl?: string;
  colorBg?: string;
}

/** Определяет вид и CSS-значение фона периметра для выбранного ID и режима темы. */
export function resolvePortalBackdrop(
  id: PortalBackdropId,
  theme: 'light' | 'dark',
): ResolvedBackdrop {
  if (id === 'default') return { kind: 'default' };
  const photo = PHOTO_MAP.get(id);
  if (photo) return { kind: 'photo', imageUrl: photo.imageUrl };
  const color = COLOR_MAP.get(id);
  if (color) return { kind: 'color', colorBg: theme === 'dark' ? color.darkBg : color.lightBg };
  return { kind: 'default' };
}
