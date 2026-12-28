import { useState } from 'react';
import { cn } from '@nodus/ui/lib/utils';

import { reactionAsset } from './reaction-presets.js';

/**
 * Глиф реакции (#124): анимированный WebP из пресетного набора (Noto Animated
 * Emoji by Google, CC BY 4.0) или текстовый глиф браузера для эмодзи вне пресета (чужие
 * реакции не ограничены нашим набором). WebP браузеры играют нативно —
 * без библиотек и рантайм-плееров (I11: ассеты self-hosted).
 * При ошибке загрузки WebP (сетевой сбой, рестарт nginx) переключается на текстовый
 * эмодзи вместо браузерной иконки битого изображения (#1956).
 */
export function ReactionGlyph({ emoji, className }: { emoji: string; className?: string }) {
  const asset = reactionAsset(emoji);
  // Запоминаем URL упавшего ассета: при смене `emoji` фолбэк сбрасывается без `useEffect`.
  const [failedAsset, setFailedAsset] = useState<string | null>(null);
  if (asset && failedAsset !== asset) {
    return (
      <img
        src={asset}
        alt={emoji}
        draggable={false}
        onError={() => setFailedAsset(asset)}
        className={cn('object-contain', className)}
      />
    );
  }
  return (
    <span
      aria-hidden
      className={cn('inline-flex items-center justify-center leading-none', className)}
    >
      {emoji}
    </span>
  );
}
