import { type ResolvedPopupField, formatPopupFieldValue, toTitleCaseFrontmatterKey, type PortablePopupRenderer } from 'places-shared/map';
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

function featureField(key: string, value: string): ResolvedPopupField | undefined {
  switch (key) {
    case 'ele': return { label: 'Elevation', value: Number.isFinite(Number(value)) ? value + ' m' : value };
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
    case 'class':
    case 'subclass':
    case 'difficulty':
    case 'grooming':
    case 'congestion':
      return { label: key === 'class' ? 'Type' : key === 'subclass' ? 'Subtype' : toTitleCaseFrontmatterKey(key), value: toTitleCaseFrontmatterKey(value) };
  }
}

export const placeDetailsPopupRenderer: PortablePopupRenderer = {
  id: 'place.details',
  description: 'Details from a place, query row or map feature',
  kind: 'sections',
  render({ target, context, options }) {
    const fields = (options?.fields ?? DEFAULT_FIELDS).flatMap((key): ResolvedPopupField[] => {
      if (!Object.prototype.hasOwnProperty.call(context, key) || context[key] == null) return [];
      if (!options?.fields && key === 'basic_category' && context.category === context.basic_category) return [];

      const format = key.toLowerCase();
      const value = detailValue(format, context[key]);

      if (!value) return [];
      const field = target.kind === 'feature' ? featureField(format, value) : undefined;

      return [field ?? {
        label: toTitleCaseFrontmatterKey(key), value,
        format: format === 'tags' || format === 'website' ? format : undefined,
      }];
    });

    return fields.length ? [{ type: 'fields', fields }] : [];
  },
};
