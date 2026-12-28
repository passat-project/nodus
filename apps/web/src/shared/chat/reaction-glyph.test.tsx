// @vitest-environment jsdom
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { ReactionGlyph } from './reaction-glyph.js';

describe('ReactionGlyph (#124, #1956)', () => {
  afterEach(cleanup);

  it('рендерит WebP-картинку для пресетной реакции и переключается на текстовый эмодзи при ошибке загрузки', () => {
    const { container, rerender } = render(<ReactionGlyph emoji="🔥" className="size-4" />);
    const img = container.querySelector('img');
    expect(img).not.toBeNull();
    expect(img?.getAttribute('src')).toBe('/reactions/fire.webp');

    // При сбое загрузки (например, 502 во время рестарта web) не оставляет битую картинку.
    fireEvent.error(img!);
    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).toBe('🔥');

    // При смене эмодзи снова пробует отрендерить WebP нового пресета без залипания фолбэка.
    rerender(<ReactionGlyph emoji="😜" className="size-4" />);
    const nextImg = container.querySelector('img');
    expect(nextImg).not.toBeNull();
    expect(nextImg?.getAttribute('src')).toBe('/reactions/winking_face_with_tongue.webp');
  });

  it('для эмодзи вне пресета сразу рендерит текстовый глиф без img', () => {
    const { container } = render(<ReactionGlyph emoji="🦄" className="size-4" />);
    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).toBe('🦄');
  });
});
