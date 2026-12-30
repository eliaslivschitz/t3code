/** How far a bar covers the top of a scroller. The scroller says so with its `scroll-padding-top`. */
export function scrollTopInset(scroller: Element | null | undefined): number {
  const view = scroller?.ownerDocument.defaultView;
  if (!scroller || !view) return 0;
  return Number.parseFloat(view.getComputedStyle(scroller).scrollPaddingTop) || 0;
}
