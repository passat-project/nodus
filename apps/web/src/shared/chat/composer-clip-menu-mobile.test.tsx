// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ui } from '@nodus/contracts';

const h = vi.hoisted(() => ({
  openPoll: vi.fn(),
}));

vi.mock('../lib/use-mobile.js', () => ({
  useIsTouchOrMobile: () => true,
}));
vi.mock('./dialog-stores.js', () => ({
  usePollDialog: { getState: () => ({ open: h.openPoll }) },
}));
vi.mock('./composer-files.js', () => ({
  addFiles: vi.fn(),
}));

import { ComposerClipMenu } from './composer-clip-menu.js';

/** Тест мобильной шторки скрепки с камерой телефона (#1283). */
describe('ComposerClipMenu (мобильная шторка)', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(cleanup);

  it('по клику открывает AdaptiveSheet с пунктами Камера / Фото / Файл / Опрос', () => {
    const clickSpy = vi
      .spyOn(HTMLInputElement.prototype, 'click')
      .mockImplementation(() => undefined);
    render(
      <ComposerClipMenu
        draftKey="c-1"
        conversationId="c-1"
        pollEnabled
        disabled={false}
        align=""
        islandRef={{ current: null }}
      />,
    );

    const clipBtn = screen.getByRole('button', { name: ui.chat.attachFile });
    fireEvent.click(clipBtn);

    fireEvent.click(screen.getByRole('button', { name: ui.mobile.chat.takePhoto }));
    expect(clickSpy).toHaveBeenCalledTimes(1);

    fireEvent.click(clipBtn);
    fireEvent.click(screen.getByRole('button', { name: ui.mobile.chat.photoOrVideo }));
    expect(clickSpy).toHaveBeenCalledTimes(2);

    fireEvent.click(clipBtn);
    fireEvent.click(screen.getByRole('button', { name: ui.mobile.chat.attachFile }));
    expect(clickSpy).toHaveBeenCalledTimes(3);

    fireEvent.click(clipBtn);
    fireEvent.click(screen.getByRole('button', { name: ui.mobile.chat.createPoll }));
    expect(h.openPoll).toHaveBeenCalledWith('c-1');

    clickSpy.mockRestore();
  });

  it('pollEnabled=false (личная переписка): пункта «Опрос» в шторке нет (#1793)', () => {
    render(
      <ComposerClipMenu
        draftKey="c-1"
        conversationId="c-1"
        pollEnabled={false}
        disabled={false}
        align=""
        islandRef={{ current: null }}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: ui.chat.attachFile }));
    expect(screen.queryByRole('button', { name: ui.mobile.chat.createPoll })).toBeNull();
  });
});
