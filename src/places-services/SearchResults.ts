import type { Place } from 'places-shared/place';

export function distinctSearchResults(display: (places: Place[]) => void): (places: Place[]) => void {
  let previous: Place[] | undefined;

  return (places: Place[]) => {
    if (previous && previous.length === places.length && places.every((place, index) => previous?.[index] === place)) return;
    previous = places;
    display(places);
  };
}
