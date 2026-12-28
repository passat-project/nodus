// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';

import { hasOpenModalOverlay } from './slider-panel-focus.js';

afterEach(() => {
  document.body.innerHTML = '';
});

describe('slider-panel-focus: hasOpenModalOverlay под скрытыми вкладками (#1992)', () => {
  it('игнорирует открытый AttachmentViewer/Dialog в скрытом data-tab-viewer-slot и реагирует на активный', () => {
    const hiddenSlot = document.createElement('div');
    hiddenSlot.setAttribute('data-tab-viewer-slot', 't1');
    hiddenSlot.setAttribute('data-tab-hidden', 'true');
    hiddenSlot.setAttribute('inert', '');

    const viewerDialog = document.createElement('div');
    viewerDialog.setAttribute('role', 'dialog');
    viewerDialog.setAttribute('aria-modal', 'true');
    viewerDialog.setAttribute('data-slot', 'dialog-content');
    hiddenSlot.append(viewerDialog);
    document.body.append(hiddenSlot);

    expect(hasOpenModalOverlay()).toBe(false);

    hiddenSlot.removeAttribute('data-tab-hidden');
    hiddenSlot.removeAttribute('inert');
    expect(hasOpenModalOverlay()).toBe(true);
  });
});
