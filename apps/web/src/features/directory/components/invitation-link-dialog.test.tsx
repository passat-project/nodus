// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui } from '@nodus/contracts';

import { copyTokenLink, InvitationLinkDialog, TokenLinkField } from './invitation-link-dialog.js';

const LINK = `http://localhost/invite/${'t'.repeat(64)}`;

const writeText = vi.fn(async () => undefined);

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

Object.defineProperty(navigator, 'clipboard', {
  value: { writeText },
  configurable: true,
});

describe('ссылка приглашения (#101)', () => {
  it('поле показывает полную ссылку в title и копирует по кнопке', async () => {
    render(<TokenLinkField link={LINK} />);
    const field = screen.getByRole('textbox', { name: ui.employees.inviteLinkLabel });
    expect(field.getAttribute('title')).toBe(LINK);
    expect(field.textContent).toBe(LINK);
    fireEvent.click(screen.getByRole('button', { name: ui.employees.inviteCopyLink }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(LINK));
  });

  it('окно: копирует только иконка, показывает статус отправки и запасную ссылку (В4)', async () => {
    const onOpenChange = vi.fn();
    render(
      <InvitationLinkDialog
        open
        onOpenChange={onOpenChange}
        title={ui.employees.inviteLinkTitle}
        lead={ui.employees.inviteLinkLead}
        email="ivanov@passatproekt.by"
        mailDelivery={{ status: 'sent' }}
        link={LINK}
        expiresAt={new Date(Date.now() + 60_000).toISOString()}
      />,
    );
    expect(screen.getByRole('status').textContent).toContain('ivanov@passatproekt.by');
    expect(
      screen.getByRole('textbox', { name: ui.mail.delivery.backupLinkLabel }).getAttribute('title'),
    ).toBe(LINK);
    const copyButtons = screen.getAllByRole('button', { name: ui.employees.inviteCopyLink });
    expect(copyButtons).toHaveLength(1);
    fireEvent.click(copyButtons[0]!);
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(LINK));
    fireEvent.click(screen.getByRole('button', { name: ui.common.close }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('показывает статусы stub, not_configured и failed с причиной', () => {
    const baseProps = {
      open: true,
      onOpenChange: () => undefined,
      title: ui.employees.inviteLinkTitle,
      lead: ui.employees.inviteLinkLead,
      email: 'ivanov@passatproekt.by',
      link: LINK,
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    };
    const { rerender } = render(
      <InvitationLinkDialog {...baseProps} mailDelivery={{ status: 'stub' }} />,
    );
    expect(screen.getByRole('status').textContent).toContain(ui.mail.delivery.stub);

    rerender(<InvitationLinkDialog {...baseProps} mailDelivery={{ status: 'not_configured' }} />);
    expect(screen.getByRole('status').textContent).toContain(ui.mail.delivery.notConfigured);

    rerender(
      <InvitationLinkDialog
        {...baseProps}
        mailDelivery={{ status: 'failed', reasonCode: 'timeout' }}
      />,
    );
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('ivanov@passatproekt.by');
    expect(alert.textContent).toContain(ui.mail.delivery.reasons.timeout);
  });

  it('copyTokenLink не роняет интерфейс, если буфер недоступен', async () => {
    writeText.mockRejectedValueOnce(new Error('denied'));
    await expect(copyTokenLink(LINK)).resolves.toBeUndefined();
  });
});
