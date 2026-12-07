import type { KeyboardEvent } from 'react';

export function handleSearchInputKey(
  event: KeyboardEvent<HTMLInputElement>,
  actions: {
    smart: () => void;
    move: (step: number) => void;
    pick: () => void;
    hasHits: boolean;
  },
) {
  if (event.nativeEvent.isComposing) return;
  if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
    event.preventDefault();
    actions.smart();
  } else if (actions.hasHits && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
    event.preventDefault();
    actions.move(event.key === 'ArrowDown' ? 1 : -1);
  } else if (actions.hasHits && event.key === 'Enter') {
    event.preventDefault();
    actions.pick();
  }
}
