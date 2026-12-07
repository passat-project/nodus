/** Активная вкладка — в видимой части своей полосы; прокручивается только полоса. */
export function revealTab(tab: Element | null | undefined) {
  const strip = tab?.closest<HTMLElement>('[role=tablist]');
  if (!(tab instanceof HTMLElement) || !strip) return;
  const left = tab.offsetLeft - (strip.clientWidth - tab.offsetWidth) / 2;
  strip.scrollTo?.({ left: Math.max(0, left), behavior: 'smooth' });
}
