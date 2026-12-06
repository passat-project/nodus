import { defaultTreeAdapter } from 'parse5';
import type { DefaultTreeAdapterMap, DefaultTreeAdapterTypes, Token, TreeAdapter } from 'parse5';

/** Лимиты построения AST `parse5` во время разбора HTML (защита от O(K×M) AFE-бомб до материализации). */
export interface ParseAstLimits {
  maxNodes: number;
  maxBytes: number;
  onExceed: (message: string) => never;
}

/** Оценивает вклад списка атрибутов элемента в размер сериализованного HTML. */
export function estimateAttrsBytes(attrs: readonly Token.Attribute[]): number {
  let bytes = 0;
  for (const attr of attrs) {
    bytes += attr.name.length + attr.value.length + 4;
  }
  return bytes;
}

/**
 * Создаёт ограниченный `TreeAdapter` поверх `defaultTreeAdapter` (#1264):
 * инкрементирует счётчики узлов и оценённых байт прямо в ходе `parse5.parse()`,
 * мгновенно прерывая HTML5 Active Formatting Elements cloning бомбы (Noah's Ark с разными
 * атрибутами) ещё до возврата из `parse()` и без выделения гигабайтов в куче V8.
 */
export function createBoundedTreeAdapter(
  limits: ParseAstLimits,
): TreeAdapter<DefaultTreeAdapterMap> {
  let nodes = 0;
  let bytes = 0;

  const charge = (deltaNodes: number, deltaBytes: number): void => {
    nodes += deltaNodes;
    bytes += deltaBytes;
    if (nodes > limits.maxNodes) {
      limits.onExceed(`HTML письма превысил допустимое число узлов AST (${limits.maxNodes})`);
    }
    if (bytes > limits.maxBytes) {
      limits.onExceed(`HTML письма превысил допустимый объём AST (${limits.maxBytes} байт)`);
    }
  };

  return {
    ...defaultTreeAdapter,
    createDocumentFragment() {
      charge(1, 0);
      return defaultTreeAdapter.createDocumentFragment();
    },
    createElement(tagName, namespaceURI, attrs) {
      charge(1, tagName.length * 2 + 5 + estimateAttrsBytes(attrs));
      return defaultTreeAdapter.createElement(tagName, namespaceURI, attrs);
    },
    createCommentNode(data) {
      charge(1, data.length + 7);
      return defaultTreeAdapter.createCommentNode(data);
    },
    createTextNode(value) {
      charge(1, value.length);
      return defaultTreeAdapter.createTextNode(value);
    },
    insertText(parentNode: DefaultTreeAdapterTypes.ParentNode, text: string) {
      const prev = parentNode.childNodes[parentNode.childNodes.length - 1];
      const createsNode = !(prev && defaultTreeAdapter.isTextNode(prev));
      charge(createsNode ? 1 : 0, text.length);
      defaultTreeAdapter.insertText(parentNode, text);
    },
    insertTextBefore(
      parentNode: DefaultTreeAdapterTypes.ParentNode,
      text: string,
      referenceNode: DefaultTreeAdapterTypes.ChildNode,
    ) {
      // O(1) tail fast-path (как в штатном `defaultTreeAdapter`), чтобы HTML5 foster-parenting
      // перед `<table>` в конце `childNodes` не деградировал в O(N×M) event-loop DoS (#1264).
      const { childNodes } = parentNode;
      const idx =
        childNodes[childNodes.length - 1] === referenceNode
          ? childNodes.length - 1
          : childNodes.lastIndexOf(referenceNode);
      const prev = idx > 0 ? childNodes[idx - 1] : undefined;
      const createsNode = !(prev && defaultTreeAdapter.isTextNode(prev));
      charge(createsNode ? 1 : 0, text.length);
      defaultTreeAdapter.insertTextBefore(parentNode, text, referenceNode);
    },
    adoptAttributes(recipient, attrs) {
      if (attrs.length > 0 && attrs !== recipient.attrs) {
        charge(0, estimateAttrsBytes(attrs));
      }
      defaultTreeAdapter.adoptAttributes(recipient, attrs);
    },
  };
}
