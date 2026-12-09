// Страж шаблона мониторинга Beszel (#1349):
// проверяет закреплённые semver-теги без :latest, явный trade-off docker.sock,
// CONTAINER_DETAILS=false, связь агента по Unix socket без TCP-порта наружу,
// loopback-дефолт панели, --encryptionEnv, network_mode: host, cap_drop: ALL
// на обоих сервисах, :r на S.M.A.R.T.-устройствах и отсутствие жёстко вшитых
// не-loopback IP и секретов.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

const ROOT = new URL('../../', import.meta.url);
const read = (rel) => readFileSync(new URL(rel, ROOT), 'utf8');

describe('шаблон мониторинга Beszel (#1349)', () => {
  const baseCompose = read('infra/monitoring/beszel/docker-compose.yml');
  const smartCompose = read('infra/monitoring/beszel/docker-compose.smart.yml');
  const nvidiaCompose = read('infra/monitoring/beszel/docker-compose.nvidia.yml');
  const envExample = read('infra/monitoring/beszel/.env.example');
  const runbook = read('docs/runbooks/host-monitoring.md');

  it('использует только закреплённые semver-теги образов без :latest', () => {
    for (const [name, content] of [
      ['docker-compose.yml', baseCompose],
      ['docker-compose.nvidia.yml', nvidiaCompose],
    ]) {
      assert.ok(
        !content.includes(':latest'),
        `${name} не должен использовать плавающий тег :latest`,
      );
    }
    assert.match(baseCompose, /image:\s*henrygd\/beszel:\d+\.\d+\.\d+/);
    assert.match(baseCompose, /henrygd\/beszel-agent:\d+\.\d+\.\d+-alpine/);
    assert.match(nvidiaCompose, /henrygd\/beszel-agent-nvidia:\d+\.\d+\.\d+/);
  });

  it('соблюдает hardening: Unix socket, loopback-дефолт, шифрование настроек, CONTAINER_DETAILS=false, cap_drop: ALL', () => {
    assert.ok(
      baseCompose.includes('/var/run/docker.sock:/var/run/docker.sock:ro'),
      'docker.sock должен монтироваться с :ro (защита файла сокета от модификации)',
    );
    const hubSection =
      baseCompose.match(/ {2}beszel:\r?\n[\s\S]*?(?=\r?\n {2}beszel-agent:)/)?.[0] ?? '';
    assert.ok(
      hubSection.includes("CONTAINER_DETAILS: 'false'"),
      'CONTAINER_DETAILS: false обязан быть задан именно в сервисе beszel (Hub), чтобы закрыть эндпоинты логов контейнеров',
    );
    assert.ok(
      baseCompose.includes('LISTEN: /beszel_socket/beszel.sock'),
      'локальный агент обязан слушать Unix socket без TCP-порта в сеть',
    );
    assert.ok(
      !/^\s*LISTEN:\s*['"]?45876/m.test(baseCompose),
      'базовый compose локального агента не должен открывать TCP-порт 45876',
    );
    assert.ok(
      baseCompose.includes('${BESZEL_LISTEN:-127.0.0.1:8090}'),
      'дефолт прослушивания панели обязан быть loopback 127.0.0.1:8090',
    );
    assert.ok(
      baseCompose.includes("'--encryptionEnv'") && baseCompose.includes('BESZEL_ENCRYPTION_KEY'),
      'настройки PocketBase (включая SMTP-пароль) обязаны шифроваться через --encryptionEnv',
    );
    assert.ok(
      !baseCompose.includes('ports:'),
      'beszel использует network_mode: host для исключения обхода UFW через Docker DNAT',
    );
    const hostNetHits = baseCompose.match(/^\s*network_mode:\s*host$/gm) ?? [];
    assert.equal(hostNetHits.length, 2, 'оба сервиса должны использовать network_mode: host');
    const capDropHits = baseCompose.match(/^\s*cap_drop:\r?\n\s*- ALL$/gm) ?? [];
    assert.equal(
      capDropHits.length,
      2,
      'оба сервиса обязаны сбрасывать все capabilities (cap_drop: ALL)',
    );
    const noNewPrivHits = baseCompose.match(/^\s*- no-new-privileges:true$/gm) ?? [];
    assert.equal(noNewPrivHits.length, 2, 'оба сервиса обязаны включать no-new-privileges:true');
    assert.ok(
      baseCompose.includes('beszel_agent_data:/var/lib/beszel-agent'),
      'каталог состояния агента должен быть именованным Docker-томом для работы при cap_drop: ALL',
    );
    assert.ok(baseCompose.includes('mem_limit: ${BESZEL_MEM_LIMIT:-128m}'));
    assert.ok(baseCompose.includes('mem_limit: ${BESZEL_AGENT_MEM_LIMIT:-128m}'));
  });

  it('оверлеи S.M.A.R.T. и NVIDIA GPU подключают read-only устройства (:r), минимальные права и nvml', () => {
    assert.ok(smartCompose.includes('SYS_RAWIO'));
    assert.ok(smartCompose.includes('SYS_ADMIN'));
    assert.ok(
      smartCompose.includes(
        "${BESZEL_SMART_DEVICE:-/dev/nvme0}:${BESZEL_SMART_DEVICE:-/dev/nvme0}:r'",
      ),
      'оверлей S.M.A.R.T. обязан монтировать контроллер диска строго :r',
    );
    assert.ok(nvidiaCompose.includes('GPU_COLLECTOR: nvml'));
    assert.ok(nvidiaCompose.includes('driver: nvidia'));
    assert.ok(nvidiaCompose.includes('SYS_RAWIO'));
    assert.ok(nvidiaCompose.includes('SYS_ADMIN'));
    assert.ok(
      nvidiaCompose.includes(
        "${BESZEL_SMART_DEVICE:-/dev/nvme0}:${BESZEL_SMART_DEVICE:-/dev/nvme0}:r'",
      ),
      'оверлей NVIDIA обязан монтировать контроллер диска строго :r',
    );
  });

  it('шаблон и runbook не содержат жёстко вшитых не-loopback IP и предзаполненных секретов', () => {
    const combined = [baseCompose, smartCompose, nvidiaCompose, envExample, runbook].join('\n');
    const ips = combined.match(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g) ?? [];
    for (const ip of ips) {
      assert.equal(
        ip,
        '127.0.0.1',
        `в шаблоне/runbook не должно быть конкретных IP кроме loopback: найден ${ip}`,
      );
    }
    assert.ok(envExample.includes('BESZEL_LISTEN=127.0.0.1:8090'));
    assert.match(envExample, /^BESZEL_ENCRYPTION_KEY=$/m);
    assert.match(envExample, /^BESZEL_KEY=$/m);
    assert.ok(
      !runbook.includes('http://<SERVER_IP>:8090'),
      'runbook не должен рекомендовать открытый HTTP-доступ к панели по LAN',
    );
  });
});
