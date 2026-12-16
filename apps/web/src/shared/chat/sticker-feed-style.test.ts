import { describe, expect, it } from 'vitest';

import { stickerFeedStyle } from './sticker-message.js';

describe('stickerFeedStyle — резерв бокса стикера до загрузки (#1611)', () => {
  it('квадратный крупный стикер (512×512) резервирует 13rem × 13rem', () => {
    expect(stickerFeedStyle(512, 512)).toEqual({
      width: 'min(512px, 13rem)',
      height: 'min(512px, 13rem)',
    });
  });

  it('широкий стикер (512×384) сохраняет пропорцию 4:3 в потолке 13rem', () => {
    expect(stickerFeedStyle(512, 384)).toEqual({
      width: 'min(512px, 13rem)',
      height: 'min(384px, 9.75rem)',
    });
  });

  it('высокий стикер (384×512) сохраняет пропорцию 3:4 в потолке 13rem', () => {
    expect(stickerFeedStyle(384, 512)).toEqual({
      width: 'min(384px, 9.75rem)',
      height: 'min(512px, 13rem)',
    });
  });

  it('мелкий стикер (150×120) не апскейлится благодаря min(Npx, K rem)', () => {
    expect(stickerFeedStyle(150, 120)).toEqual({
      width: 'min(150px, 13rem)',
      height: 'min(120px, 10.4rem)',
    });
  });

  it('отсутствующие или нулевые габариты возвращают undefined (фолбэк на CSS-класс)', () => {
    expect(stickerFeedStyle(null, null)).toBeUndefined();
    expect(stickerFeedStyle(512, null)).toBeUndefined();
    expect(stickerFeedStyle(0, 512)).toBeUndefined();
    expect(stickerFeedStyle(-10, 100)).toBeUndefined();
  });
});
