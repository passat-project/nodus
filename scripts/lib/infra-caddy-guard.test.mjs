// Страж инфраструктуры корпоративного Linux-хоста (#1221):
// проверяет nginx-прокси (нормализованный X-Forwarded-Proto и X-Real-IP за Caddy),
// очистку клиентских CF-* заголовков и пин модуля в Caddy, проводку
// ASSISTANT_CONTEXT_WINDOW_TOKENS, Redis noeviction, профиль caddy и
// loopback-бинд + лимиты памяти в compose.prod.yaml.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

const ROOT = new URL('../../', import.meta.url);
const read = (rel) => readFileSync(new URL(rel, ROOT), 'utf8');

describe('инфраструктура корпоративного хоста (#1221)', () => {
  it('infra/nginx/web.conf передаёт нормализованный $desktop_scheme и поддерживает X-Real-IP за Caddy', () => {
    const conf = read('infra/nginx/web.conf');
    assert.ok(!conf.includes('X-Forwarded-Proto $scheme;'), 'сырой $scheme ломает API за Caddy');
    assert.ok(
      !conf.includes('X-Forwarded-Proto $nodus_proto;'),
      'сырой $nodus_proto пуст при прямом HTTP — нужен $desktop_scheme',
    );
    const hits = conf.match(/proxy_set_header X-Forwarded-Proto \$desktop_scheme;/g) ?? [];
    assert.equal(
      hits.length,
      4,
      'ожидалось 4 прокси-блока с $desktop_scheme (api uploads, api, ws, onlyoffice)',
    );
    assert.ok(
      conf.includes('map $http_x_real_ip $nodus_proxy_ip'),
      'нет чтения X-Real-IP от Caddy',
    );
    const uploadBlock = conf.match(/location ~ \^\/api\/v1\/\([\s\S]*?\n {2}\}/)?.[0] ?? '';
    assert.ok(
      uploadBlock.includes('tasks/[^/]+/attachments'),
      'стриминговый блок загрузок должен включать tasks/[^/]+/attachments (#495)',
    );
    assert.ok(
      uploadBlock.includes('client_max_body_size 205m;'),
      'стриминговый блок загрузок должен держать запас 205m под multipart-заголовки 200 МиБ файла (#495)',
    );
    const apiBlockLimit = conf.match(/location \/api\/\s*\{[\s\S]*?\n {2}\}/)?.[0] ?? '';
    assert.ok(
      apiBlockLimit.includes('client_max_body_size 200m;'),
      'общий блок /api/ должен сохранять потолок 200m',
    );
  });

  it('infra/nginx/web.conf резолвит nodus_api и nodus_gateway динамически через Docker DNS (#1348)', () => {
    const conf = read('infra/nginx/web.conf');
    assert.ok(
      !conf.includes('proxy_pass http://nodus_api:3001;'),
      'статический proxy_pass http://nodus_api:3001 кэширует IP и даёт 502 после пересоздания контейнера',
    );
    assert.ok(
      !conf.includes('proxy_pass http://nodus_gateway:3002;'),
      'статический proxy_pass http://nodus_gateway:3002 кэширует IP и даёт 502 после пересоздания контейнера',
    );

    const upstreamBlock = conf.match(/upstream nodus_api\s*\{[\s\S]*?\n\}/)?.[0] ?? '';
    assert.ok(
      conf.includes('resolver 127.0.0.11 valid=10s ipv6=off;'),
      'для динамического резолва нужен Docker DNS resolver valid=10s',
    );
    assert.ok(
      upstreamBlock.includes('zone nodus_api') &&
        upstreamBlock.includes('server nodus_api:3001 resolve;') &&
        upstreamBlock.includes('keepalive '),
      'в upstream nodus_api нужны zone, server nodus_api:3001 resolve и keepalive-пул (#1348, #1431)',
    );
    const apiBlock = conf.match(/location \/api\/\s*\{[\s\S]*?\n {2}\}/)?.[0] ?? '';
    assert.ok(
      apiBlock.includes('proxy_pass http://nodus_api;'),
      'в /api/ proxy_pass должен идти на keepalive upstream http://nodus_api без хвостового слэша',
    );

    const wsBlock = conf.match(/location \/socket\.io\/\s*\{[\s\S]*?\n {2}\}/)?.[0] ?? '';
    assert.ok(
      wsBlock.includes('resolver 127.0.0.11 valid=10s ipv6=off;'),
      'в /socket.io/ нужен Docker DNS resolver valid=10s',
    );
    assert.ok(
      wsBlock.includes('set $nodus_gateway_upstream http://nodus_gateway:3002;'),
      'в /socket.io/ нужна переменная upstream',
    );
    assert.ok(
      wsBlock.includes('proxy_pass $nodus_gateway_upstream;'),
      'в /socket.io/ proxy_pass должен быть без хвостового слэша',
    );
    assert.ok(
      wsBlock.includes('proxy_http_version 1.1;'),
      'в /socket.io/ обязателен HTTP/1.1 для WebSocket',
    );
  });

  it('infra/caddy очищает CF-* заголовки, передаёт X-Real-IP и пинит версию cloudflare-модуля', () => {
    const caddyfile = read('infra/caddy/Caddyfile.example');
    assert.ok(
      caddyfile.includes('header_up -CF-Connecting-Ip'),
      'Caddy обязан сбрасывать CF-Connecting-Ip',
    );
    assert.ok(caddyfile.includes('header_up -CF-Visitor'), 'Caddy обязан сбрасывать CF-Visitor');
    assert.ok(
      caddyfile.includes('header_up X-Real-IP {client_ip}'),
      'Caddy обязан выставлять X-Real-IP из {client_ip}',
    );

    const dockerfile = read('infra/caddy/Dockerfile.cloudflare');
    assert.match(
      dockerfile,
      /github\.com\/caddy-dns\/cloudflare@v\d+\.\d+\.\d+/,
      'версия модуля cloudflare DNS-01 должна быть запинена @vX.Y.Z',
    );
  });

  it('docker-compose.yml: проведена ASSISTANT_CONTEXT_WINDOW_TOKENS, Redis noeviction и профиль caddy', () => {
    const compose = read('docker-compose.yml');
    assert.ok(
      compose.includes(
        'ASSISTANT_CONTEXT_WINDOW_TOKENS: ${ASSISTANT_CONTEXT_WINDOW_TOKENS:-128000}',
      ),
      'ASSISTANT_CONTEXT_WINDOW_TOKENS должна быть проведена в api',
    );
    assert.ok(
      compose.includes("'--maxmemory-policy',\n        'noeviction'"),
      'Redis обязан использовать noeviction для BullMQ и Streams',
    );
    assert.ok(compose.includes('container_name: nodus_caddy'), 'отсутствует сервис caddy');
    assert.ok(compose.includes('profiles: [caddy]'), 'caddy обязан жить в профиле [caddy]');
    assert.ok(compose.includes('nodus_caddy_data:'), 'отсутствует том nodus_caddy_data');
  });

  it('compose.prod.yaml закрывает web на loopback, задаёт лимиты памяти и shm_size для postgres', () => {
    const prod = read('compose.prod.yaml');
    assert.ok(
      prod.includes(
        "ports: !override\n      - '${NODUS_WEB_BIND:-127.0.0.1}:${NODUS_WEB_PORT:-3000}:80'",
      ),
      'в compose.prod.yaml порт web обязан по умолчанию биндиться на 127.0.0.1',
    );
    for (const key of [
      'NODUS_WEB_MEM_LIMIT',
      'NODUS_API_MEM_LIMIT',
      'NODUS_GATEWAY_MEM_LIMIT',
      'NODUS_POSTGRES_MEM_LIMIT',
      'NODUS_POSTGRES_SHM_SIZE',
      'NODUS_REDIS_MEM_LIMIT',
      'NODUS_MINIO_MEM_LIMIT',
      'NODUS_OFFICE_MEM_LIMIT',
      'NODUS_GOTENBERG_MEM_LIMIT',
      'NODUS_CADDY_MEM_LIMIT',
      'NODUS_EMBED_MEM_LIMIT',
    ]) {
      assert.ok(prod.includes(key), `в compose.prod.yaml отсутствует ${key}`);
    }
    assert.ok(
      prod.includes('memory: ${NODUS_POSTGRES_MEM_LIMIT:-9g}') &&
        prod.includes('memswap_limit: ${NODUS_POSTGRES_MEM_LIMIT:-9g}'),
      'в compose.prod.yaml дефолт NODUS_POSTGRES_MEM_LIMIT и memswap_limit должны совпадать на 9g (#1773, #1775)',
    );
    assert.ok(
      prod.includes('memory: ${NODUS_EMBED_MEM_LIMIT:-2g}') &&
        prod.includes('memswap_limit: ${NODUS_EMBED_MEM_LIMIT:-2g}'),
      'в compose.prod.yaml дефолт NODUS_EMBED_MEM_LIMIT и memswap_limit должны совпадать на 2g (#1773, #1775)',
    );
  });

  it('docker-compose.yml задаёт опциональный OCR_CPUSET и расширенную ротацию логов api (#1775)', () => {
    const compose = read('docker-compose.yml');
    assert.ok(
      compose.includes("cpuset: '${OCR_CPUSET:-${NODUS_OCR_CPUSET:-}}'"),
      'сервис ocr обязан поддерживать конфигурируемый OCR_CPUSET (пусто по умолчанию)',
    );
    assert.ok(
      compose.includes("max-size: '${NODUS_API_LOG_MAX_SIZE:-100m}'"),
      'сервис api обязан иметь расширенную ротацию логов max-size >= 100m',
    );
    assert.ok(
      compose.includes("max-file: '${NODUS_API_LOG_MAX_FILE:-5}'"),
      'сервис api обязан иметь ротацию max-file >= 5',
    );
  });

  it('infra/nginx/web.conf кэширует /reactions/ с security-заголовками и без SPA-фолбэка (#1956)', () => {
    const conf = read('infra/nginx/web.conf');
    const block = conf.match(/location \/reactions\/\s*\{[\s\S]*?\n {2}\}/)?.[0] ?? '';
    assert.ok(
      block.length > 0,
      'отсутствует отдельный location /reactions/ в infra/nginx/web.conf',
    );
    assert.ok(
      block.includes("Cache-Control 'public, max-age=604800, stale-while-revalidate=86400' always"),
      'location /reactions/ должен кэшировать WebP-реакции на неделю со stale-while-revalidate',
    );
    assert.ok(
      block.includes('try_files $uri =404;'),
      'location /reactions/ обязан отдавать 404, а не SPA index.html',
    );
    for (const hdr of [
      'Strict-Transport-Security',
      'X-Content-Type-Options',
      'X-Frame-Options',
      'Referrer-Policy',
    ]) {
      assert.ok(block.includes(hdr), `location /reactions/ обязан повторять заголовок ${hdr}`);
    }
  });
});
