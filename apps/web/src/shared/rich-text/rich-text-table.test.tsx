// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { copyTableToClipboard, spreadsheetSafeCell } from './rich-text-table-utils.js';
import { RichTextTable } from './rich-text-table.js';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function renderSampleTable(isChat = true) {
  return render(
    <RichTextTable isChat={isChat}>
      <thead>
        <tr>
          <th className="rt-table-th">ФИО</th>
          <th className="rt-table-th">Отдел</th>
          <th className="rt-table-th">Телефон</th>
        </tr>
      </thead>
      <tbody>
        <tr>
          <td className="rt-table-td">Иванов И.И.</td>
          <td className="rt-table-td">ОКР</td>
          <td className="rt-table-td">+375 29 111-11-11</td>
        </tr>
        <tr>
          <td className="rt-table-td">Петров П.П.</td>
          <td className="rt-table-td">ГИП</td>
          <td className="rt-table-td">+375 29 222-22-22</td>
        </tr>
      </tbody>
    </RichTextTable>,
  );
}

describe('spreadsheetSafeCell', () => {
  it('нейтрализует формульные префиксы SEC-13, не портя телефоны и числа', () => {
    expect(spreadsheetSafeCell('=HYPERLINK("https://evil.example")')).toBe(
      '\'=HYPERLINK("https://evil.example")',
    );
    expect(spreadsheetSafeCell('@SUM(1,2)')).toBe("'@SUM(1,2)");
    expect(spreadsheetSafeCell(' =CMD|calc')).toBe("' =CMD|calc");
    expect(spreadsheetSafeCell('+CMD|calc')).toBe("'+CMD|calc");
    expect(spreadsheetSafeCell('+375 (29) 111-22-33')).toBe('+375 (29) 111-22-33');
    expect(spreadsheetSafeCell('-42,5')).toBe('-42,5');
  });

  it('пишет HTML и TSV через ClipboardItem с экранированием и mso-number-format', async () => {
    const write = vi.fn().mockResolvedValue(undefined);
    const OriginalClipboardItem = globalThis.ClipboardItem;
    const captured: Record<string, Blob>[] = [];
    class MockClipboardItem {
      constructor(data: Record<string, Blob>) {
        captured.push(data);
      }
    }
    Object.defineProperty(globalThis, 'ClipboardItem', {
      value: MockClipboardItem,
      configurable: true,
    });
    Object.defineProperty(navigator, 'clipboard', {
      value: { write },
      configurable: true,
    });
    try {
      const table = document.createElement('table');
      table.innerHTML =
        '<thead><tr><th>Имя</th></tr></thead><tbody><tr><td>=CMD|&lt;x&gt;</td></tr></tbody>';
      expect(await copyTableToClipboard(table)).toBe(true);
      expect(write).toHaveBeenCalledTimes(1);
      const htmlBlob = captured[0]?.['text/html'];
      const textBlob = captured[0]?.['text/plain'];
      expect(htmlBlob).toBeTruthy();
      expect(textBlob).toBeTruthy();
      const htmlText = await htmlBlob!.text();
      const plainText = await textBlob!.text();
      expect(htmlText).toContain('mso-number-format');
      expect(htmlText).toContain("'&#61;CMD|&lt;x&gt;".replace('&#61;', '='));
      expect(plainText).toBe("Имя\n'=CMD|<x>");
    } finally {
      Object.defineProperty(globalThis, 'ClipboardItem', {
        value: OriginalClipboardItem,
        configurable: true,
      });
    }
  });
});

describe('RichTextTable', () => {
  it('показывает габарит таблицы (3 × 3) и кнопки действий', () => {
    renderSampleTable();
    expect(screen.getByText('3 × 3')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Копировать таблицу' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Развернуть таблицу' })).toBeTruthy();
  });

  it('копирует таблицу в буфер обмена (TSV) и показывает подтверждение', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    renderSampleTable();
    fireEvent.click(screen.getByRole('button', { name: 'Копировать таблицу' }));

    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(
        'ФИО\tОтдел\tТелефон\nИванов И.И.\tОКР\t+375 29 111-11-11\nПетров П.П.\tГИП\t+375 29 222-22-22',
      );
    });
    expect(screen.getByRole('button', { name: 'Скопировано' })).toBeTruthy();
  });

  it('открывает ленивое окно просмотра с закреплённой первой колонкой и переключателем переноса', async () => {
    renderSampleTable();
    fireEvent.click(screen.getByRole('button', { name: 'Развернуть таблицу' }));

    const dialog = await screen.findByRole('dialog');
    expect(dialog).toBeTruthy();
    const expandedTable = dialog.querySelector('table');
    expect(expandedTable?.classList.contains('rt-table-sticky-first')).toBe(true);
    expect(expandedTable?.classList.contains('rt-table-nowrap')).toBe(false);

    const wrapBtn = screen.getByRole('button', { name: 'Перенос строк' });
    expect(wrapBtn.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(wrapBtn);
    expect(expandedTable?.classList.contains('rt-table-nowrap')).toBe(true);
    expect(screen.getByRole('button', { name: 'Без переноса' }).getAttribute('aria-pressed')).toBe(
      'false',
    );

    fireEvent.click(screen.getByRole('button', { name: 'Закрыть просмотр таблицы' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
