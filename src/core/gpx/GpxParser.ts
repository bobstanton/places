import { parseCoordinatePair, type GpxEditData, type GpxWaypointXml } from "places-shared/geo";
import { isElementNode } from "../DomGuards";
import { Waypoint } from "places-shared/place";
import type { MetricWindow } from "places-shared/settings";
import { meters, kph, type KilometersPerHour } from "places-shared/units";
import * as TrackPointProcessor from "./TrackPointProcessor";
import { type RawTrackPoint, type TrackData } from "./TrackPointProcessor";
import { selectPrimaryPaths, type TrackDocumentModel } from "./TrackDocumentModel";

const GENERIC_TRACK_NAMES = new Set([
  'trail planner map', 'trail planner', 'alltrails', 'all trails', 'gaia gps',
  'garmin connect', 'strava', 'komoot', 'wikiloc', 'plotaroute', 'ride with gps',
  'mapmyride', 'mapmyhike', 'mapmywalk', 'default track', 'untitled', 'new track'
]);

export function parseModel(gpxContent: string, preserveGpx = false): TrackDocumentModel {
  return modelFromDocument(parseXml(gpxContent), preserveGpx);
}

function parseXml(gpxContent: string): Document {
  const doc = new DOMParser().parseFromString(gpxContent, "text/xml");
  const parserError = doc.querySelector("parsererror");

  if (parserError) throw new Error(`Invalid GPX XML: ${parserError.textContent}`);
  if (doc.documentElement.localName !== 'gpx') throw new Error('Expected a GPX document');

  return doc;
}

interface GpxCapture {
  data: GpxEditData;
  serializer: XMLSerializer;
}

function modelFromDocument(doc: Document, preserveGpx = false): TrackDocumentModel {
  const capture: GpxCapture | undefined = preserveGpx ? {
    data: { extensions: {}, segments: [], waypoints: [] },
    serializer: new XMLSerializer(),
  } : undefined;
  const metadataElement = child(doc.documentElement, "metadata");
  const metadata = {
    name: text(child(metadataElement, "name")),
    description: text(child(metadataElement, "desc")),
    author: text(child(child(metadataElement, "author"), "name")),
  };
  const trackElements = children(doc.documentElement, "trk");
  const routeElements = children(doc.documentElement, "rte");
  const tracks = trackElements.map(track => ({
    name: cleanTrackName(text(child(track, "name"))),
    description: text(child(track, "desc")),
    segments: children(track, "trkseg")
      .map(segment => parsePoints(segment, "trkpt", capture))
      .filter(segment => segment.length > 0),
  }));
  const useTracks = tracks.some(track => track.segments.length);
  const routes = routeElements.map(route => ({
    name: cleanTrackName(text(child(route, "name"))),
    description: text(child(route, "desc")),
    points: parsePoints(route, "rtept", useTracks ? undefined : capture),
  }));

  if (capture) {
    const { data, serializer } = capture;

    data.extensions = {
      document: extensionContent(doc.documentElement, serializer),
      metadata: metadataElement && extensionContent(metadataElement, serializer),
      track: (useTracks ? trackElements : routeElements).map(element => extensionContent(element, serializer)).join(''),
    };
  }
  const waypoints = parseWaypoints(children(doc.documentElement, "wpt"), capture);

  return { metadata, tracks, routes, waypoints, ...(capture && { gpx: capture.data }) };
}

export function splitSources(gpxContent: string): Array<{ content: string; model: TrackDocumentModel }> {
  const doc = parseXml(gpxContent);
  const model = modelFromDocument(doc);
  const elements = [...children(doc.documentElement, 'trk'), ...children(doc.documentElement, 'rte')];
  const paths = new Set(elements);
  const serializer = new XMLSerializer();
  const results: Array<{ content: string; model: TrackDocumentModel }> = [];

  for (const [index, element] of elements.entries()) {
    const track = model.tracks[index];
    const route = model.routes[index - model.tracks.length];

    if (track ? !track.segments.some(segment => segment.length > 0) : !route?.points.length) continue;
    const first = results.length === 0;
    const selected: TrackDocumentModel = {
      metadata: model.metadata,
      tracks: track ? [{ ...track, name: track.name ?? (elements.length > 1 ? `Track ${index + 1}` : undefined) }] : [],
      routes: route ? [{ ...route, name: route.name ?? (elements.length > 1 ? `Route ${index - model.tracks.length + 1}` : undefined) }] : [],
      waypoints: first ? model.waypoints : [],
    };
    let content = gpxContent;

    if (elements.length > 1) {
      const root = doc.documentElement.cloneNode(false);

      for (const node of Array.from(doc.documentElement.childNodes)) {
        if (isElementNode(node)) {
          if (paths.has(node) && node !== element) continue;
          if (!first && node.localName === 'wpt' && node.namespaceURI === doc.documentElement.namespaceURI) continue;
        }

        root.appendChild(node.cloneNode(true));
      }

      content = `<?xml version="1.0" encoding="UTF-8"?>\n${serializer.serializeToString(root)}`;
    }

    results.push({ content, model: selected });
  }

  return results;
}

export function tracksFromModel(model: TrackDocumentModel, speedWindow?: MetricWindow): TrackData[] {
  if (model.tracks.length === 0 && model.routes.length === 0) {
    throw new Error("No tracks or routes found in GPX file");
  }

  const results = selectPrimaryPaths(model).map((track, index) => fromModel({
    metadata: model.metadata, tracks: [track], routes: [], waypoints: index === 0 ? model.waypoints : [],
  }, speedWindow));
  if (results.length === 0) throw new Error("No valid track or route points found");

  return results;
}

export function parse(gpxContent: string, speedWindow?: MetricWindow): TrackData {
  return fromModel(parseModel(gpxContent), speedWindow);
}

export function fromModel(model: TrackDocumentModel, speedWindow?: MetricWindow): TrackData {
  const paths = selectPrimaryPaths(model);
  const segments = paths.flatMap(path => path.segments);

  if (!paths.length && !model.waypoints.length) throw new Error("No track points, route points, or waypoints found in GPX");

  return {
    ...TrackPointProcessor.processSegmentedTrackData(segments, speedWindow),
    waypoints: model.waypoints,
    metadata: {
      name: paths[0]?.name ?? cleanTrackName(model.metadata.name),
      description: paths[0]?.description ?? model.metadata.description,
      featureCount: paths.length,
      featureSegmentCounts: paths.length > 1 ? paths.map(path => path.segments.filter(run => run.length).length) : undefined,
      source: 'gpx',
      ...(model.gpx && { gpx: model.gpx }),
    },
  };
}

function extensionContent(parent: Element, serializer: XMLSerializer): string {
  const extensions = children(parent, 'extensions')[0];

  return extensions ? Array.from(extensions.children, node => serializer.serializeToString(node)).join('') : '';
}

function waypointXml(element: Element, serializer: XMLSerializer): GpxWaypointXml {
  const xml = { beforeName: '', beforeDescription: '', beforeSymbol: '', afterSymbol: '' };

  for (const node of Array.from(element.children)) {
    const name = node.namespaceURI === element.namespaceURI ? node.localName : '';
    if (['name', 'desc', 'sym'].includes(name)) continue;
    const value = serializer.serializeToString(node);

    if (['ele', 'time', 'magvar', 'geoidheight'].includes(name)) xml.beforeName += value;
    else if (name === 'cmt') xml.beforeDescription += value;
    else if (['src', 'link', 'url', 'urlname'].includes(name)) xml.beforeSymbol += value;
    else xml.afterSymbol += value;
  }

  return xml;
}

function parsePoints(parent: Element, tag: 'trkpt' | 'rtept', capture?: GpxCapture): RawTrackPoint[] {
  const points: RawTrackPoint[] = [];
  const xml: string[] = [];

  for (const element of children(parent, tag)) {
    const point = parsePoint(element);

    if (!point) continue;
    points.push(point);
    if (capture) {
      let extra = '';
      for (let node = element.firstElementChild; node; node = node.nextElementSibling) {
        if (node.namespaceURI === element.namespaceURI && (node.localName === 'ele' || node.localName === 'time')) continue;
        extra += capture.serializer.serializeToString(node);
      }
      xml.push(extra);
    }
  }

  if (capture && xml.length) {
    capture.data.segments.push({ points: xml, extensions: tag === 'trkpt' ? extensionContent(parent, capture.serializer) : undefined });
  }

  return points;
}

function parsePoint(element: Element): RawTrackPoint | null {
  const point = parseCoordinatePair([element.getAttribute("lat"), element.getAttribute("lon")]);

  if (!point) return null;
  const { latitude, longitude } = point;

  let elevationElement: Element | undefined;
  let timeElement: Element | undefined;
  let speedElement: Element | undefined;

  for (let child = element.firstElementChild; child; child = child.nextElementSibling) {
    switch (child.localName) {
      case "ele": elevationElement ??= child; break;
      case "time": timeElement ??= child; break;
      case "speed": speedElement ??= child; break;
      case "extensions": speedElement ??= extensionSpeed(child); break;
    }
  }

  const elevationValue = Number.parseFloat(text(elevationElement) ?? "");
  const timeValue = text(timeElement);
  const time = timeValue ? new Date(timeValue) : undefined;

  return {
    latitude,
    longitude,
    elevationMeters: Number.isFinite(elevationValue) ? meters(elevationValue) : undefined,
    time: time && Number.isFinite(time.getTime()) ? time : undefined,
    deviceSpeedKph: reportedSpeed(speedElement),
  };
}

function extensionSpeed(element: Element): Element | undefined {
  for (let child = element.firstElementChild; child; child = child.nextElementSibling) {
    if (child.localName === "speed") return child;
    const nested = extensionSpeed(child);

    if (nested) return nested;
  }

  return undefined;
}

function reportedSpeed(element: Element | undefined): KilometersPerHour | undefined {
  if (!element) return undefined;
  const metersPerSecond = Number.parseFloat(element.textContent?.trim() ?? "");

  if (!Number.isFinite(metersPerSecond) || metersPerSecond < 0) return undefined;

  return kph(metersPerSecond * 3.6);
}

function parseWaypoints(elements: Element[], capture?: GpxCapture): Waypoint[] {
  const waypoints: Waypoint[] = [];

  for (const element of elements) {
    const point = parseCoordinatePair([element.getAttribute("lat"), element.getAttribute("lon")]);

    if (!point) continue;
    const { latitude: lat, longitude: lon } = point;

    let nameElement: Element | undefined;
    let descriptionElement: Element | undefined;
    let symbolElement: Element | undefined;
    let typeElement: Element | undefined;
    let elevationElement: Element | undefined;
    let timeElement: Element | undefined;
    let commentElement: Element | undefined;
    let linkElement: Element | undefined;

    for (let child = element.firstElementChild; child; child = child.nextElementSibling) {
      if (child.namespaceURI !== element.namespaceURI) continue;
      switch (child.localName) {
        case "name": nameElement ??= child; break;
        case "desc": descriptionElement ??= child; break;
        case "sym": symbolElement ??= child; break;
        case "type": typeElement ??= child; break;
        case "ele": elevationElement ??= child; break;
        case "time": timeElement ??= child; break;
        case "cmt": commentElement ??= child; break;
        case "link": linkElement ??= child; break;
      }
    }

    if (capture) capture.data.waypoints.push(waypointXml(element, capture.serializer));
    const rawSymbol = text(symbolElement);
    const symbolIsUrl = rawSymbol?.startsWith('http://') || rawSymbol?.startsWith('https://');
    const elevationValue = Number.parseFloat(text(elevationElement) ?? "");
    const timeValue = text(timeElement);
    const time = timeValue ? new Date(timeValue) : undefined;

    waypoints.push({
      name: text(nameElement) ?? "",
      lat,
      lon,
      description: text(descriptionElement),
      symbol: symbolIsUrl ? undefined : rawSymbol,
      iconUrl: symbolIsUrl ? rawSymbol : undefined,
      type: text(typeElement),
      elevation: Number.isFinite(elevationValue) ? meters(elevationValue) : undefined,
      time: time && Number.isFinite(time.getTime()) ? time : undefined,
      comment: text(commentElement),
      link: linkElement?.getAttribute("href") ?? undefined,
    });
  }

  return waypoints;
}

function children(scope: Element, name: string): Element[] {
  const matches: Element[] = [];

  for (let child = scope.firstElementChild; child; child = child.nextElementSibling) {
    if (child.localName === name && child.namespaceURI === scope.namespaceURI) matches.push(child);
  }

  return matches;
}

function child(parent: Element | undefined, name: string): Element | undefined {
  if (!parent) return undefined;

  for (let node = parent.firstElementChild; node; node = node.nextElementSibling) {
    if (node.localName === name) return node;
  }

  return undefined;
}

function text(element: Element | null | undefined): string | undefined {
  const value = element?.textContent?.trim();

  return value || undefined;
}

export function cleanTrackName(rawName?: string): string | undefined {
  if (!rawName) return undefined;
  const cleaned = rawName.trim().toLowerCase();

  if (GENERIC_TRACK_NAMES.has(cleaned) || /^(track|route)_\d+$/i.test(cleaned)) return undefined;

  return rawName.trim();
}
