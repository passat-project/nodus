import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import {
  assignDiskLabels,
  collectDisksHealth,
  parseExtraDevicesEnv,
  parseSmartctlDevice,
  writeSnapshotAtomically,
} from './prod-disks-health.mjs';

describe('prod-disks-health (#1609)', () => {
  it('парсит реальный NVMe JSON smartctl (KINGSTON SKC3000S512G)', () => {
    const item = parseSmartctlDevice(
      {
        device: { name: '/dev/nvme0', type: 'nvme', protocol: 'NVMe' },
        model_name: 'KINGSTON SKC3000S512G',
        nvme_total_capacity: 512_110_190_592,
        smart_status: { passed: true },
        nvme_smart_health_information_log: {
          temperature: 55,
          available_spare: 100,
          percentage_used: 12,
          data_units_written: 74_447_733,
          power_on_hours: 3_771,
          media_errors: 0,
        },
      },
      '/dev/nvme0',
    );

    assert.deepEqual(item, {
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
    });
  });

  it('парсит SATA SSD (Wear_Leveling_Count + Total_LBAs_Written) и HDD без lifePercent', () => {
    const ssd = parseSmartctlDevice({
      device: { name: '/dev/sda', type: 'sat', protocol: 'ATA' },
      model_name: 'Samsung SSD 870 EVO 1TB',
      rotation_rate: 0,
      user_capacity: { bytes: 1_000_204_886_016 },
      smart_status: { passed: true },
      temperature: { current: 34 },
      power_on_time: { hours: 4_200 },
      ata_smart_attributes: {
        table: [
          { name: 'Wear_Leveling_Count', value: 94, raw: { value: 62 } },
          { name: 'Total_LBAs_Written', value: 99, raw: { value: 20_000_000_000 } },
          { name: 'Reallocated_Sector_Ct', value: 100, raw: { value: 0 } },
        ],
      },
    });
    assert.equal(ssd?.kind, 'ssd');
    assert.equal(ssd?.lifePercent, 94);
    assert.equal(ssd?.dataWrittenBytes, 20_000_000_000 * 512);
    assert.equal(ssd?.mediaErrors, 0);

    const hdd = parseSmartctlDevice({
      device: { name: '/dev/sdb', type: 'sat', protocol: 'ATA' },
      model_name: 'WDC WD40EFAX-68JH4N1',
      rotation_rate: 5400,
      user_capacity: { bytes: 4_000_787_030_016 },
      smart_status: { passed: true },
      temperature: { current: 37 },
      power_on_time: { hours: 12_400 },
      ata_smart_attributes: {
        table: [{ name: 'Reallocated_Sector_Ct', value: 100, raw: { value: 2 } }],
      },
    });
    assert.equal(hdd?.kind, 'hdd');
    assert.equal(hdd?.lifePercent, null);
    assert.equal(hdd?.mediaErrors, 2);
  });

  it('приоритезирует Media_Wearout_Indicator (233) выше Available_Reservd_Space (232) на Intel/Enterprise SSD', () => {
    const intelSsd = parseSmartctlDevice({
      device: { name: '/dev/sda', type: 'sat', protocol: 'ATA' },
      model_name: 'INTEL SSDSC2KB960G8',
      rotation_rate: 0,
      smart_status: { passed: true },
      ata_smart_attributes: {
        table: [
          { id: 232, name: 'Available_Reservd_Space', value: 100, raw: { value: 0 } },
          { id: 233, name: 'Media_Wearout_Indicator', value: 42, raw: { value: 0 } },
        ],
      },
    });
    assert.equal(intelSsd?.lifePercent, 42);
  });

  it('отбрасывает небезопасные целые (> MAX_SAFE_INTEGER) и пробельные имена модели', () => {
    const disk = parseSmartctlDevice({
      device: { name: '/dev/sda', type: 'sat', protocol: 'ATA' },
      model_name: '   ',
      scsi_model_name: '',
      rotation_rate: 0,
      smart_status: { passed: true },
      ata_smart_attributes: {
        table: [
          { name: 'SSD_Life_Left', value: 80, raw: { value: 0 } },
          // 48-битный вендорский упакованный raw, переполняющий MAX_SAFE_INTEGER после * 1024**3.
          { name: 'Host_Writes_GiB', value: 100, raw: { value: 90_000_000 } },
        ],
      },
    });
    assert.equal(disk?.model, 'sda');
    assert.equal(disk?.lifePercent, 80);
    assert.equal(disk?.dataWrittenBytes, null);
  });

  it('отсеивает устройства без S.M.A.R.T.-метрик (USB-флешки/виртуальные диски)', () => {
    const usb = parseSmartctlDevice({
      device: { name: '/dev/sdc', type: 'sat', protocol: 'ATA' },
      model_name: 'SanDisk Ultra USB 3.0',
    });
    assert.equal(usb, null);
  });

  it('парсит SAS SSD за RAID с уникальным суффиксом устройства и ограничивает percentage_used > 100', () => {
    const sas = parseSmartctlDevice(
      {
        device: { name: '/dev/bus/0', type: 'megaraid,2', protocol: 'SCSI' },
        scsi_model_name: 'HPE MO000800JWFWA',
        user_capacity: { bytes: 800_166_076_416 },
        smart_status: { passed: false },
        scsi_percentage_used_endurance_indicator: 108,
        temperature: { current: 48 },
      },
      '/dev/bus/0',
      'megaraid,2',
    );
    assert.equal(sas?.device, '0-megaraid2');
    assert.equal(sas?.kind, 'sas');
    assert.equal(sas?.lifePercent, 0);
    assert.equal(sas?.smartPassed, false);
  });

  it('collectDisksHealth бросает ошибку при полном сбое smartctl (не затирает последний валидный снимок)', () => {
    assert.throws(
      () => collectDisksHealth(new Date('2026-12-16T11:00:00.000Z'), '', () => null),
      /smartctl --scan-open -j failed/,
    );
    assert.throws(
      () =>
        collectDisksHealth(new Date('2026-12-16T11:00:00.000Z'), '', (args) =>
          args[0] === '--scan-open' ? { devices: [{ name: '/dev/nvme0', type: 'nvme' }] } : null,
        ),
      /no readable S\.M\.A\.R\.T\. metrics/,
    );
  });

  it('collectDisksHealth использует --scan-open, не навязывает -d scsi для /dev/sd* и не блокирует extra-устройство по serial после неудачного парсинга (W17-22)', () => {
    const calls = [];
    const snapshot = collectDisksHealth(
      new Date('2026-12-16T11:00:00.000Z'),
      '/dev/bus/0:megaraid,0',
      (args) => {
        calls.push(args);
        if (args[0] === '--scan-open') {
          return {
            devices: [
              { name: '/dev/sda', type: 'scsi' },
              { name: '/dev/sdb', type: 'scsi' },
            ],
          };
        }
        // Для /dev/sda (SATA) аргумент -d scsi не должен передаваться.
        if (args[0] === '-j' && args[1] === '-a' && args[2] === '/dev/sda') {
          return {
            device: { name: '/dev/sda', type: 'sat', protocol: 'ATA' },
            model_name: 'Samsung SSD 870 EVO',
            serial_number: 'SER-SATA-1',
            rotation_rate: 0,
            smart_status: { passed: true },
            temperature: { current: 31 },
          };
        }
        // /dev/sdb отдаёт serial, но не имеет S.M.A.R.T.-метрик — serial НЕ должен попасть в seenSerials.
        if (args[0] === '-j' && args[1] === '-a' && args[2] === '/dev/sdb') {
          return {
            device: { name: '/dev/sdb', type: 'scsi' },
            model_name: 'RAID Virtual Volume',
            serial_number: 'SER-RAID-0',
          };
        }
        // Extra RAID-устройство с тем же serial должно успешно распарситься.
        if (args.includes('megaraid,0') && args.includes('/dev/bus/0')) {
          return {
            device: { name: '/dev/bus/0', type: 'megaraid,0', protocol: 'SCSI' },
            scsi_model_name: 'HPE SAS SSD',
            serial_number: 'SER-RAID-0',
            smart_status: { passed: true },
            temperature: { current: 40 },
          };
        }
        return null;
      },
    );

    assert.equal(calls[0][0], '--scan-open');
    assert.ok(
      !calls.some(
        (args) => args.includes('-d') && args.includes('scsi') && args.includes('/dev/sda'),
      ),
      'не должен передавать -d scsi для /dev/sda',
    );
    assert.equal(snapshot.disks.length, 2);
    assert.deepEqual(
      snapshot.disks.map((d) => d.device),
      ['sda', '0-megaraid0'],
    );
  });

  it('writeSnapshotAtomically безопасно пишет валидный JSON без оставления временных файлов', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nodus-disks-atomic-'));
    try {
      const target = join(dir, 'disks-health.json');
      writeSnapshotAtomically(target, { collectedAt: '2026-12-16T11:00:00.000Z', disks: [] });
      const parsed = JSON.parse(readFileSync(target, 'utf8'));
      assert.deepEqual(parsed, { collectedAt: '2026-12-16T11:00:00.000Z', disks: [] });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('parseExtraDevicesEnv валидирует пути и типы RAID-устройств и отбрасывает инъекции', () => {
    const parsed = parseExtraDevicesEnv(
      '/dev/bus/0:megaraid,0; /dev/bus/0:megaraid,1; bad;rm -rf /:/dev/sda; /dev/sda:bad$type',
    );
    assert.deepEqual(parsed, [
      { name: '/dev/bus/0', type: 'megaraid,0' },
      { name: '/dev/bus/0', type: 'megaraid,1' },
    ]);
  });

  it('assignDiskLabels оставляет короткое имя для одиночного типа и нумерует одинаковые типы', () => {
    const labeled = assignDiskLabels([
      { device: 'nvme0', kind: 'nvme' },
      { device: 'nvme1', kind: 'nvme' },
      { device: 'sda', kind: 'ssd' },
      { device: 'sdb', kind: 'hdd' },
    ]);
    assert.deepEqual(
      labeled.map((d) => d.label),
      ['NVMe 1', 'NVMe 2', 'SSD', 'HDD'],
    );
  });
});
