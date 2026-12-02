import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { SignedUrlService } from '../../src/core/crypto/signed-url.service.js';
import { setupChatFixture, type ChatTestFixture, type ChatUser } from './chat-fixtures.js';

/**
 * Подпись флага office (#1007): флаг нормализации входит в ресурс подписи.
 * Обычная ссылка с добавленным `office=1` — 401 (подпись другого ресурса),
 * ссылка, выданная с флагом, отдаёт текст UTF-8+BOM. Живой HTTP + MinIO/SILO.
 */

const TEXT = 'Смета: 100\nПозиция: 2\n';
const TEXT_BYTES = Buffer.from(TEXT, 'utf-8');

describe.skipIf(
  !process.env.DATABASE_URL || !process.env.STORAGE_ACCESS_KEY || !process.env.STORAGE_URL_SECRET,
)('files: office=1 входит в подпись ссылки (integration, #1007)', () => {
  let fx: ChatTestFixture<'alice'>;
  let alice: ChatUser;
  let origin = '';
  let fileId = '';
  let plainUrl = '';
  let attachmentId = '';

  beforeAll(async () => {
    fx = await setupChatFixture(['alice']);
    alice = fx.users.alice;
    origin = fx.baseUrl.replace(/\/api\/v1$/, '');

    const form = new FormData();
    form.append('size', String(TEXT_BYTES.length));
    form.append('file', new Blob([TEXT_BYTES], { type: 'text/plain' }), 'smeta.txt');
    const uploaded = await fetch(`${fx.baseUrl}/chat/attachments`, {
      method: 'POST',
      headers: { authorization: `Bearer ${alice.token}` },
      body: form,
    });
    expect(uploaded.status).toBe(201);
    const attachment = (await uploaded.json()) as {
      id: string;
      fileId: string;
      url: string;
    };
    attachmentId = attachment.id;
    fileId = attachment.fileId;
    plainUrl = attachment.url;
  }, 120_000);

  afterAll(async () => {
    if (!fx) return;
    try {
      await fetch(`${fx.baseUrl}/chat/attachments/${attachmentId}`, {
        method: 'DELETE',
        headers: { authorization: `Bearer ${alice.token}` },
      }).catch(() => undefined);
    } finally {
      await fx.cleanup();
    }
  });

  it('обычная ссылка отдаёт исходные байты без BOM', async () => {
    const res = await fetch(`${origin}${plainUrl}`);
    expect(res.status).toBe(200);
    expect(Buffer.from(await res.arrayBuffer())).toEqual(TEXT_BYTES);
  });

  it('добавленный к обычной ссылке office=1 — 401 (флаг не подписан)', async () => {
    const res = await fetch(`${origin}${plainUrl}&office=1`);
    expect(res.status).toBe(401);
  });

  it('подписанный office=1 — 200, UTF-8+BOM и text/plain', async () => {
    const officeUrl = new SignedUrlService().fileContentUrl(fileId, { office: true });
    const res = await fetch(`${origin}${officeUrl}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    const body = Buffer.from(await res.arrayBuffer());
    expect(body.subarray(0, 3)).toEqual(Buffer.from([0xef, 0xbb, 0xbf]));
    expect(body.subarray(3).toString('utf-8')).toBe(TEXT);
  });
});
