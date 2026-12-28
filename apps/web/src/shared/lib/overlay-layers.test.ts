// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';

import { hasOpenPopperLayer, isInHiddenTab, queryVisibleDialogs } from './overlay-layers.js';

afterEach(() => {
  document.body.innerHTML = '';
});

describe('overlay-layers под скрытыми вкладками (#1992)', () => {
  it('игнорирует открытый диалог и поповер внутри [data-tab-hidden="true"] и [inert]', () => {
    const hiddenViewerSlot = document.createElement('div');
    hiddenViewerSlot.setAttribute('data-tab-viewer-slot', 't1');
    hiddenViewerSlot.setAttribute('data-tab-hidden', 'true');
    hiddenViewerSlot.setAttribute('inert', '');

    const viewerDialog = document.createElement('div');
    viewerDialog.setAttribute('role', 'dialog');
    viewerDialog.setAttribute('aria-modal', 'true');
    hiddenViewerSlot.append(viewerDialog);

    const hiddenPortal = document.createElement('div');
    hiddenPortal.setAttribute('data-tab-portal', 't1');
    hiddenPortal.setAttribute('data-tab-hidden', 'true');
    const popperWrap = document.createElement('div');
    popperWrap.setAttribute('data-radix-popper-content-wrapper', '');
    const popperContent = document.createElement('div');
    popperContent.setAttribute('data-state', 'open');
    popperWrap.append(popperContent);
    hiddenPortal.append(popperWrap);

    document.body.append(hiddenViewerSlot, hiddenPortal);

    expect(isInHiddenTab(viewerDialog)).toBe(true);
    expect(queryVisibleDialogs()).toEqual([]);
    expect(hasOpenPopperLayer()).toBe(false);

    hiddenViewerSlot.removeAttribute('data-tab-hidden');
    hiddenViewerSlot.removeAttribute('inert');
    expect(isInHiddenTab(viewerDialog)).toBe(false);
    expect(queryVisibleDialogs()).toEqual([viewerDialog]);
  });
});
