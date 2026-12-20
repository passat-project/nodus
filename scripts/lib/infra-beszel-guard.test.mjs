// Страж шаблона мониторинга Beszel (#1349, #1706 W17-13):
// проверяет закреплённые по @sha256: digest образы без :latest,
// изоляцию Docker API через read-only socket-proxy (без прямого docker.sock в beszel-agent),
// отсутствие CAP_SYS_ADMIN/SYS_RAWIO и /dev/nvme*, read_only: true,
// CONTAINER_DETAILS=false, связь агента по Unix socket, loopback-дефолт панели,
// --encryptionEnv, cap_drop: ALL на всех сервисах и отсутствие вшитых IP/секретов.

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

const ROOT = new URL('../../', import.meta.url);
const read = (rel) => readFileSync(new URL(rel, ROOT), 'utf8');

describe('шаблон мониторинга Beszel (#1349, #1706)', () => {
  const baseCompose = read('infra/monitoring/beszel/docker-compose.yml');
  const nvidiaCompose = read('infra/monitoring/beszel/docker-compose.nvidia.yml');
  const envExample = read('infra/monitoring/beszel/.env.example');
  const runbook = read('docs/runbooks/host-monitoring.md');

  it('использует только закреплённые semver-теги с @sha256: digest без :latest', () => {
    for (const [name, content] of [
      ['docker-compose.yml', baseCompose],
      ['docker-compose.nvidia.yml', nvidiaCompose],
    ]) {
      assert.ok(
        !content.includes(':latest'),
        `${name} не должен использовать плавающий тег :latest`,
      );
    }
    assert.match(baseCompose, /image:\s*henrygd\/beszel:\d+\.\d+\.\d+@sha256:[a-f0-9]{64}/);
    assert.match(baseCompose, /henrygd\/beszel-agent:\d+\.\d+\.\d+-alpine@sha256:[a-f0-9]{64}/);
    assert.match(baseCompose, /tecnativa\/docker-socket-proxy:v\d+\.\d+\.\d+@sha256:[a-f0-9]{64}/);
    assert.match(nvidiaCompose, /henrygd\/beszel-agent-nvidia:\d+\.\d+\.\d+@sha256:[a-f0-9]{64}/);
  });

  it('изолирует docker.sock через read-only socket-proxy и включает read_only: true на всех контейнерах', () => {
    const proxySection =
      baseCompose.match(/ {2}socket-proxy:\r?\n[\s\S]*?(?=\r?\n {2}beszel:)/)?.[0] ?? '';
    const hubSection =
      baseCompose.match(/ {2}beszel:\r?\n[\s\S]*?(?=\r?\n {2}beszel-agent:)/)?.[0] ?? '';
    const agentSection =
      baseCompose.match(/ {2}beszel-agent:\r?\n[\s\S]*?(?=\r?\nvolumes:)/)?.[0] ?? '';

    assert.ok(
      proxySection.includes('/var/run/docker.sock:/var/run/docker.sock:ro'),
      'docker.sock должен быть примонтирован только к socket-proxy',
    );
    assert.ok(proxySection.includes("POST: '0'"), 'socket-proxy обязан запрещать POST-мутации');
    assert.ok(
      proxySection.includes("CONTAINERS: '1'"),
      'socket-proxy открывает только чтение контейнеров',
    );
    assert.ok(proxySection.includes("INFO: '1'"), 'socket-proxy открывает только чтение INFO');
    assert.ok(
      proxySection.includes("'127.0.0.1:${BESZEL_DOCKER_PROXY_PORT:-2375}:2375'"),
      'socket-proxy обязан публиковаться строго на 127.0.0.1',
    );
    assert.ok(
      !agentSection.includes('/var/run/docker.sock'),
      'beszel-agent не должен напрямую монтировать /var/run/docker.sock (W17-13)',
    );
    assert.ok(
      agentSection.includes("DOCKER_HOST: 'tcp://127.0.0.1:${BESZEL_DOCKER_PROXY_PORT:-2375}'"),
      'beszel-agent обязан читать Docker API через локальный socket-proxy',
    );
    assert.ok(
      hubSection.includes("CONTAINER_DETAILS: 'false'"),
      'CONTAINER_DETAILS: false обязан быть задан именно в сервисе beszel (Hub)',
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
    const readOnlyHits = baseCompose.match(/^\s*read_only:\s*true$/gm) ?? [];
    assert.equal(readOnlyHits.length, 3, 'все 3 сервиса обязаны работать с read_only: true');
    const capDropHits = baseCompose.match(/^\s*cap_drop:\r?\n\s*- ALL$/gm) ?? [];
    assert.equal(capDropHits.length, 3, 'все 3 сервиса обязаны сбрасывать все capabilities');
    const noNewPrivHits = baseCompose.match(/^\s*- no-new-privileges:true$/gm) ?? [];
    assert.equal(noNewPrivHits.length, 3, 'все 3 сервиса обязаны включать no-new-privileges:true');
  });

  it('не выдаёт CAP_SYS_ADMIN/SYS_RAWIO и удалил привилегированный smart-оверлей (W17-13)', () => {
    assert.equal(
      existsSync(new URL('infra/monitoring/beszel/docker-compose.smart.yml', ROOT)),
      false,
      'привилегированный docker-compose.smart.yml должен быть удалён (S.M.A.R.T. собирается на хосте)',
    );
    assert.ok(
      !/^\s*cap_add:/m.test(nvidiaCompose),
      'nvidia-оверлей не должен добавлять capabilities',
    );
    assert.ok(
      !/^\s*-\s*SYS_ADMIN\b/m.test(nvidiaCompose),
      'nvidia-оверлей не должен выдавать CAP_SYS_ADMIN',
    );
    assert.ok(
      !/^\s*-\s*SYS_RAWIO\b/m.test(nvidiaCompose),
      'nvidia-оверлей не должен выдавать CAP_SYS_RAWIO',
    );
    assert.ok(nvidiaCompose.includes('GPU_COLLECTOR: nvml'));
    assert.ok(nvidiaCompose.includes('driver: nvidia'));
  });

  it('шаблон и runbook не содержат жёстко вшитых не-loopback IP и предзаполненных секретов', () => {
    const combined = [baseCompose, nvidiaCompose, envExample, runbook].join('\n');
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
