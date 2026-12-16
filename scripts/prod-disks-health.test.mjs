import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  assignDiskLabels,
  parseExtraDevicesEnv,
  parseSmartctlDevice,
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
