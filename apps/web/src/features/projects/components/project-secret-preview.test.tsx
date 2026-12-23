// @vitest-environment jsdom
import type { ProjectSecretPreview } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ProjectMakeSecretDialog } from './project-secret-preview.js';

/** Отдельное окно подтверждения перевода проекта в закрытый (#541, #1794):
 *  руководитель видит, кто войдёт в состав, кто потеряет доступ, и подтверждает
 *  перевод кнопкой без растягивания основной формы «Поля проекта». */
const PREVIEW: ProjectSecretPreview = {
  willBecomeMembers: [
    {
      user: { id: 'u1', displayName: 'Иван Петров', avatarUrl: null },
      roles: ['assignee', 'decider'],
      taskCount: 3,
    },
  ],
  willLoseAccess: [
    {
      user: { id: 'u2', displayName: 'Ольга Сидорова', avatarUrl: null },
      kind: 'observer',
      taskCount: 2,
    },
    {
      user: { id: 'u3', displayName: 'Пётр Внешний', avatarUrl: null },
      kind: 'joined',
      taskCount: 0,
    },
  ],
};

afterEach(cleanup);

describe('ProjectMakeSecretDialog (#541, #1794)', () => {
  it('показывает, кто войдёт в состав и кто потеряет доступ', () => {
    render(
      <ProjectMakeSecretDialog
        open
        preview={PREVIEW}
        loading={false}
        error={false}
        submitting={false}
        onCancel={() => {}}
        onConfirm={() => {}}
      />,
    );

    expect(screen.getByText('Иван Петров')).toBeTruthy();
    expect(screen.getByText(/ответственный, согласующий/)).toBeTruthy();
    expect(screen.getByText(/Задач: 3/)).toBeTruthy();
    expect(screen.getByText('Ольга Сидорова')).toBeTruthy();
    expect(screen.getByText(/наблюдатель задачи/)).toBeTruthy();
    expect(screen.getByText('Пётр Внешний')).toBeTruthy();
    expect(screen.getByText(/вступил сам/)).toBeTruthy();
  });

  it('кнопки «Перевести в закрытый» и «Отмена» вызывают свои колбэки', () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    render(
      <ProjectMakeSecretDialog
        open
        preview={PREVIEW}
        loading={false}
        error={false}
        submitting={false}
        onCancel={onCancel}
        onConfirm={onConfirm}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: ui.projects.secretPreview.confirm }));
    expect(onConfirm).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: ui.common.cancel }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('пустой состав — спокойная подсказка; ошибка — сообщение и кнопка отключена', () => {
    const { rerender } = render(
      <ProjectMakeSecretDialog
        open
        preview={{ willBecomeMembers: [], willLoseAccess: [] }}
        loading={false}
        error={false}
        submitting={false}
        onCancel={() => {}}
        onConfirm={() => {}}
      />,
    );
    expect(screen.getByText(/состав проекта не изменится/i)).toBeTruthy();

    rerender(
      <ProjectMakeSecretDialog
        open
        preview={undefined}
        loading={false}
        error
        submitting={false}
        onCancel={() => {}}
        onConfirm={() => {}}
      />,
    );
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(screen.getByRole('button', { name: ui.projects.secretPreview.confirm })).toHaveProperty(
      'disabled',
      true,
    );
  });
});
