// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('./attach-send-dialog.js', () => ({
  AttachSendDialogHost: () => <div data-testid="attach-host" />,
}));
vi.mock('./chat-media-lightbox-host.js', () => ({
  ChatMediaLightboxHost: () => <div data-testid="lightbox-host" />,
}));
vi.mock('./delete-dialog.js', () => ({
  DeleteDialogHost: () => <div data-testid="delete-host" />,
}));
vi.mock('./entity-link-picker-dialog.js', () => ({
  EntityLinkPickerDialogHost: () => <div data-testid="entity-link-host" />,
}));
vi.mock('./forward-dialog.js', () => ({
  ForwardDialogHost: () => <div data-testid="forward-host" />,
}));
vi.mock('./poll-create-dialog.js', () => ({
  PollCreateDialogHost: () => <div data-testid="poll-host" />,
}));
vi.mock('./selection-quote-bubble.js', () => ({
  SelectionQuoteBubble: () => null,
}));
vi.mock('./unpin-dialog.js', () => ({
  UnpinDialogHost: () => <div data-testid="unpin-host" />,
}));

import { ChatDialogHosts } from './dialog-hosts.js';
import {
  useAttachSendDialog,
  useEntityLinkPickerDialog,
  useForwardDialog,
  usePollDialog,
} from './dialog-stores.js';
import { useMediaLightboxStore } from './media-lightbox-store.js';

afterEach(() => {
  cleanup();
  useForwardDialog.getState().close();
  usePollDialog.getState().close();
  useEntityLinkPickerDialog.getState().close();
  useAttachSendDialog.getState().close();
  useMediaLightboxStore.getState().close();
});

describe('ChatDialogHosts — ленивое монтирование диалогов чата', () => {
  it('не монтирует ленивые диалоги при пустых сторах и монтирует каждый при открытии', async () => {
    render(<ChatDialogHosts />);

    expect(screen.queryByTestId('forward-host')).toBeNull();
    expect(screen.queryByTestId('poll-host')).toBeNull();
    expect(screen.queryByTestId('entity-link-host')).toBeNull();
    expect(screen.queryByTestId('lightbox-host')).toBeNull();
    expect(screen.queryByTestId('attach-host')).toBeNull();

    act(() => {
      useForwardDialog.getState().open('c-1', ['m-1']);
      usePollDialog.getState().open('c-1');
      useEntityLinkPickerDialog.getState().open('c-1');
      useMediaLightboxStore.getState().open({
        initialAttachmentId: 'a-1',
        initialItems: [],
        context: { mode: 'static', items: [], canForward: false },
      });
    });

    expect(await screen.findByTestId('forward-host')).toBeTruthy();
    expect(await screen.findByTestId('poll-host')).toBeTruthy();
    expect(await screen.findByTestId('entity-link-host')).toBeTruthy();
    expect(await screen.findByTestId('lightbox-host')).toBeTruthy();
  });
});
