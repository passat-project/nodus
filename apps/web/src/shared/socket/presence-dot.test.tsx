// @vitest-environment jsdom
import { ui } from '@nodus/contracts';
import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { PresenceDot, UserPresenceDot } from './presence-dot.js';
import { usePresenceStore } from './presence-store.js';

describe('PresenceDot и UserPresenceDot (#1225)', () => {
  beforeEach(() => {
    usePresenceStore.getState().reset();
  });

  afterEach(cleanup);

  it('для offline не рендерится', () => {
    const { container } = render(<PresenceDot status="offline" />);
    expect(container.firstChild).toBeNull();
  });

  it('рендерит компактные калибры xs (6px), sm (7px), md (8px) и кольца подложки', () => {
    const xs = render(<PresenceDot status="online" size="xs" ring="card" />).container
      .firstElementChild;
    expect(xs?.getAttribute('data-presence')).toBe('online');
    expect(xs?.getAttribute('title')).toBe(ui.common.online);
    expect(xs?.className).toContain('size-[6px]');
    expect(xs?.className).toContain('bg-presence-online');
    expect(xs?.className).toContain('ring-card');
    cleanup();

    const sm = render(<PresenceDot status="away" size="sm" ring="background" />).container
      .firstElementChild;
    expect(sm?.getAttribute('data-presence')).toBe('away');
    expect(sm?.getAttribute('title')).toBe(ui.common.away);
    expect(sm?.className).toContain('size-[7px]');
    expect(sm?.className).toContain('bg-presence-away');
    expect(sm?.className).toContain('ring-background');
    cleanup();

    const md = render(<PresenceDot status="online" size="md" ring="accent" />).container
      .firstElementChild;
    expect(md?.className).toContain('size-[8px]');
    expect(md?.className).toContain('ring-accent');
  });

  it('декоративный режим скрывает точку от скринридера и убирает дубль title', () => {
    const { container } = render(<PresenceDot status="away" size="md" decorative />);
    const dot = container.firstElementChild;
    expect(dot?.getAttribute('aria-hidden')).toBe('true');
    expect(dot?.getAttribute('aria-label')).toBeNull();
    expect(dot?.getAttribute('title')).toBeNull();
  });

  it('UserPresenceDot читает живой статус пользователя из presence-store', () => {
    usePresenceStore.getState().setStatus('u-1', 'away');
    const { container } = render(<UserPresenceDot userId="u-1" size="sm" ring="background" />);
    expect(container.querySelector('[data-presence="away"]')).not.toBeNull();
  });
});
