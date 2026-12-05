import sharp from 'sharp';
import { describe, expect, it } from 'vitest';

import {
  applyChatImageQualityGate,
  evaluateChatImageQuality,
  prefilterChatImage,
} from './file-ocr-chat-filter.js';

/** Создаёт валидный PNG-буфер заданного разрешения для тестирования Ступени 1. */
async function makePng(width: number, height: number, padBytes = 0): Promise<Buffer> {
  const raw = await sharp({
    create: { width, height, channels: 3, background: { r: 245, g: 245, b: 245 } },
  })
    .png({ compressionLevel: 0 })
    .toBuffer();
  return padBytes > raw.length ? Buffer.concat([raw, Buffer.alloc(padBytes - raw.length)]) : raw;
}

describe('file-ocr-chat-filter (#1250): двухступенчатый фильтр картинок чата', () => {
  describe('Ступень 1 — prefilterChatImage', () => {
    it('отсекает GIF/анимации, мелкие файлы < 15 КБ, мелкие размеры < 320px и полоски > 8:1', async () => {
      const normalPng = await makePng(800, 600, 20_000);
      expect((await prefilterChatImage(normalPng, 'meme.gif', 'image/gif', 25_000)).pass).toBe(
        false,
      );
      expect((await prefilterChatImage(normalPng, 'small.png', 'image/png', 10_000)).reason).toBe(
        'too_small_bytes',
      );

      const tinyDims = await makePng(200, 400, 20_000);
      expect((await prefilterChatImage(tinyDims, 'avatar.png', 'image/png')).reason).toBe(
        'too_small_dimensions',
      );

      const strip = await makePng(3000, 350, 20_000);
      expect((await prefilterChatImage(strip, 'banner.png', 'image/png')).reason).toBe(
        'extreme_aspect',
      );

      expect(
        (await prefilterChatImage(Buffer.from('not-an-image'), 'x.png', 'image/png', 20_000))
          .reason,
      ).toBe('invalid_image');
    });

    it('пропускает нормальный скриншот документа (800×600, ≥ 15 КБ)', async () => {
      const screenshot = await makePng(800, 600, 25_000);
      expect(await prefilterChatImage(screenshot, 'screenshot.png', 'image/png')).toEqual({
        pass: true,
        reason: 'ok',
      });
    });
  });

  describe('Ступень 2 — evaluateChatImageQuality и applyChatImageQualityGate', () => {
    it('пропускает скриншот договора/документа с хорошей уверенностью', () => {
      const res = evaluateChatImageQuality(
        'Договор строительного подряда на выполнение проектных работ по объекту',
        0.91,
      );
      expect(res.pass).toBe(true);
      expect(res.reason).toBe('ok');
    });

    it('отсекает мемы, короткие подписи, шум на текстурах и низкую уверенность', () => {
      // Короткий мем (< 25 символов)
      expect(evaluateChatImageQuality('Привет коллеги!', 0.92).pass).toBe(false);
      // Низкая уверенность (< 0.68)
      expect(
        evaluateChatImageQuality('Договор строительного подряда на проектирование объекта', 0.55)
          .reason,
      ).toBe('low_confidence');
      // Мусорные текстуры (доля alnum < 55%)
      expect(
        evaluateChatImageQuality('### ||| --- ::: ,,, ... %%% ^^^ &&& тест слова дом', 0.85).reason,
      ).toBe('low_alnum_ratio');
      // Слишком мало слов длиной ≥ 3 букв
      expect(evaluateChatImageQuality('1234567890123456789012345 ок да', 0.9).reason).toBe(
        'too_few_words',
      );
    });

    it('применяет сниженный порог для строительных штампов, ГОСТов, шифров и номеров', () => {
      const gost = evaluateChatImageQuality('ГОСТ 21.1101-2013', 0.88);
      expect(gost.pass).toBe(true);
      expect(gost.isEngineeringStamp).toBe(true);
      expect(gost.reason).toBe('ok_engineering_stamp');

      const stamp = evaluateChatImageQuality('Шифр 72-18П-ПТ-2026', 0.84);
      expect(stamp.pass).toBe(true);
      expect(stamp.reason).toBe('ok_engineering_stamp');

      // Слишком короткий текст (< 12 alnum) даже со словом «Шифр» отсекается.
      expect(evaluateChatImageQuality('Шифр 72-18', 0.84).reason).toBe('too_short');

      const sn = evaluateChatImageQuality('СН 2.02.05-2020 Пожарная', 0.8);
      expect(sn.pass).toBe(true);
    });

    it('не подвержен ReDoS на длинной цифровой строке без разделителей (#1250)', () => {
      const started = performance.now();
      const res = evaluateChatImageQuality('1'.repeat(50_000), 0.9);
      const elapsedMs = performance.now() - started;
      expect(res.isEngineeringStamp).toBe(false);
      expect(res.reason).toBe('too_few_words');
      expect(elapsedMs).toBeLessThan(200);
    });

    it('applyChatImageQualityGate переводит бракованные страницы в skipped с пустым текстом', () => {
      const gated = applyChatImageQualityGate([
        { page: 1, text: 'Мем', source: 'ocr', confidence: 0.9, ocrStatus: 'ready' },
        {
          page: 2,
          text: 'Акт выполненных работ по фундаменту корпуса №2 утвержден',
          source: 'ocr',
          confidence: 0.93,
          ocrStatus: 'ready',
        },
      ]);
      expect(gated[0]).toEqual({
        page: 1,
        text: '',
        source: 'ocr',
        confidence: null,
        ocrStatus: 'skipped',
      });
      expect(gated[1]?.ocrStatus).toBe('ready');
    });
  });
});
