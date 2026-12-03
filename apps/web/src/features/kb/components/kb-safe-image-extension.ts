import Image from '@tiptap/extension-image';
import { mergeAttributes } from '@tiptap/react';
import { ui } from '@nodus/contracts';

/**
 * Безопасное расширение изображений Tiptap v3 для редактора БЗ (#1208, ADR-0059).
 *
 * Разрешает рендер `<img>` ИСКЛЮЧИТЕЛЬНО для подтверждённых подписанных URL вложений
 * текущей статьи (`isAllowedSrc`). Блокирует внешние `http(s)://`, protocol-relative `//`,
 * `data:` и чужие пути во всех точках входа: `parseMarkdown`, `parseHTML`, `setImage`,
 * `addInputRules` и `renderHTML` (defense-in-depth — ни одного сетевого запроса в браузере).
 */
export function createKbSafeImageExtension(isAllowedSrc: (src: string) => boolean) {
  return Image.extend({
    parseHTML() {
      return [
        {
          tag: 'img[src]',
          getAttrs: (element) => {
            if (typeof element === 'string') return false;
            const src = element.getAttribute('src') ?? '';
            return isAllowedSrc(src) ? null : false;
          },
        },
      ];
    },

    parseMarkdown(token, helpers) {
      const href = typeof token.href === 'string' ? token.href : '';
      if (!isAllowedSrc(href)) {
        // Не пропускаем внешний/неподтверждённый URL даже в атрибуты узла.
        return helpers.createNode('image', {
          src: null,
          alt: token.text ?? '',
          title: null,
        });
      }
      return helpers.createNode('image', {
        src: href,
        title: token.title ?? null,
        alt: token.text ?? '',
      });
    },

    renderHTML({ HTMLAttributes }) {
      const src = typeof HTMLAttributes.src === 'string' ? HTMLAttributes.src : '';
      if (!src || !isAllowedSrc(src)) {
        return [
          'span',
          {
            'data-kb-blocked-image': 'true',
            class:
              'inline-block rounded-md border border-border bg-muted/60 px-2 py-0.5 text-xs text-muted-foreground',
          },
          ui.kb.externalImageBlocked,
        ];
      }
      return ['img', mergeAttributes(this.options.HTMLAttributes, HTMLAttributes)];
    },

    renderMarkdown(node) {
      const src = typeof node.attrs?.src === 'string' ? node.attrs.src : '';
      if (!src) return '';
      const alt = typeof node.attrs?.alt === 'string' ? node.attrs.alt : '';
      const title = typeof node.attrs?.title === 'string' ? node.attrs.title : '';
      return title ? `![${alt}](${src} "${title}")` : `![${alt}](${src})`;
    },

    addCommands() {
      return {
        setImage:
          (options) =>
          ({ commands }) => {
            if (!options.src || !isAllowedSrc(options.src)) return false;
            return commands.insertContent({
              type: this.name,
              attrs: options,
            });
          },
      };
    },

    addInputRules() {
      // Отключаем ручной ввод `![alt](https://...)` — изображения добавляются только загрузкой в FILE_STORAGE.
      return [];
    },
  });
}
