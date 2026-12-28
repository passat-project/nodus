// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { DndContext } from '@dnd-kit/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

const droppableState = { isOver: false };

vi.mock('@dnd-kit/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@dnd-kit/core')>();
  return {
    ...actual,
    useDroppable: (args: Parameters<typeof actual.useDroppable>[0]) => ({
      ...actual.useDroppable(args),
      isOver: droppableState.isOver,
    }),
  };
});

import { BoardColumn } from './board-column.js';

function renderColumn(props: { count: number; cardIds: string[]; dropDisabled?: boolean }) {
  return render(
    <DndContext>
      <BoardColumn
        stage={{ id: 's1', name: 'В работе', color: 'info' }}
        count={props.count}
        cardIds={props.cardIds}
        hasNext={false}
        loadingMore={false}
        onLoadMore={() => undefined}
        dropDisabled={props.dropDisabled}
        emptyLabel="Нет задач"
        dropLabel="Отпустите здесь"
      >
        {props.cardIds.map((id) => (
          <div key={id}>{id}</div>
        ))}
      </BoardColumn>
    </DndContext>,
  );
}

describe('BoardColumn — заглушка пустой колонки', () => {
  afterEach(() => {
    droppableState.isOver = false;
    cleanup();
  });

  it('пустая колонка показывает заглушку', () => {
    renderColumn({ count: 0, cardIds: [] });
    expect(screen.getByText('Нет задач')).not.toBeNull();
  });

  it('карточка уже в ленте, а счётчик ещё 0 (перенос) — заглушки нет одновременно с появлением карточки', () => {
    renderColumn({ count: 0, cardIds: ['t1'] });
    expect(screen.getByText('t1')).not.toBeNull();
    expect(screen.queryByText('Нет задач')).toBeNull();
  });

  it('при dropDisabled колонка визуально приглушена и не принимает сброс карточки', () => {
    const { container } = renderColumn({ count: 1, cardIds: ['t1'], dropDisabled: true });
    const column = container.firstElementChild as HTMLElement;
    expect(column.className).toContain('opacity-40');
    expect(column.className).toContain('grayscale');
    expect(column.className).toContain('pointer-events-none');
  });

  it('при DnD-наведении (overInColumn) заменяет board-col-* на bg-accent/25 без конфликта каскада (#1566)', () => {
    const { container, rerender } = renderColumn({ count: 1, cardIds: ['t1'] });
    const column = container.firstElementChild as HTMLElement;
    expect(column.className).toContain('board-col-info');
    expect(column.className).not.toContain('bg-accent/25');

    droppableState.isOver = true;
    rerender(
      <DndContext>
        <BoardColumn
          stage={{ id: 's1', name: 'В работе', color: 'info' }}
          count={1}
          cardIds={['t1']}
          hasNext={false}
          loadingMore={false}
          onLoadMore={() => undefined}
          emptyLabel="Нет задач"
          dropLabel="Отпустите здесь"
        >
          <div>t1</div>
        </BoardColumn>
      </DndContext>,
    );
    expect(column.className).toContain('bg-accent/25');
    expect(column.className).not.toContain('board-col-info');
  });
});

describe('BoardColumn: Esc в быстром добавлении (#843)', () => {
  afterEach(cleanup);

  it('Esc гасит только инлайн-инпут, доска под ним не закрывается', () => {
    const onKeyDown = vi.fn();
    const onCreate = vi.fn();
    render(
      <div onKeyDown={onKeyDown}>
        <DndContext>
          <BoardColumn
            stage={{ id: 's1', name: 'В работе', color: 'info' }}
            count={0}
            cardIds={[]}
            hasNext={false}
            loadingMore={false}
            onLoadMore={() => undefined}
            quickAdd={{ placeholder: 'Название', addButtonLabel: 'Добавить', onCreate }}
            emptyLabel="Нет задач"
            dropLabel="Отпустите здесь"
          >
            {null}
          </BoardColumn>
        </DndContext>
      </div>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Добавить' }));
    const input = screen.getByPlaceholderText('Название');
    fireEvent.change(input, { target: { value: 'Новая' } });
    fireEvent.keyDown(input, { key: 'Escape' });

    expect(screen.queryByPlaceholderText('Название')).toBeNull();
    expect(onCreate).not.toHaveBeenCalled();
    // Инлайн-редактор погасил Esc — доска под ним событие не получает.
    expect(onKeyDown).not.toHaveBeenCalled();
  });

  it('при ошибке быстрого создания (onCreate возвращает false) сохраняет текст, ставит maxLength и не шлёт повтор на blur (#1969)', async () => {
    const onCreate = vi
      .fn<(stageId: string, title: string) => Promise<boolean>>()
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);

    render(
      <DndContext>
        <BoardColumn
          stage={{ id: 's1', name: 'Ожидает', color: 'neutral' }}
          count={0}
          cardIds={[]}
          hasNext={false}
          loadingMore={false}
          onLoadMore={() => undefined}
          quickAdd={{
            placeholder: 'Название',
            addButtonLabel: 'Добавить',
            maxLength: 200,
            onCreate,
          }}
          emptyLabel="Нет задач"
          dropLabel="Отпустите здесь"
        >
          {null}
        </BoardColumn>
      </DndContext>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Добавить' }));
    const input = screen.getByPlaceholderText('Название') as HTMLInputElement;
    expect(input.maxLength).toBe(200);

    fireEvent.change(input, { target: { value: 'Черновик задачи' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    await vi.waitFor(() => expect(onCreate).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(input.getAttribute('aria-invalid')).toBe('true'));
    // Текст не потерян, инпут остаётся открытым для исправления.
    expect(input.value).toBe('Черновик задачи');

    // Потеря фокуса сразу после ошибки без правки не зацикливает повторный запрос.
    fireEvent.blur(input);
    expect(onCreate).toHaveBeenCalledTimes(1);
    expect(input.value).toBe('Черновик задачи');

    // После правки и повторного Enter — успешное создание закрывает и очищает инпут.
    fireEvent.change(input, { target: { value: 'Исправленный черновик' } });
    expect(input.getAttribute('aria-invalid')).toBeNull();
    fireEvent.keyDown(input, { key: 'Enter' });

    await vi.waitFor(() => expect(onCreate).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(screen.queryByPlaceholderText('Название')).toBeNull());
  });
});
