---
id: isochrones-help
title: Isochrones Help
---

# Isochrones

Generate an overlay indicating the reachable areas around one or more centers.

{{dynamic:routeProviders}}

## Basic usage

~~~places
isochrones:
  - mode: walk
    ranges:
      - 10 min
      - 20 min
    centers:
      - {this.location}
~~~

Places uses the map provider's route service when available, then the first available service. Override with `routeProvider` per block or `provider` per group. Installed providers: {{dynamic:routeProviderNames}}.

`ranges` can mix times and distances. Include units with every value (`30 min`, `2 hr`, `500 m`, `5 km`, `3 mile` or `1000 ft`). Centers accept note links, coordinates, `{this}` or `{this.location}`. Both placeholders use the current note's Location, ignoring case. Quotes are optional. A standalone `{parameter.*}` list item expands to one center per entry. See `places-queryparameters-help`.

`showOnMap: true`, `icon`, or `icons` in the query-parameter definition display markers for the selected centers. See Location parameters in `places-queryparameters-help`.

Add `minZoom` and `maxZoom` inside a group to show that generated overlay only at specific map zoom levels. 

~~~places
height: 500px
isochrones:
  - mode: walk
    ranges:
      - 10 min
      - 20 min
      - 30 min
    minZoom: 8
    maxZoom: 13
    centers:
      - "{this}"
      - "[[Steamtown Mall]]"
      - "Downtown Scranton: 41.408, -75.662"
    polygons: true
    style:
      colors:
        - "#4f46e5"
        - "#0891b2"
        - "#16a34a"
      fillOpacity: 0.14
      strokeOpacity: 0.85
      strokeWidth: 2
~~~

Multiple groups can be listed when each needs its own mode, centers, ranges, colors, or optional `name`:

~~~places
height: 500px
isochrones:
  - name: walking reach
    mode: walk
    ranges:
      - 10 min
      - 20 min
    centers:
      - "[[Schrute Farms]]"
    style:
      colors:
        - "#16a34a"
        - "#65a30d"
  - name: biking reach
    mode: bike
    ranges:
      - 10 min
      - 20 min
    centers:
      - "[[Schrute Farms]]"
    style:
      colors:
        - "#2563eb"
        - "#0891b2"
~~~

Distance ranges specify their unit directly. Installed providers that measure reach by distance: {{dynamic:routeCapability:distanceIsochrones}}.

~~~places
isochrones:
  - mode: bike
    ranges:
      - 500 m
      - 1 km
      - 2 mile
    centers:
      - "[[Schrute Farms]]"
~~~

## Area and population

Click a contour for `area_text` in square miles or square kilometers and `population_text` when available. Installed providers that report area: {{dynamic:routeCapability:isochroneArea}}. Population providers: {{dynamic:routeCapability:isochronePopulation}}.

## Traffic-aware driving isochrones

By default isochrones use free-flow road speeds. Add `traffic: true` to a driving group to fold typical traffic conditions into the reachable area. 

~~~places
height: 500px
isochrones:
  - mode: drive
    traffic: true
    ranges:
      - 15 min
      - 30 min
    centers:
      - "[[Dunder Mifflin Scranton]]"
~~~

`traffic: true` bypasses the overlay cache. Driving providers with traffic: {{dynamic:routeCapability:trafficIsochrones}}. Others return free-flow contours. Walking and cycling ignore traffic.

## Styling

`colors` cycles through a list of quoted colors. Set `fillOpacity` and `strokeOpacity` as decimals or percentages (`0.14` or `14%`). Use `strokeWidth` for the outline. Generated features use these simplestyle properties.

| Setting         | GeoJSON property | Description                          |
| --------------- | ---------------- | ------------------------------------ |
| `colors`        | `stroke`, `fill` | Contour line and polygon fill colors |
| `strokeWidth`   | `stroke-width`   | Line width in pixels                 |
| `strokeOpacity` | `stroke-opacity` | Line opacity from 0 to 1             |
| `fillOpacity`   | `fill-opacity`   | Polygon fill opacity from 0 to 1     |
