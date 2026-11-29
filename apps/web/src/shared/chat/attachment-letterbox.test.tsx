// @vitest-environment jsdom
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { LetterboxedImage } from './attachment-letterbox.js';

afterEach(cleanup);

describe('LetterboxedImage — узкий скриншот с полями (#1088)', () => {
  it('поля — размытая копия (скрыта от чтения), картинка по центру в доле бокса', () => {
    const onLoad = vi.fn();
    const { container, getByAltText } = render(
      <LetterboxedImage
        src="/thumb.webp"
        name="скрин.png"
        box={{ width: 480, height: 120 }}
        inner={{ width: 480, height: 16 }}
        loaded={false}
        onLoad={onLoad}
      />,
    );

    const images = container.querySelectorAll('img');
    expect(images).toHaveLength(2);
    expect(images[0]!.getAttribute('aria-hidden')).toBe('true');
    expect(images[0]!.className).toContain('blur-2xl');
    const main = getByAltText('скрин.png') as HTMLImageElement;
    expect(main.style.width).toBe('100%');
    expect(main.style.height).toBe(`${(16 / 120) * 100}%`);
    fireEvent.load(main);
    expect(onLoad).toHaveBeenCalledTimes(1);
  });
});
