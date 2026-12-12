import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { conversationGalleryPageSchema } from '@nodus/contracts';

import { setupChatFixture, type ChatTestFixture, type ChatUser } from './chat-fixtures.js';

/**
 * Сквозная медиа-галерея чата #1465 (integration): двунаправленное окно around,
 * keyset-догрузка older/newer, фильтрация по областям all/root/thread и 404 нечлену.
 */

const IMAGE_BYTES = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const VIDEO_BYTES = Uint8Array.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 1, 2, 3]);

describe.skipIf(!process.env.DATABASE_URL || !process.env.STORAGE_ACCESS_KEY)(
  'chat: сквозная медиа-галерея (#1465, integration)',
  () => {
    let fx: ChatTestFixture<'alice' | 'bob' | 'carol'>;
    let alice: ChatUser;
    let bob: ChatUser;
    let carol: ChatUser;

    beforeAll(async () => {
      fx = await setupChatFixture(['alice', 'bob', 'carol']);
      ({ alice, bob, carol } = fx.users);
    }, 120_000);

    afterAll(async () => {
      if (!fx) return;
      try {
        await fx.prisma.messageAttachment.deleteMany({
          where: { ownerId: { in: [alice.id, bob.id] } },
        });
        await fx.prisma.fileObject.deleteMany({
          where: { ownerId: { in: [alice.id, bob.id] } },
        });
      } finally {
        await fx.cleanup();
      }
    });

    async function uploadOne(name: string, mime: string, bytes: Uint8Array): Promise<string> {
      const form = new FormData();
      form.append('size', String(bytes.length));
      form.append('file', new Blob([bytes], { type: mime }), name);
      const res = await fetch(`${fx.baseUrl}/chat/attachments`, {
        method: 'POST',
        headers: { authorization: `Bearer ${alice.token}` },
        body: form,
      });
      expect(res.status).toBe(201);
      return ((await res.json()) as { id: string }).id;
    }

    async function send(
      conv: string,
      body: { text?: string; attachmentIds?: string[]; threadRootId?: string },
    ): Promise<string> {
      const res = await fx.api(alice, 'POST', `/chat/conversations/${conv}/messages`, {
        body: { text: body.text ?? '', ...body },
        key: `gallery-${fx.runId}-${Math.random().toString(36).slice(2)}`,
      });
      expect(res.status).toBe(201);
      return ((await res.json()) as { id: string }).id;
    }

    it('around + older/newer + scope root/thread + 404 нечлену', async () => {
      const convRes = await fx.api(alice, 'POST', '/chat/conversations', {
        body: { type: 'group', title: `Галерея ${fx.runId}`, memberIds: [bob.id] },
      });
      expect(convRes.status).toBe(201);
      const conv = ((await convRes.json()) as { id: string }).id;

      const p1 = await uploadOne('step1.png', 'image/png', IMAGE_BYTES);
      const v1 = await uploadOne('step2.mp4', 'video/mp4', VIDEO_BYTES);
      const pThread = await uploadOne('thread.png', 'image/png', IMAGE_BYTES);
      const p3 = await uploadOne('step3.png', 'image/png', IMAGE_BYTES);

      const rootMsgId = await send(conv, { text: 'Кадр 1', attachmentIds: [p1] });
      await send(conv, { text: 'Видео 2', attachmentIds: [v1] });
      await send(conv, {
        text: 'Ответ в треде',
        attachmentIds: [pThread],
        threadRootId: rootMsgId,
      });
      await send(conv, { text: 'Кадр 3', attachmentIds: [p3] });

      // Двунаправленное окно around видео с limit=1: [p1, v1, pThread], hasNewer=true.
      const aroundRes = await fx.api(
        alice,
        'GET',
        `/chat/conversations/${conv}/attachments/gallery?kind=media&scope=all&aroundAttachmentId=${v1}&limit=1`,
      );
      expect(aroundRes.status).toBe(200);
      const around = conversationGalleryPageSchema.parse(await aroundRes.json());
      expect(around.canForward).toBe(true);
      expect(around.items.map((item) => [item.id, item.mediaKind, item.caption])).toEqual([
        [p1, 'image', 'Кадр 1'],
        [v1, 'video', 'Видео 2'],
        [pThread, 'image', 'Ответ в треде'],
      ]);
      expect(around.hasOlder).toBe(false);
      expect(around.hasNewer).toBe(true);
      expect(around.newerCursor).toBeTruthy();

      // Догрузка newer по курсору → добирает p3.
      const newerRes = await fx.api(
        alice,
        'GET',
        `/chat/conversations/${conv}/attachments/gallery?kind=media&scope=all&cursor=${encodeURIComponent(around.newerCursor!)}&direction=newer&limit=5`,
      );
      expect(newerRes.status).toBe(200);
      const newer = conversationGalleryPageSchema.parse(await newerRes.json());
      expect(newer.items.map((item) => item.id)).toEqual([p3]);
      expect(newer.hasNewer).toBe(false);

      // Скоуп root: только корневые посты, без ответа треда.
      const rootRes = await fx.api(
        alice,
        'GET',
        `/chat/conversations/${conv}/attachments/gallery?kind=media&scope=root&limit=10`,
      );
      expect(rootRes.status).toBe(200);
      const rootPage = conversationGalleryPageSchema.parse(await rootRes.json());
      expect(rootPage.items.map((item) => item.id)).toEqual([p1, v1, p3]);

      // Скоуп thread: корень поста + ответы треда.
      const threadRes = await fx.api(
        alice,
        'GET',
        `/chat/conversations/${conv}/attachments/gallery?kind=media&scope=thread&threadRootId=${rootMsgId}&limit=10`,
      );
      expect(threadRes.status).toBe(200);
      const threadPage = conversationGalleryPageSchema.parse(await threadRes.json());
      expect(threadPage.items.map((item) => item.id)).toEqual([p1, pThread]);

      // Редактирование сообщения с добавлением нового фото: syncMessageAttachments
      // обязан заполнить conversation_id/message_seq, чтобы кадр появился в галерее.
      const pEdited = await uploadOne('edited.png', 'image/png', IMAGE_BYTES);
      const editRes = await fx.api(
        alice,
        'PATCH',
        `/chat/conversations/${conv}/messages/${rootMsgId}`,
        {
          body: { text: 'Кадр 1 (обновлён)', attachmentIds: [p1, pEdited] },
        },
      );
      expect(editRes.status).toBe(200);

      const editedGalleryRes = await fx.api(
        alice,
        'GET',
        `/chat/conversations/${conv}/attachments/gallery?kind=media&scope=root&aroundAttachmentId=${pEdited}&limit=10`,
      );
      expect(editedGalleryRes.status).toBe(200);
      const editedPage = conversationGalleryPageSchema.parse(await editedGalleryRes.json());
      expect(editedPage.items.map((item) => item.id)).toEqual([p1, pEdited, v1, p3]);

      // Посторонний получает 404 без оракула.
      const denied = await fx.api(
        carol,
        'GET',
        `/chat/conversations/${conv}/attachments/gallery?kind=media&scope=all`,
      );
      expect(denied.status).toBe(404);
    });
  },
);
