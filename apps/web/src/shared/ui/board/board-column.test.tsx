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
});
