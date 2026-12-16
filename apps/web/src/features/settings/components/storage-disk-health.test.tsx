// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui, type StorageDiskHealth, type StorageDiskHealthItem } from '@nodus/contracts';

import { StorageDiskHealthDialog } from './storage-disk-health-dialog.js';
import { StorageDiskHealthTrigger } from './storage-disk-health-trigger.js';

const strings = ui.portalSettings.storage;

/** Создаёт тестовый элемент физического диска с переопределяемыми полями. */
function makeDisk(overrides: Partial<StorageDiskHealthItem> = {}): StorageDiskHealthItem {
  return {
    device: 'nvme0',
    kind: 'nvme',
    label: 'NVMe',
    model: 'KINGSTON SKC3000S512G',
    capacityBytes: 512_110_190_592,
    lifePercent: 88,
    smartPassed: true,
    temperatureC: 55,
    powerOnHours: 3_771,
    dataWrittenBytes: 38_117_239_296_000,
    availableSparePercent: 100,
    mediaErrors: 0,
    ...overrides,
  };
}

afterEach(() => {
  cleanup();
});

describe('StorageDiskHealthTrigger и StorageDiskHealthDialog (#1609)', () => {
  it('для 1 диска показывает короткое имя и процент жизни и вызывает onOpen', () => {
    const onOpen = vi.fn();
    const health: StorageDiskHealth = {
      collectedAt: '2026-12-16T11:00:00.000Z',
      disks: [makeDisk()],
    };
    render(<StorageDiskHealthTrigger diskHealth={health} onOpen={onOpen} />);

    const btn = screen.getByRole('button', { name: strings.kpi.diskHealthOpenAria });
    expect(btn.textContent).toContain('NVMe');
    expect(btn.textContent).toContain('88%');
    fireEvent.click(btn);
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it('для 2 дисков показывает оба коротких имени и значения (NVMe + HDD)', () => {
    const health: StorageDiskHealth = {
      collectedAt: '2026-12-16T11:00:00.000Z',
      disks: [
        makeDisk(),
        makeDisk({
          device: 'sda',
          kind: 'hdd',
          label: 'HDD',
          model: 'WDC WD40EFAX',
          lifePercent: null,
          temperatureC: 37,
        }),
      ],
    };
    render(<StorageDiskHealthTrigger diskHealth={health} onOpen={vi.fn()} />);

    const btn = screen.getByRole('button', { name: strings.kpi.diskHealthOpenAria });
    expect(btn.textContent).toContain('NVMe');
    expect(btn.textContent).toContain('88%');
    expect(btn.textContent).toContain('HDD');
    expect(btn.textContent).toContain(strings.kpi.diskHealthOkShort);
  });

  it('для 3+ дисков сворачивается в компактную сводку с минимальным ресурсом', () => {
    const health: StorageDiskHealth = {
      collectedAt: '2026-12-16T11:00:00.000Z',
      disks: [
        makeDisk({ device: 'nvme0', label: 'NVMe', lifePercent: 88 }),
        makeDisk({ device: 'sda', kind: 'ssd', label: 'SSD', lifePercent: 24 }),
        makeDisk({ device: 'sdb', kind: 'hdd', label: 'HDD', lifePercent: null }),
      ],
    };
    render(<StorageDiskHealthTrigger diskHealth={health} onOpen={vi.fn()} />);

    const btn = screen.getByRole('button', { name: strings.kpi.diskHealthOpenAria });
    expect(btn.textContent).toContain('3 диска');
    expect(btn.textContent).toContain('от 24%');
  });

  it('в компактном режиме карточки (compact) показывает только минимальный процент без счётчика дисков', () => {
    const health: StorageDiskHealth = {
      collectedAt: '2026-12-16T11:00:00.000Z',
      disks: [
        makeDisk({ device: 'nvme0', label: 'NVMe', lifePercent: 88 }),
        makeDisk({ device: 'sda', kind: 'ssd', label: 'SSD', lifePercent: 24 }),
        makeDisk({ device: 'sdb', kind: 'hdd', label: 'HDD', lifePercent: null }),
      ],
    };
    render(<StorageDiskHealthTrigger diskHealth={health} onOpen={vi.fn()} compact />);

    const btn = screen.getByRole('button', { name: strings.kpi.diskHealthOpenAria });
    expect(btn.textContent?.trim()).toBe('24%');
  });

  it('подсвечивает чип предупреждением и добавляет подсказку при устаревшем снимке (>24 ч)', () => {
    const health: StorageDiskHealth = {
      collectedAt: '2025-01-01T00:00:00.000Z',
      disks: [makeDisk({ lifePercent: 92 })],
    };
    render(<StorageDiskHealthTrigger diskHealth={health} onOpen={vi.fn()} compact />);

    const btn = screen.getByRole('button', { name: strings.kpi.diskHealthOpenAria });
    expect(btn.className).toContain('text-warning');
    expect(btn.getAttribute('title')).toContain(strings.dialogs.diskHealthStaleNotice);
  });

  it('для HDD с ошибками носителя выводит «сбой», а при smartPassed: null — «—»', () => {
    const badHdd: StorageDiskHealth = {
      collectedAt: '2026-12-16T11:00:00.000Z',
      disks: [
        makeDisk({
          device: 'sdb',
          kind: 'hdd',
          label: 'HDD',
          lifePercent: null,
          smartPassed: true,
          mediaErrors: 3,
        }),
      ],
    };
    const { rerender } = render(
      <StorageDiskHealthTrigger diskHealth={badHdd} onOpen={vi.fn()} compact />,
    );
    const dangerBtn = screen.getByRole('button', { name: strings.kpi.diskHealthOpenAria });
    expect(dangerBtn.textContent?.trim()).toBe(strings.kpi.diskHealthFailShort);
    expect(dangerBtn.className).toContain('text-danger');

    const unknownHdd: StorageDiskHealth = {
      collectedAt: '2026-12-16T11:00:00.000Z',
      disks: [
        makeDisk({
          device: 'sdc',
          kind: 'hdd',
          label: 'HDD',
          lifePercent: null,
          smartPassed: null,
          temperatureC: 39,
          mediaErrors: null,
        }),
      ],
    };
    rerender(<StorageDiskHealthTrigger diskHealth={unknownHdd} onOpen={vi.fn()} compact />);
    expect(
      screen.getByRole('button', { name: strings.kpi.diskHealthOpenAria }).textContent?.trim(),
    ).toBe('—');
  });

  it('StorageDiskHealthDialog сортирует диски по риску (сначала сбой/меньший ресурс) и предупреждает об устаревании', () => {
    const health: StorageDiskHealth = {
      collectedAt: '2025-01-01T00:00:00.000Z',
      disks: [
        makeDisk({
          device: 'nvme0',
          label: 'NVMe',
          model: 'KINGSTON SKC3000S512G',
          lifePercent: 88,
        }),
        makeDisk({
          device: 'sg0',
          kind: 'sas',
          label: 'SAS',
          model: 'HPE SAS 800G',
          lifePercent: 62,
          temperatureC: 44,
        }),
        makeDisk({
          device: 'sdb',
          kind: 'hdd',
          label: 'HDD',
          model: 'WDC WD40EFAX',
          lifePercent: null,
          temperatureC: 37,
        }),
      ],
    };
    render(<StorageDiskHealthDialog open diskHealth={health} onClose={vi.fn()} />);

    expect(screen.getByText(strings.dialogs.diskHealthTitle)).toBeTruthy();
    expect(screen.getByText(strings.dialogs.diskHealthStaleNotice)).toBeTruthy();
    expect(screen.getByText('KINGSTON SKC3000S512G')).toBeTruthy();
    expect(screen.getByText('HPE SAS 800G')).toBeTruthy();
    expect(screen.getByText('WDC WD40EFAX')).toBeTruthy();
    expect(screen.getAllByText('62%')).toHaveLength(2);

    // Более изношенный SAS (62%) должен отображаться выше NVMe (88%).
    const sasPos = document.body.innerHTML.indexOf('HPE SAS 800G');
    const nvmePos = document.body.innerHTML.indexOf('KINGSTON SKC3000S512G');
    expect(sasPos).toBeGreaterThan(-1);
    expect(nvmePos).toBeGreaterThan(sasPos);
  });
});
