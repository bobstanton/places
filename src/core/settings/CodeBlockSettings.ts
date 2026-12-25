import { parseBoolean, parseNumber, parseEnumWithDefault, codeBlockText, coordinateText,
  DEFAULT_GRADE_WINDOW, DEFAULT_SPEED_WINDOW, parseMetricWindow, type MetricWindow } from 'places-shared/settings';
import { isRecord } from 'places-shared/utils';

export interface NormalizedChartBlockSettings {
  height: string;
  width: string;

  title: string;
  chartType: string;
  colorBy: string;

  showGrid: boolean;
  showPoints: boolean;
  smoothing: boolean;
  fillArea: boolean;

  axisColor: string;
  elevationColor: string;
  speedColor: string;
  paceColor: string;
  gradeColor: string;

  fontSize: number;
  gradeWindow: MetricWindow;
  speedWindow: MetricWindow;

  stats: string;

  legend: 'hidden' | 'top' | 'bottom';

  track1?: string;
  track2?: string;
  position?: string;
  selectionChannel?: string;
}

export const DEFAULT_NORMALIZED_CHART_SETTINGS: NormalizedChartBlockSettings = {
  height: '30vh',
  width: '100%',
  title: 'Elevation Profile',
  chartType: 'elevation',
  colorBy: 'none',
  showGrid: true,
  showPoints: false,
  smoothing: true,
  fillArea: true,
  axisColor: '#666',
  elevationColor: '#2196F3',
  speedColor: '#ff7f00',
  paceColor: '#dc3545',
  gradeColor: '#ff7f00',
  fontSize: 12,
  gradeWindow: DEFAULT_GRADE_WINDOW,
  speedWindow: DEFAULT_SPEED_WINDOW,
  stats: '',
  legend: 'hidden'
};

export function normalizeChartBlockSettings(raw: Record<string, unknown>, windows?: Pick<NormalizedChartBlockSettings, 'gradeWindow' | 'speedWindow'>): NormalizedChartBlockSettings {
  const d = { ...DEFAULT_NORMALIZED_CHART_SETTINGS, ...windows };
  const text = (key: string): string | undefined => codeBlockText(raw, key);

  const selection = raw.selection;

  return {
    height: text('height') || d.height,
    width: text('width') || d.width,
    title: text('title') || d.title,
    chartType: text('chartType') || d.chartType,
    colorBy: text('colorBy') || d.colorBy,
    showGrid: parseBoolean(raw.showGrid, d.showGrid),
    showPoints: parseBoolean(raw.showPoints, d.showPoints),
    smoothing: parseBoolean(raw.smoothing, d.smoothing),
    fillArea: parseBoolean(raw.fillArea, d.fillArea),
    axisColor: text('axisColor') || d.axisColor,
    elevationColor: text('elevationColor') || d.elevationColor,
    speedColor: text('speedColor') || d.speedColor,
    paceColor: text('paceColor') || d.paceColor,
    gradeColor: text('gradeColor') || d.gradeColor,
    fontSize: parseNumber(raw.fontSize, d.fontSize),
    gradeWindow: parseMetricWindow(raw.gradeWindow, d.gradeWindow),
    speedWindow: parseMetricWindow(raw.speedWindow, d.speedWindow),
    stats: text('stats') || d.stats,
    legend: parseEnumWithDefault(raw.legend, ['hidden', 'top', 'bottom'] as const, d.legend),
    track1: text('track1'),
    track2: text('track2'),
    position: coordinateText(raw, 'position'),
    selectionChannel: isRecord(selection) && typeof selection.channel === 'string' ? selection.channel : undefined
  };
}
