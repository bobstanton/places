---
id: directions-help
title: Directions Help
---

# Directions

`directions` generates routed paths as GeoJSON overlays, using an installed route provider plugin. Waypoints come from note links, coordinates, or a VaultQuery.

{{dynamic:routeProviders}}

By default the map provider's own route service is used when it has one, otherwise the first available route service. To pick a service explicitly, set `routeProvider` at the block level, or `provider` inside an individual group.

## Basic usage

Each `directions` group contains `routes`. Give each route either `waypoints` or `query`. Waypoints accept wikilinks, note paths, `lat, lng`, `Name: lat, lng` or `{this}` for the current note. Names appear in endpoint and leg labels. A standalone `{parameter.*}` list item expands to one waypoint per entry. See `places-queryparameters-help` for editable `stops`.

~~~places
height: 500px
directions:
  - mode: drive
    optimize: false
    style:
      color: "#2563eb"
      strokeOpacity: 0.85
      strokeWidth: 5
    labelTemplate: "{this.distance_text} - {this.duration_text}"
    routes:
      - waypoints:
          - "[[Dunder Mifflin Scranton]]"
          - "[[Poor Richards]]"
          - "[[Alfredos Pizza Cafe]]"
      - waypoints:
          - "{this}"
          - "Downtown Scranton: 41.408, -75.662"
          - "[[Coopers Seafood House]]"
~~~

Multiple groups can be listed when each needs its own mode, style, routes, or optional `name`:

~~~places
height: 500px
directions:
  - name: bike route
    mode: bike
    style:
      color: "#2563eb"
    routes:
      - waypoints:
          - "[[Dunder Mifflin Scranton]]"
          - "[[Lake Scranton]]"
  - name: walking route
    mode: walk
    style:
      color: "#16a34a"
    routes:
      - waypoints:
          - "[[Dunder Mifflin Scranton]]"
          - "[[Alfredos Pizza Cafe]]"
~~~

## Route queries

Route entries can also be VaultQuery SQL queries. The query must return the same required columns as a map query (`path` and `Location`) and the returned row order is used as the waypoint order. Add `ORDER BY` when order matters.

~~~places
directions:
  - mode: drive
    routes:
      - query: "SELECT * FROM places WHERE path IN ({this.outgoingLinks}) ORDER BY title"
~~~

## Modes and options

Modes are `drive`, `walk` and `bike`. Set `optimize: true` (default `false`) to reorder intermediate stops for a shorter or faster route. Installed providers that reorder stops: {{dynamic:routeCapability:routeOptimization}}.

Style the generated line with `color`, `strokeOpacity`, and `strokeWidth`. Quote hexadecimal colors. When the provider returns distance or duration, those values are stored on the generated GeoJSON features along with simplestyle line properties.

## Round trips

`roundTrip` requires one waypoint. Specify a target `length` with units, `points` for the number of turns and `seed` for a different loop. Actual length varies. Installed providers that plan round trips: {{dynamic:routeCapability:roundTrips}}. Others report an error.

~~~places
directions:
  - mode: bike
    roundTrip:
      length: 10 mi
      points: 4
      seed: 1
    routes:
      - waypoints:
          - "[[Dunder Mifflin Scranton]]"
~~~

## Route conditions

`colorBy` colors a route one stretch at a time. Click a stretch to see its value.

| Value        | Source                                                                          |
| ------------ | ------------------------------------------------------------------------------- |
| `grade`      | Places, from the route's elevation, with the same colors as track grades        |
| `surface`    | Provider surface, including paved, gravel, and dirt                             |
| `waytype`    | Provider way type, including road, street, path, cycleway, footway, and steps   |
| `difficulty` | The provider: the hiking scale for walking, the mountain bike scale for cycling |

`gradeWindow` defaults to `200m`. Shorter distances such as `100m` can exaggerate terrain steps. Unknown grades appear gray.

`grade` needs a provider that returns route elevation: {{dynamic:routeCapability:routeElevation}}. The other values depend on what the provider reads: {{dynamic:routeCapability:routeConditions}}. Other providers report an error.

~~~places
directions:
  - mode: walk
    colorBy: grade
    routes:
      - waypoints:
          - "[[Dunder Mifflin Scranton]]"
          - "[[Schrute Farms]]"
~~~

A provider that returns route elevation also adds `{this.ascent_text}` and `{this.descent_text}` to the route label placeholders.

For `mode: drive`, `traffic: true` requests fresh routes using typical traffic and bypasses the overlay cache. Installed providers that honor it: {{dynamic:routeCapability:trafficDirections}}. Others return free-flow routes.

## Labels

Labels show total distance and time by default. Override the text in settings, with `routeLabelTemplate` per block or `labelTemplate` per group. Templates use whole-route values.

| Placeholder                                         | Description                                      |
| --------------------------------------------------- | ------------------------------------------------ |
| `{this.start_name}`, `{this.end_name}`              | First and last waypoint names                    |
| `{this.distance_text}`, `{this.duration_text}`      | Formatted totals, such as `12.4 mi` and `25 min` |
| `{this.distance_meters}`, `{this.duration_seconds}` | Numeric totals                                   |
| `{this.ascent_text}`, `{this.descent_text}`         | Total climb and descent, such as `420 ft`        |
| `{this.mode}`                                       | `drive`, `walk`, or `bike`                       |
| `{this.name}`                                       | The group `name` with the route number appended  |
| `{this.waypoints}`                                  | Every waypoint name, in visit order              |

`routeLabels` accepts `total` (default), `legs` for distance and time between stops, `both` or `none`. Groups inherit the block setting. `legLabelTemplate` uses individual leg values.

| Placeholder                                         | Description                            |
| --------------------------------------------------- | -------------------------------------- |
| `{this.from_name}`, `{this.to_name}`                | The leg's start and end waypoint names |
| `{this.distance_text}`, `{this.duration_text}`      | Formatted leg metrics                  |
| `{this.distance_meters}`, `{this.duration_seconds}` | Numeric leg metrics                    |
| `{this.index}`                                      | Leg position, starting at 0            |

Each waypoint marker is labeled too: `Start:`, `Stop 2:`, and `End:` by default. Customize them with `waypointLabelTemplate`, set globally in settings, per block, or inside a group. It resolves against each waypoint:

| Placeholder         | Description                                    |
| ------------------- | ---------------------------------------------- |
| `{this.name}`       | Waypoint name                                  |
| `{this.role}`       | `start`, `stop`, or `end`                      |
| `{this.role_label}` | `Start`, `Stop 2`, `End`                       |
| `{this.index}`      | Position in the route, starting at 0           |
| `{this.icon}`       | The linked note's icon; empty for a coordinate |
| `{this.path}`       | The linked note's path; empty for a coordinate |

For example, `waypointLabelTemplate: {this.name}` drops the role prefixes, and an explicitly empty value hides the waypoint labels while keeping the markers. The same key labels GPX `<wpt>` markers on overlays. One global template styles both.
