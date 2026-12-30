// @vitest-environment jsdom
import type { PresenceStatus } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { EmployeePresenceAvatar } from './employee-presence-avatar.js';

const state = vi.hoisted(() => ({ status: 'offline' as PresenceStatus }));

vi.mock('../api/presence.js', () => ({
  useEmployeePresence: () => state.status,
}));

const USER = { id: 'u-1', displayName: 'Иванов Иван', avatarUrl: null };

beforeEach(() => {
  state.status = 'offline';
});

afterEach(cleanup);

describe('EmployeePresenceAvatar (#772)', () => {
  it('для online рисует зелёную точку с подписью «онлайн»', () => {
    state.status = 'online';
    const { container } = render(<EmployeePresenceAvatar user={USER} />);
    const dot = container.querySelector('[data-presence="online"]');
    expect(dot).not.toBeNull();
    expect(dot?.getAttribute('title')).toBe(ui.common.online);
    expect(dot?.className).toContain('bg-presence-online');
    expect(dot?.className).toContain('size-[6px]');
  });

  it('для away рисует янтарную точку с подписью «отошёл»', () => {
    state.status = 'away';
    const { container } = render(<EmployeePresenceAvatar user={USER} />);
    const dot = container.querySelector('[data-presence="away"]');
    expect(dot).not.toBeNull();
    expect(dot?.getAttribute('title')).toBe(ui.common.away);
    expect(dot?.className).toContain('bg-presence-away');
  });

  it('для offline точка не рисуется', () => {
    state.status = 'offline';
    const { container } = render(<EmployeePresenceAvatar user={USER} />);
    expect(container.querySelector('[data-presence]')).toBeNull();
  });
});
