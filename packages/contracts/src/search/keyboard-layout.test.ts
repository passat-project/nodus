import { describe, expect, it } from 'vitest';

import {
  filterWithLayoutFallback,
  flipKeyboardLayout,
  getLayoutFallbackQuery,
  matchesWithLayout,
  searchLayoutVariants,
} from './keyboard-layout.js';

describe('keyboard-layout (QWERTY ↔ ЙЦУКЕН)', () => {
  describe('flipKeyboardLayout', () => {
    it('переводит реальные кейсы из логов прода RU → EN', () => {
      expect(flipKeyboardLayout('тщв')).toBe('nod');
      expect(flipKeyboardLayout('фюзгя')).toBe('a.puz');
      expect(flipKeyboardLayout('згяшлщм')).toBe('puzikov');
      expect(flipKeyboardLayout('тщвгыюин')).toBe('nodus.by');
    });

    it('переводит EN → RU, включая буквенные клавиши пунктуации и регистр', () => {
      expect(flipKeyboardLayout('ghbdtn')).toBe('привет');
      expect(flipKeyboardLayout('Ghbdtn')).toBe('Привет');
      expect(flipKeyboardLayout('k.,jdm')).toBe('любовь');
      expect(flipKeyboardLayout('df;yj')).toBe('важно');
      expect(flipKeyboardLayout('[kt,')).toBe('хлеб');
      expect(flipKeyboardLayout('{kt,')).toBe('Хлеб');
      expect(flipKeyboardLayout('>hbq')).toBe('Юрий');
      expect(flipKeyboardLayout('<jhbc')).toBe('Борис');
      expect(flipKeyboardLayout(':tyz')).toBe('Женя');
      expect(flipKeyboardLayout('`krf')).toBe('ёлка');
      expect(flipKeyboardLayout('~krf')).toBe('Ёлка');
      expect(flipKeyboardLayout('c]tvrf')).toBe('съемка');
      expect(flipKeyboardLayout("'rcgthnbpf")).toBe('экспертиза');
      expect(flipKeyboardLayout('"rcgthnbpf')).toBe('Экспертиза');
      expect(flipKeyboardLayout('D[-2026')).toBe('Вх-2026');
      expect(flipKeyboardLayout('GG-123')).toBe('ПП-123');
    });

    it('корректно обрабатывает Caps Lock в RU → EN для букв-пунктуаторов', () => {
      expect(flipKeyboardLayout('ФЮЗГЯ')).toBe('A.PUZ');
      expect(flipKeyboardLayout('ТЩВ')).toBe('NOD');
    });

    it('сохраняет парные кавычки точной фразы и десятичные/датовые разделители', () => {
      expect(flipKeyboardLayout('"ghbdtn vbh"')).toBe('"привет мир"');
      expect(flipKeyboardLayout('gg 1.2')).toBe('пп 1.2');
      expect(flipKeyboardLayout('gg 1,5')).toBe('пп 1,5');
    });

    it('не изменяет пустые строки, цифры и даты без букв', () => {
      expect(flipKeyboardLayout('')).toBe('');
      expect(flipKeyboardLayout('12345')).toBe('12345');
      expect(flipKeyboardLayout('12.05.2026')).toBe('12.05.2026');
      expect(flipKeyboardLayout('...')).toBe('...');
    });

    it('поддерживает смешанные строки и явное направление', () => {
      expect(flipKeyboardLayout('aб')).toBe('ф,');
      expect(flipKeyboardLayout('1.2', 'en-to-ru')).toBe('1.2');
      expect(flipKeyboardLayout('фюзгя', 'ru-to-en')).toBe('a.puz');
      expect(flipKeyboardLayout('k.,jdm', 'en-to-ru')).toBe('любовь');
    });
  });

  describe('getLayoutFallbackQuery', () => {
    it('возвращает null для пустых строк, цифр и дат', () => {
      expect(getLayoutFallbackQuery('')).toBeNull();
      expect(getLayoutFallbackQuery('   ')).toBeNull();
      expect(getLayoutFallbackQuery('12345')).toBeNull();
      expect(getLayoutFallbackQuery('2026-12-23')).toBeNull();
      expect(getLayoutFallbackQuery('12.05.2026')).toBeNull();
      expect(getLayoutFallbackQuery('№ 42')).toBeNull();
    });

    it('возвращает перевёрнутый запрос с обрезкой пробелов', () => {
      expect(getLayoutFallbackQuery('  фюзгя  ')).toBe('a.puz');
      expect(getLayoutFallbackQuery('  тщв ')).toBe('nod');
      expect(getLayoutFallbackQuery('ghbdtn')).toBe('привет');
    });
  });

  describe('searchLayoutVariants', () => {
    it('возвращает 0, 1 или 2 варианта в зависимости от входа', () => {
      expect(searchLayoutVariants('   ')).toEqual([]);
      expect(searchLayoutVariants('12345')).toEqual(['12345']);
      expect(searchLayoutVariants('тщв')).toEqual(['тщв', 'nod']);
      expect(searchLayoutVariants('фюзгя')).toEqual(['фюзгя', 'a.puz']);
    });
  });

  describe('matchesWithLayout', () => {
    it('совпадает по исходной и по переключённой раскладке без учёта регистра', () => {
      expect(matchesWithLayout('a.puzikov@passatproekt.by', 'фюзгя')).toBe(true);
      expect(matchesWithLayout('Nodus Portal', 'тщв')).toBe(true);
      expect(matchesWithLayout('Любовь Ивановна', 'k.,jdm')).toBe(true);
      expect(matchesWithLayout('Вх-2026/431', 'd[-2026')).toBe(true);
      expect(matchesWithLayout('Проект', '')).toBe(true);
      expect(matchesWithLayout('Проект', 'задача')).toBe(false);
    });
  });

  describe('filterWithLayoutFallback', () => {
    const items = [
      { id: '1', name: 'Настройка прав' },
      { id: '2', name: 'a.puzikov' },
      { id: '3', name: 'Nodus API' },
      { id: '4', name: 'yf-шифр' },
    ];

    it('не запускает fallback, если исходный запрос уже нашёл совпадения', () => {
      const result = filterWithLayoutFallback(items, 'на', (item, q) =>
        item.name.toLowerCase().includes(q),
      );
      expect(result.map((x) => x.id)).toEqual(['1']);
    });

    it('выполняет fallback по раскладке, когда исходный запрос дал 0 совпадений', () => {
      const byLogin = filterWithLayoutFallback(items, 'фюзгя', (item, q) =>
        item.name.toLowerCase().includes(q),
      );
      expect(byLogin.map((x) => x.id)).toEqual(['2']);

      const byNod = filterWithLayoutFallback(items, 'тщв', (item, q) =>
        item.name.toLowerCase().includes(q),
      );
      expect(byNod.map((x) => x.id)).toEqual(['3']);
    });

    it('возвращает копию всех элементов при пустом запросе и пустой массив при промахе обеих раскладок', () => {
      expect(filterWithLayoutFallback(items, '   ', () => false)).toHaveLength(4);
      expect(
        filterWithLayoutFallback(items, 'несуществующее', (item, q) =>
          item.name.toLowerCase().includes(q),
        ),
      ).toEqual([]);
    });
  });
});
