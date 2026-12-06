// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ContactPerson } from '@nodus/contracts';

import { contactFields } from './contact-fields.js';

/** Тесты интерактивных ссылок tel:/mailto: в колонках контактов CRM (#1283). */
describe('contactFields', () => {
  afterEach(cleanup);

  it('рендерит кликабельные ссылки tel: и mailto: со stopPropagation', () => {
    const contact = {
      id: 'c-1',
      fullName: 'Сергей Иванов',
      position: 'Директор',
      phone: '+375 (29) 123-45-67',
      email: 'ceo@partner.by',
      archivedAt: null,
    } as unknown as ContactPerson;

    const phoneField = contactFields.find((f) => f.id === 'phone')!;
    const emailField = contactFields.find((f) => f.id === 'email')!;
    const parentClick = vi.fn();

    render(
      <div onClick={parentClick}>
        {phoneField.render(contact)}
        {emailField.render(contact)}
      </div>,
    );

    const tel = screen.getByRole('link', { name: '+375 (29) 123-45-67' });
    expect(tel.getAttribute('href')).toBe('tel:+375291234567');
    fireEvent.click(tel);

    const mail = screen.getByRole('link', { name: 'ceo@partner.by' });
    expect(mail.getAttribute('href')).toBe('mailto:ceo@partner.by');
    fireEvent.click(mail);

    expect(parentClick).not.toHaveBeenCalled();
  });
});
