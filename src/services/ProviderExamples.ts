import type { ProviderCapability } from "places-shared/services";

const KEYLESS_PROVIDERS: Readonly<Record<ProviderCapability, readonly string[]>> = {
  map: ["openfreemap", "leaflet"],
  route: ["valhalla"],
  snap: ["valhalla"],
  elevation: ["valhalla"],
  trackMatch: ["valhalla"],
  terrain: [],
};

export function exampleProvider(capability: ProviderCapability, installed: readonly string[]): string | undefined {
  return installed[0] ?? KEYLESS_PROVIDERS[capability][0];
}
