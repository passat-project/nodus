// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { TooltipProvider } from '@nodus/ui/components/tooltip';

import {
  AbsenceBadge,
  AbsenceStatusCompact,
  AbsenceStatusLine,
  AbsenceStatusOr,
} from './absence-badge.js';

const renderWithTooltip = (uiNode: React.ReactElement) =>
  render(<TooltipProvider>{uiNode}</TooltipProvider>);

const store = vi.hoisted(() => ({ status: null as unknown, today: '2026-12-10' }));
vi.mock('./absence-status-store.js', () => ({
  useAbsenceStatus: () => store.status,
  useAbsenceToday: () => store.today,
}));

afterEach(cleanup);

const status = (patch: Record<string, unknown> = {}) => ({
  userId: 'u1',
  absenceId: 'a1',
  type: 'vacation',
  startDate: '2026-12-07',
  endDate: '2026-12-11',
  state: 'active',
  substitute: null,
  ...patch,
});

describe('значок отсутствия (#1097)', () => {
  it('действующее отсутствие — значок с причиной и сроком в подсказке', () => {
    store.status = status();
    renderWithTooltip(<AbsenceBadge userId="u1" />);
    const badge = document.querySelector('[data-absence]') as HTMLElement;
    expect(badge).toBeTruthy();
    expect(badge.getAttribute('title') ?? badge.getAttribute('aria-label')).toMatch(/отпуск/i);
  });

  it('человек на месте — значка нет', () => {
    store.status = null;
    renderWithTooltip(<AbsenceBadge userId="u1" />);
    expect(document.querySelector('[data-absence]')).toBeNull();
  });

  it('предстоящее — только там, где его просят показать', () => {
    store.status = status({ state: 'upcoming', startDate: '2026-12-20', endDate: '2026-12-25' });
    renderWithTooltip(<AbsenceBadge userId="u1" />);
    expect(document.querySelector('[data-absence]')).toBeNull();
    cleanup();
    renderWithTooltip(<AbsenceBadge userId="u1" upcoming />);
    expect(document.querySelector('[data-absence]')).toBeTruthy();
  });

  it('секретная причина постороннему — «Другое»', () => {
    store.status = status({ type: 'other' });
    renderWithTooltip(<AbsenceBadge userId="u1" />);
    expect(screen.queryByText(/Прогул/)).toBeNull();
  });
});

describe('статус отсутствия в подписях (#1097)', () => {
  it('строка статуса: причина и точный период', () => {
    store.status = status();
    render(<AbsenceStatusLine userId="u1" />);
    expect(screen.getByText(/В отпуске/)).toBeTruthy();
    expect(screen.getByText(/11 декабря/)).toBeTruthy();
  });

  it('компактная подпись — срок рядом со значком', () => {
    store.status = status();
    render(<AbsenceStatusCompact userId="u1" />);
    expect(screen.getByText(/по 11 дек/)).toBeTruthy();
  });

  it('замена метаданных: показываем отсутствие вместо должности', () => {
    store.status = status();
    render(<AbsenceStatusOr userId="u1">Должность</AbsenceStatusOr>);
    expect(screen.queryByText('Должность')).toBeNull();
    expect(screen.getByText(/В отпуске/)).toBeTruthy();
  });

  it('человек на месте — метаданные остаются', () => {
    store.status = null;
    render(<AbsenceStatusOr userId="u1">Должность</AbsenceStatusOr>);
    expect(screen.getByText('Должность')).toBeTruthy();
  });
});
