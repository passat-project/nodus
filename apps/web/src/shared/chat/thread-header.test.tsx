// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ThreadHeader } from './thread-header.js';

/**
 * Шапка панели обсуждения (#1640): непрозрачный фон `bg-card` перекрывает
 * обои чата общего правого контейнера мессенджера в светлой и тёмной темах.
 */

afterEach(cleanup);

describe('ThreadHeader (#1640)', () => {
  it('имеет непрозрачный фон bg-card на header поверх обоев чата', () => {
    const { container } = render(
      <ThreadHeader
        variant="side"
        barClass="h-14"
        replyCount={16}
        typingLabel={null}
        watched
        watchPending={false}
        onToggleWatch={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    const header = container.querySelector('header');
    expect(header).not.toBeNull();
    expect(header?.className).toContain('bg-card');
    expect(header?.className).toContain('h-14');
  });
});
