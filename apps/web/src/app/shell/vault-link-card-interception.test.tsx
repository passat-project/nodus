// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui } from '@nodus/contracts';

import { VaultLinkCard } from '../../shared/chat/vault-list.js';
import { useLinkInterception } from './use-link-interception.js';

/**
 * Проверка карточки ссылки витрины: кнопка «Показать в чате» вынесена из `<a>`,
 * поэтому capture-перехватчик ссылок в десктоп-оболочке (`useLinkInterception`)
 * не открывает URL в браузере вместо перехода к сообщению.
 */
function Probe({ onJump }: { onJump: () => void }) {
  useLinkInterception(vi.fn(), vi.fn());
  return (
    <VaultLinkCard
      url="https://example.com/spec"
      preview={null}
      author="Иван Иванов"
      createdAt="2026-12-20T00:00:00.000Z"
      conversationId="00000000-0000-4000-8000-0000000000c1"
      messageId="00000000-0000-4000-8000-0000000000m1"
      threadRootId={null}
      onJump={onJump}
    />
  );
}

afterEach(() => {
  cleanup();
  delete window.nodusDesktop;
});

describe('VaultLinkCard + useLinkInterception', () => {
  it('десктоп: клик по «Показать в чате» переходит к сообщению и не открывает ссылку в браузере', () => {
    const openExternal = vi.fn(async () => undefined);
    window.nodusDesktop = { openExternal } as never;
    const onJump = vi.fn();

    render(<Probe onJump={onJump} />);

    const jumpButton = screen.getByRole('button', { name: ui.chat.showInChat });
    expect(jumpButton.closest('a')).toBeNull();

    fireEvent.click(jumpButton);
    expect(onJump).toHaveBeenCalledTimes(1);
    expect(openExternal).not.toHaveBeenCalled();

    const anchor = screen.getByText('https://example.com/spec').closest('a');
    expect(anchor).not.toBeNull();
    fireEvent.click(anchor!);
    expect(openExternal).toHaveBeenCalledWith('https://example.com/spec');
  });
});
