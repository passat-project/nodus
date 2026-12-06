#!/usr/bin/env node
/**
 * Генератор мира нагрузки #117 / #473: BOT_COUNT ботов-сотрудников + 10 командных
 * бесед по BOT_COUNT/10 участников + общий канал на всех. Беседы, роли и боты
 * пишутся в БД напрямую (run/bots.sql → docker exec psql) — мимо outbox.
 *
 * Поддерживает два режима запуска:
 * 1) Локальный dev (как в #117): логин админа по PASSWORD + корневой .env.
 * 2) Боевой Linux-стенд (#473): ENV_FILE=/srv/nodus/.env и BOT_PASSWORD=… —
 *    права читаются из role_permissions роли BOT_ROLE (по умолчанию admin),
 *    а argon2id-хэш для login-storm вычисляется внутри nodus_api без пароля админа.
 *
 * Вычистка мира (полная, включая search_chunks/search_documents/events):
 *   docker exec -i nodus_postgres psql -U nodus -d nodus < run/cleanup.sql
 */
import { createHmac, randomUUID } from 'node:crypto';
import { execFileSync, execSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const API = process.env.API ?? 'http://127.0.0.1:3001';
const BOT_COUNT = Number(process.env.BOTS ?? 300);
const TEAMS = 10;
const TOKEN_TTL_S = Number(process.env.TOKEN_TTL_S ?? 30 * 3600);
const ADMIN_EMAIL = process.env.ADMIN_EMAIL ?? 'admin@nodus.by';
const ADMIN_PASSWORD = process.env.PASSWORD ?? '';
const BOT_PASSWORD = process.env.BOT_PASSWORD ?? '';
const BOT_ROLE = process.env.BOT_ROLE ?? 'admin';
const ENV_FILE = process.env.ENV_FILE ?? '';
const PG = 'docker exec -i nodus_postgres psql -U nodus -d nodus';

/** Читает переменные окружения из указанного ENV_FILE или корневого .env монорепо. */
function loadEnv() {
  const pathOrUrl = ENV_FILE || new URL('../../../../.env', import.meta.url);
  const raw = readFileSync(pathOrUrl, 'utf8');
  const env = {};
  for (const line of raw.split(/\r?\n/)) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (m && !line.trim().startsWith('#')) {
      env[m[1]] = m[2]
        .trim()
        .replace(/^["']|["']$/g, '')
        .split(' #')[0]
        .trim();
    }
  }
  return env;
}

/** Выполняет SQL-запрос к PostgreSQL внутри контейнера nodus_postgres. */
function psql(sql) {
  return execFileSync(
    'docker',
    ['exec', 'nodus_postgres', 'psql', '-U', 'nodus', '-d', 'nodus', '-At', '-c', sql],
    { encoding: 'utf8' },
  ).trim();
}

const b64url = (buf) =>
  buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const enc = (obj) => b64url(Buffer.from(JSON.stringify(obj)));

/** Подписывает JWT-токен ботов тем же HS256-секретом, что и nodus_api/nodus_gateway. */
function signJwt(payload, secret) {
  const head = enc({ alg: 'HS256', typ: 'JWT' });
  const iat = Math.floor(Date.now() / 1000);
  const body = enc({ ...payload, iat, exp: iat + TOKEN_TTL_S });
  const sig = b64url(createHmac('sha256', secret).update(`${head}.${body}`).digest());
  return `${head}.${body}.${sig}`;
}

/** Вычисляет честный argon2id-хэш для ботов (используется в login-storm) внутри nodus_api. */
function computeBotArgon2Hash(password) {
  const out = execFileSync(
    'docker',
    [
      'exec',
      '-i',
      '-w',
      '/app/apps/api',
      'nodus_api',
      'node',
      '--input-type=module',
      '-e',
      'import fs from "node:fs"; import argon2 from "argon2"; const pw = fs.readFileSync(0, "utf8"); console.log(await argon2.hash(pw, { type: argon2.argon2id }));',
    ],
    { input: password, encoding: 'utf8' },
  ).trim();
  if (!out.startsWith('$argon2')) throw new Error(`unexpected argon2 hash: ${out.slice(0, 20)}`);
  return out;
}

const env = loadEnv();
if (!env.JWT_SECRET) throw new Error('JWT_SECRET не найден в .env');

let creatorId;
let permissions;
let botRoleId;
let botHash;

if (BOT_PASSWORD) {
  // Боевой автономный режим (#473): берём права роли из БД и считаем отдельный argon2id-хэш ботов.
  const roleRow = psql(
    `SELECT id FROM roles WHERE code = '${BOT_ROLE.replace(/'/g, "''")}' LIMIT 1`,
  );
  if (!roleRow) throw new Error(`Роль ${BOT_ROLE} не найдена в БД`);
  botRoleId = roleRow;
  const permsRaw = psql(
    `SELECT permission FROM role_permissions WHERE role_id = '${botRoleId}'::uuid`,
  );
  permissions = permsRaw ? permsRaw.split(/\r?\n/).filter(Boolean) : [];
  creatorId = psql(`SELECT id FROM users WHERE status = 'active' ORDER BY created_at ASC LIMIT 1`);
  if (!creatorId) throw new Error('Не найден ни один активный пользователь для created_by');
  botHash = computeBotArgon2Hash(BOT_PASSWORD);
  console.log(
    `autonomous mode ok: creator=${creatorId.slice(0, 8)}… role=${BOT_ROLE} permissions=${permissions.length}`,
  );
} else {
  const login = await fetch(`${API}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }),
  });
  if (!login.ok) throw new Error(`admin login failed: ${login.status} ${await login.text()}`);
  const { accessToken } = await login.json();
  const adminPayload = JSON.parse(
    Buffer.from(accessToken.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString(
      'utf8',
    ),
  );
  creatorId = adminPayload.sub;
  permissions = adminPayload.permissions;
  botRoleId = psql(`SELECT id FROM roles WHERE code = 'admin' LIMIT 1`);
  console.log(`admin ok: sub=${creatorId.slice(0, 8)}… permissions=${permissions.length}`);
  botHash = execSync(`${PG} -tAc "SELECT password_hash FROM users WHERE id='${creatorId}'"`, {
    encoding: 'utf8',
  }).trim();
  if (!botHash.startsWith('$argon2')) throw new Error(`unexpected hash: ${botHash.slice(0, 20)}`);
}

// Реальные неконфиденциальные карточки задач (не из секретных проектов) и писем для чтения в k6 (#473).
const sampleTaskIds = psql(
  `SELECT id FROM tasks WHERE deleted_at IS NULL AND confidential = false AND (project_id IS NULL OR project_id IN (SELECT id FROM projects WHERE visibility = 'open')) ORDER BY created_at DESC LIMIT 10`,
)
  .split(/\r?\n/)
  .filter(Boolean);
const sampleLetterIds = psql(
  `SELECT id FROM letters WHERE deleted_at IS NULL AND confidential = false ORDER BY created_at DESC LIMIT 10`,
)
  .split(/\r?\n/)
  .filter(Boolean);

const bots = [];
const teams = Array.from({ length: TEAMS }, (_, j) => ({
  id: randomUUID(),
  title: `k6-team-${j}`,
}));
const common = { id: randomUUID(), title: 'k6-common' };

for (let i = 0; i < BOT_COUNT; i += 1) {
  const id = randomUUID();
  const email = `k6bot-${String(i).padStart(3, '0')}@load.nodus.by`;
  const team = teams[i % TEAMS];
  bots.push({
    id,
    email,
    token: signJwt(
      {
        sub: id,
        email,
        displayName: `Бот ${String(i).padStart(3, '0')}`,
        permissions,
        sid: randomUUID(),
      },
      env.JWT_SECRET,
    ),
    teamId: team.id,
    n: i,
  });
}

const q = (s) => `'${s.replace(/'/g, "''")}'`;
const perms =
  '{"changeInfo":"admin","addMembers":"member","removeMembers":"admin","post":"member","manageSettings":"owner"}';
const convRow = (c) =>
  `('${c.id}', 'group', ${q(c.title)}, ${q(perms)}::jsonb, '${creatorId}', now(), now())`;

let sql =
  '-- k6-мир нагрузки #117/#473 (генератор tools/bots.mjs); вычистка — run/cleanup.sql\nBEGIN;\n';
sql += `INSERT INTO users (id, email, password_hash, last_name, first_name, display_name, status, created_at, updated_at)\nVALUES\n`;
sql += bots
  .map(
    (b) =>
      `  ('${b.id}', ${q(b.email)}, ${q(botHash)}, 'Бот', 'k6-${b.n}', ${q(`Бот ${String(b.n).padStart(3, '0')}`)}, 'active', now(), now())`,
  )
  .join(',\n');
sql += ';\n';
if (botRoleId) {
  sql += `INSERT INTO user_roles (user_id, role_id)\nVALUES\n`;
  sql += bots.map((b) => `  ('${b.id}', '${botRoleId}')`).join(',\n');
  sql += ' ON CONFLICT DO NOTHING;\n';
}
sql += `INSERT INTO conversations (id, type, title, permissions, created_by, created_at, updated_at)\nVALUES\n`;
sql += [...teams, common].map(convRow).join(',\n');
sql += ';\n';
sql += `INSERT INTO conversation_members (conversation_id, user_id, role, updated_at)\nVALUES\n`;
sql += bots
  .flatMap((b) => [
    `('${b.teamId}', '${b.id}', 'member', now())`,
    `('${common.id}', '${b.id}', 'member', now())`,
  ])
  .join(',\n');
sql += ';\nCOMMIT;\n';

// Полная зачистка k6-мира (#473): включая search_chunks, search_documents, search_queries, events и аудит.
const cleanup = `-- Вычистка k6-мира (включая Поиск 2.0, события и сессии)
BEGIN;

CREATE TEMP TABLE _k6_users(id uuid);
INSERT INTO _k6_users SELECT id FROM users WHERE email LIKE '%@load.nodus.by';

CREATE TEMP TABLE _k6_convs(id uuid);
INSERT INTO _k6_convs SELECT id FROM conversations WHERE title LIKE 'k6-team-%' OR title = 'k6-common';

CREATE TEMP TABLE _k6_msgs(id uuid);
INSERT INTO _k6_msgs SELECT id FROM messages WHERE conversation_id IN (SELECT id FROM _k6_convs) OR author_id IN (SELECT id FROM _k6_users);

DELETE FROM search_chunks WHERE
  conversation_id IN (SELECT id FROM _k6_convs)
  OR (source_type = 'message' AND source_id IN (SELECT id FROM _k6_msgs))
  OR (source_type = 'employee' AND source_id IN (SELECT id FROM _k6_users));

DELETE FROM search_documents WHERE
  conversation_id IN (SELECT id FROM _k6_convs)
  OR author_id IN (SELECT id FROM _k6_users)
  OR (source_type = 'message' AND source_id IN (SELECT id FROM _k6_msgs))
  OR (source_type = 'employee' AND source_id IN (SELECT id FROM _k6_users));

DELETE FROM search_chat_backfill_state WHERE conversation_id IN (SELECT id FROM _k6_convs);
DELETE FROM search_queries WHERE actor_id IN (SELECT id FROM _k6_users);

DELETE FROM messages WHERE id IN (SELECT id FROM _k6_msgs);
DELETE FROM conversation_members WHERE conversation_id IN (SELECT id FROM _k6_convs) OR user_id IN (SELECT id FROM _k6_users);
DELETE FROM conversations WHERE id IN (SELECT id FROM _k6_convs);

CREATE TEMP TABLE _k6_events(id uuid);
INSERT INTO _k6_events SELECT id FROM events
  WHERE actor_id IN (SELECT id FROM _k6_users)
     OR aggregate_id IN (SELECT id FROM _k6_convs)
     OR aggregate_id IN (SELECT id FROM _k6_msgs);
DELETE FROM event_deliveries WHERE event_id IN (SELECT id FROM _k6_events);
DELETE FROM events WHERE id IN (SELECT id FROM _k6_events);

DELETE FROM audit_logs WHERE actor_id IN (SELECT id FROM _k6_users);
DELETE FROM notifications WHERE user_id IN (SELECT id FROM _k6_users);
DELETE FROM sessions WHERE user_id IN (SELECT id FROM _k6_users);
DELETE FROM user_tokens WHERE user_id IN (SELECT id FROM _k6_users);
DELETE FROM user_roles WHERE user_id IN (SELECT id FROM _k6_users);
DELETE FROM users WHERE id IN (SELECT id FROM _k6_users);

COMMIT;
`;

mkdirSync(new URL('../run/', import.meta.url), { recursive: true });
writeFileSync(new URL('../run/bots.sql', import.meta.url), sql);
writeFileSync(new URL('../run/cleanup.sql', import.meta.url), cleanup);
writeFileSync(
  new URL('../run/world.json', import.meta.url),
  JSON.stringify({
    adminId: creatorId,
    commonId: common.id,
    teams: teams.map((t) => t.id),
    sampleTaskIds,
    sampleLetterIds,
    bots,
  }),
);
console.log(
  `готово: ${bots.length} ботов, ${teams.length} команд + общий канал, tasks=${sampleTaskIds.length}, letters=${sampleLetterIds.length} → run/`,
);
