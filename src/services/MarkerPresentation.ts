import type { App } from 'obsidian';
import type { MapPlace } from 'places-shared/overlay';
import type { MapBlockSettings } from 'places-shared/settings';
import { createPerformanceMonitor, logger, type PerformanceMonitor } from 'places-shared/utils';
import { applyIconImages } from './IconImageService';
import { applyIconRotation } from './IconRotationService';
import { getLabelTemplateService, type PlaceLabelOutcome } from './LabelTemplateService';
import type { PlaceLabelCaches } from './LabelResultCache';

type Presentation = Partial<Pick<MapBlockSettings, 'labelTemplate' | 'iconRotation' | 'iconImage'>>;
const unmeasured = createPerformanceMonitor('marker-presentation', {}, { enabled: false });

export async function applyMarkerPresentation(places: MapPlace[], settings: Presentation, caches?: PlaceLabelCaches, app?: App | null,
  batch?: { perf: PerformanceMonitor; labelOutcomes: WeakMap<MapPlace, PlaceLabelOutcome> }): Promise<void> {
  const perf = batch?.perf ?? unmeasured;

  if (settings.labelTemplate || batch) {
    await perf.measureAsync('process-labels', () => processLabels(places, settings, caches, batch?.labelOutcomes));
  }
  if (settings.iconRotation || batch) {
    await perf.measureAsync('resolve-icon-rotation', () => applyIconRotation(places, settings.iconRotation));
  }
  if (app) await perf.measureAsync('resolve-icon-images', () => applyIconImages(app, places, settings.iconImage));
}

async function processLabels(places: MapPlace[], blockSettings: Presentation, caches: PlaceLabelCaches | undefined, outcomes?: WeakMap<MapPlace, PlaceLabelOutcome>): Promise<void> {
  const report = outcomes ? (place: MapPlace, outcome: PlaceLabelOutcome) => { outcomes.set(place, outcome); } : undefined;

  const processGroup = (group: MapPlace[], template: string) =>
    getLabelTemplateService().processPlaces(group, template, caches?.markers, report);
  let errors = 0;

  if (outcomes && places.some(place => place.settings?.labelTemplate !== undefined)) {
    const groups = new Map<string, MapPlace[]>();

    for (const place of places) {
      const template = place.settings?.labelTemplate ?? blockSettings.labelTemplate ?? '';
      const group = groups.get(template);

      if (group) group.push(place);
      else groups.set(template, [place]);
    }

    const results = await Promise.all(Array.from(groups, ([template, group]) => processGroup(group, template)));

    for (const result of results) errors += result.errors.length;
  } else if (blockSettings.labelTemplate) {
    errors = (await processGroup(places, blockSettings.labelTemplate)).errors.length;
  }

  if (outcomes && errors) logger.warn(`${errors} label template error(s)`);
}
