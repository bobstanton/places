import { type ResolvedPopupField, formatPopupFieldValue, toTitleCaseFrontmatterKey, type PortablePopupRenderer } from 'places-shared/map';
import { formatMetersInSystem, meters, type UnitsSystem } from 'places-shared/units';
import { parseJson } from 'places-shared/utils';

const DEFAULT_FIELDS = ['address', 'phone', 'website', 'category', 'basic_category', 'taxonomy', 'tags', 'attribution'];

function detailValue(key: string, raw: unknown): string {
  if (key === 'taxonomy') {
    const path = typeof raw === 'string' ? parseJson(raw) : raw;

    if (Array.isArray(path)) {
      return path.filter((item): item is string => typeof item === 'string' && Boolean(item.trim()))
        .map(toTitleCaseFrontmatterKey).join(' › ');
    }
  }

  const value = formatPopupFieldValue(raw).trim();

  return key === 'category' || key === 'basic_category' ? toTitleCaseFrontmatterKey(value) : value;
}

const networkNames = new Map([
  ['iwn', 'International walking network'], ['nwn', 'National walking network'],
  ['rwn', 'Regional walking network'], ['lwn', 'Local walking network'],
  ['icn', 'International cycling network'], ['ncn', 'National cycling network'],
  ['rcn', 'Regional cycling network'], ['lcn', 'Local cycling network'],
]);
const hikingGrades = new Map([
  ['T1', 'Hiking'], ['T2', 'Mountain hiking'], ['T3', 'Demanding mountain hiking'],
  ['T4', 'Alpine hiking'], ['T5', 'Demanding alpine hiking'], ['T6', 'Difficult alpine hiking'],
]);

function measurement(value: string, units: UnitsSystem): string {
  const number = Number(value);

  return Number.isFinite(number) ? formatMetersInSystem(meters(number), units, Number.isInteger(number) ? 0 : 1) : value;
}

function featureField(key: string, value: string, units: UnitsSystem): ResolvedPopupField | undefined {
  switch (key) {
    case 'housename': return { label: 'House name', value };
    case 'housenumber': return { label: 'House number', value };
    case 'oneway': return { label: 'One way', value };
    case 'mtb_scale_uphill': return { label: 'Uphill mountain bike difficulty', value };
    case 'mtb_scale_imba': return { label: 'IMBA difficulty', value };
    case 'atm':
    case 'iata':
    case 'icao': return { label: key.toUpperCase(), value };
    case 'icn_ref':
    case 'ncn_ref':
    case 'rcn_ref':
    case 'lcn_ref': return { label: networkNames.get(key.slice(0, 3)) ?? key, value };
    case 'render_height': return { label: 'Rendered height', value: measurement(value, units) };
    case 'render_min_height': return { label: 'Rendered base height', value: measurement(value, units) };
    case 'height_min':
    case 'min_height': return { label: 'Base height', value: measurement(value, units) };
    case 'building_height': return { label: 'Height', value: measurement(value, units) };
    case 'ele':
    case 'elevation':
    case 'elevation_m':
    case 'depth':
    case 'min_depth': {
      const label = key === 'depth' ? 'Depth' : key === 'min_depth' ? 'Minimum depth' : 'Elevation';

      return { label, value: measurement(value, units) };
    }
    case 'ref': return { label: 'Reference', value };
    case 'walking_network':
    case 'cycling_network':
    case 'network': return { label: 'Network', value: networkNames.get(value.toLowerCase()) ?? value };
    case 'mtb_scale': return { label: 'Mountain bike difficulty', value: /^[0-6]$/.test(value) ? 'S' + value : value };
    case 'sac_scale':
    case 'scale': {
      const grade = hikingGrades.get(value);

      return { label: 'Difficulty', value: grade ? value + ' · ' + grade : value.replace(/_/g, ' ') };
    }
    case 'feature':
    case 'kind':
    case 'type':
    case 'class':
      return { label: 'Type', value: toTitleCaseFrontmatterKey(value) };
    case 'subtype':
    case 'kind_detail':
    case 'subclass':
      return { label: 'Subtype', value: toTitleCaseFrontmatterKey(value) };
    case 'crossing':
    case 'surface':
    case 'difficulty':
    case 'grooming':
    case 'aerialway':
    case 'trail_visibility':
    case 'congestion':
      return { label: toTitleCaseFrontmatterKey(key), value: toTitleCaseFrontmatterKey(value) };
  }
}

export function createPlaceDetailsPopupRenderer(getUnits: () => UnitsSystem): PortablePopupRenderer {
  return {
    id: 'place.details',
    description: 'Details from a place, query row or map feature',
    kind: 'sections',
    render({ target, context, options }) {
      const units = getUnits();
      const seen = new Set(target.kind === 'feature' && target.label ? [target.label.toLowerCase()] : []);
      const fields = (options?.fields ?? DEFAULT_FIELDS).flatMap((key): ResolvedPopupField[] => {
        const source = key === 'feature' && target.kind === 'feature' ? target.feature.properties : context;

        if (!source || !Object.prototype.hasOwnProperty.call(source, key) || source[key] == null) return [];
        if (!options?.fields && key === 'basic_category' && context.category === context.basic_category) return [];

        let format = key.toLowerCase();

        if (target.kind === 'feature') {
          format = format.replace(/^piste:/, '').replace(':', '_');
          if (format === 'height' && 'sourceLayer' in target.feature) {
            const layer = target.feature.sourceLayer;

            if (layer === 'contour' || layer === 'elevation') format = 'ele';
            if (layer === 'building' || layer === 'buildings') format = 'building_height';
          }
        }
        const value = detailValue(format, source[key]);

        if (!value) return [];
        const field = target.kind === 'feature' ? featureField(format, value, units) : undefined;

        if (target.kind === 'feature') {
          const normalized = toTitleCaseFrontmatterKey(value).toLowerCase();

          if (seen.has(normalized)) return [];
          if (field?.label === 'Type' || field?.label === 'Subtype' || format === 'category' || field?.label === 'Network') seen.add(normalized);
        }

        return [field ?? {
          label: toTitleCaseFrontmatterKey(target.kind === 'feature' ? format : key), value,
          format: format === 'tags' || format === 'website' ? format : undefined,
        }];
      });

      return fields.length ? [{ type: 'fields', fields }] : [];
    },
  };
}
