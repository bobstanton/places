export function watchParameterLayout(slot: HTMLElement): () => void {
  const observer = new MutationObserver(sync);

  function sync(): void {
    observer.disconnect();
    observer.observe(slot, { childList: true });
    const controls = slot.querySelector(':scope > .vaultquery-params');

    if (controls) observer.observe(controls, { childList: true, attributes: true, attributeFilter: ['class'] });
    const collapsed = controls?.classList.contains('is-collapsed') === true;

    slot.classList.toggle('places-params-collapsed', collapsed);
    slot.classList.toggle('places-params-expanded', !!controls && !collapsed);
    slot.classList.toggle('places-params-with-fields', !!controls?.querySelector(':scope > .vaultquery-param'));
  }

  sync();

  return () => observer.disconnect();
}

export function bindMapInteractions(mapContainer: HTMLElement): void {
  mapContainer.dataset.ignoreSwipe = 'true';
  if (mapContainer.dataset.placesSurfaceInteractions) return;
  mapContainer.dataset.placesSurfaceInteractions = '1';

  const focusMap = () => mapContainer.focus({ preventScroll: true });

  mapContainer.addEventListener('mousedown', event => {
    event.stopPropagation();
    focusMap();
  });
  mapContainer.addEventListener('touchstart', focusMap, { passive: true });

  if (mapContainer.ownerDocument.defaultView?.matchMedia?.('(hover: none), (pointer: coarse)').matches) {
    const block = mapContainer.closest('[class*="block-language-"]');
    const setHidden = (hidden: boolean) => {
      mapContainer.classList.toggle('places-map-controls-hidden', hidden);
      block?.classList.toggle('places-embed-controls-hidden', hidden);
    };

    setHidden(true);
    mapContainer.addEventListener('click', event => {
      const view = mapContainer.ownerDocument.defaultView;

      if (view && event.target instanceof view.Element && event.target.closest('button, a, input, select, textarea, .places-popup, .places-popup-content')) return;
      setHidden(!mapContainer.classList.contains('places-map-controls-hidden'));
    }, { capture: true });
  }
}
