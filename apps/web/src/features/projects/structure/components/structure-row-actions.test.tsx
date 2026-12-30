// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui, type ProjectNode, type ProjectNodeSummaryItem } from '@nodus/contracts';

import {
  FolderChatPanelButton,
  NodePropertiesHeader,
  NodePropertiesResizeHandle,
  NodeRowQuickActions,
} from './structure-row-actions.js';

afterEach(cleanup);

const makeSummary = (overrides: Partial<ProjectNodeSummaryItem> = {}): ProjectNodeSummaryItem => ({
  nodeId: 'n-1',
  conversationId: 'c-1',
  unread: { urgent: 0, important: 0, normal: 0, quiet: 0 },
  lastActivityAt: null,
  messageCount: 0,
  following: true,
  ...overrides,
});

describe('structure-row-actions (#2068)', () => {
  it('NodeRowQuickActions открывает чат и свойства с stopPropagation, скрывает quiet-точку и общее число сообщений', () => {
    const onParentClick = vi.fn();
    const onOpenChat = vi.fn();
    const onOpenProperties = vi.fn();

    const { container, rerender } = render(
      <div onClick={onParentClick}>
        <NodeRowQuickActions
          canOpenChat
          chatSummary={makeSummary({
            messageCount: 5,
            unread: { urgent: 0, important: 0, normal: 0, quiet: 2 },
          })}
          onOpenChat={onOpenChat}
          onOpenProperties={onOpenProperties}
        />
      </div>,
    );

    // Тихая точка и общее число прочитанных сообщений не рендерятся.
    expect(container.querySelector('[data-slot="quiet-unread-dot"]')).toBeNull();
    expect(screen.queryByText('5')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: ui.structure.openChat }));
    expect(onOpenChat).toHaveBeenCalledTimes(1);
    expect(onParentClick).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: ui.structure.propertiesTitle }));
    expect(onOpenProperties).toHaveBeenCalledTimes(1);
    expect(onParentClick).not.toHaveBeenCalled();

    // При непрочитанных обычного приоритета показывается бейдж `2`.
    rerender(
      <NodeRowQuickActions
        canOpenChat
        chatSummary={makeSummary({
          messageCount: 5,
          unread: { urgent: 0, important: 0, normal: 2, quiet: 0 },
        })}
        onOpenChat={onOpenChat}
      />,
    );
    expect(screen.getByText('2')).toBeTruthy();
  });

  it('FolderChatPanelButton, NodePropertiesHeader и NodePropertiesResizeHandle работают корректно', () => {
    const onChat = vi.fn();
    const onClose = vi.fn();
    const onPointerDown = vi.fn();

    render(
      <>
        <NodePropertiesHeader
          shownNode={{ id: 'n-1', name: 'Сметы', code: 'СМ-1' } as unknown as ProjectNode}
          kind={undefined}
          isMobile={false}
          onClose={onClose}
        />
        <NodePropertiesResizeHandle onPointerDown={onPointerDown} />
        <FolderChatPanelButton
          chatSummary={makeSummary({
            unread: { urgent: 0, important: 3, normal: 1, quiet: 0 },
          })}
          onClick={onChat}
        />
      </>,
    );

    // Заголовок панели не дублирует имя папки, показывает статичный заголовок и код.
    expect(screen.getByText(ui.structure.propertiesTitle)).toBeTruthy();
    expect(screen.getByText('СМ-1')).toBeTruthy();
    expect(screen.queryByText('Сметы')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: ui.common.close }));
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.pointerDown(screen.getByRole('separator', { name: ui.common.resizePanel }));
    expect(onPointerDown).toHaveBeenCalledTimes(1);

    expect(screen.getByText('3')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: new RegExp(ui.structure.folderChat) }));
    expect(onChat).toHaveBeenCalledTimes(1);
  });
});
