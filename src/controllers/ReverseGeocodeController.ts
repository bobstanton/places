import type { App } from "obsidian";
import type { PlaceNoteHost } from "places-shared/map";
import type { Coordinate } from "places-shared/geo";
import { IPlacesPluginSettings } from "places-shared/settings";
import { ReverseGeocodeModal } from "../modals/ReverseGeocodeModal";
import { AggregatorApiService } from "../places-services/AggregatorApiService";
import { searchResultNoteRequest } from "../services/MapSurfaceChrome";

export class ReverseGeocodeController {
  constructor(
    private readonly app: App,
    private readonly placesFor: (sourcePath?: string) => AggregatorApiService,
    private readonly getSettings: () => IPlacesPluginSettings,
    private readonly placeNoteHost: PlaceNoteHost,
  ) {}

  openReverseGeocode(coordinate: Coordinate, sourcePath?: string): void {
    new ReverseGeocodeModal(this.app, this.placesFor(sourcePath), this.getSettings().units, (place) => {
      void this.placeNoteHost.createNote(searchResultNoteRequest(place, sourcePath));
    }, coordinate).open();
  }
}
