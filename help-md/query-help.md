---
id: query-help
title: Query Help
---

# Querying places with VaultQuery

Use `query` to find notes and track files with [VaultQuery](https://community.obsidian.md/plugins/vaultquery). Enable **Index frontmatter** to query note properties.

~~~places
height: 500px
query: SELECT * FROM places
~~~

While editing a `query`, VaultQuery suggests tables, columns, functions and `{this.*}` placeholders. This needs a VaultQuery release that provides suggestions to other plugins.

Dataview queries are also supported with `dataview:`.

## Experimental vector tiles

Use `markerRenderer: tiled` with a provider that supports local vector tiles. In Bases, select **Marker renderer > tiled**. The default is `native`.

~~~places
markerRenderer: tiled
query: SELECT path, title, location, icon FROM places_simple
~~~

Select numeric `latitude` and `longitude` for visible-tile queries while panning. With `location`, `path`, overlay or marker style columns, Places reads the full result once. Tracks keep their standard renderer. Tiling creates no PMTiles file.

Marker search and export read the full result. Named route stops and isochrone centers use matching rows.

Tiled markers inherit global styles. Override `iconStyles`, `labelStyles` or `labelTemplate` per map. Popups retain the original place name.

Tiled markers support `iconImage` and `iconRotation`. Radius, marker filters and per-row styles apply before tiling. Changing a filter parameter rebuilds the marker tiles.

Tiled maps ignore the global cluster threshold. Set `clusterThreshold` to a positive number on the map to enable clustering. Leave it blank or set it to `0` to keep markers separate. Requesting clustering without a positive threshold or choosing a provider without local vector tile support displays an error.

## The current note

`{this.*}` resolves against the containing note before execution, with SQL quoting and escaping. Use `{this.outgoingLinks}` in `IN (...)` for links in the body and frontmatter.

~~~places
query: SELECT * FROM places WHERE path IN ({this.outgoingLinks}) ORDER BY title
~~~

An explicit source disables the frontmatter Location fallback. Use `WHERE path != '{this.path}'` to exclude the current note.

Use `{this.Rating}` for a frontmatter property. `{this.title}` returns the file name without its extension. `{this.frontmatter.title}` reads the title property.

## Views

| View          | Columns                                                                                                                     | Use Case                                           |
| ------------- | --------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| places        | path, `title`, `note_tags`, `note_modified`, `note_size`, overlay_source, overlay_cache, and indexed frontmatter properties | Markers, tracks, and data for templates and styles |
| places_simple | path, title, location, icon                                                                                                 | Fast queries for basic markers                     |
| places_tracks | Same columns as `places`                                                                                                    | Track queries with the full property set           |

| places_files | path, title, file details, content_status, content_error, overlay_source | Indexed GPX, FIT and GeoJSON files |

`places_tracks` does not filter out notes without tracks. Both full views expose `overlay_source` and `overlay_cache`, even when no note currently has those properties.

Filter for notes with overlay data.

~~~places
query: SELECT * FROM places_tracks WHERE overlay_source IS NOT NULL
track:
  colorBy: elevation
~~~

## Track files

`places_files` draws GPX, FIT and GeoJSON files whose contents are indexed by VaultQuery. Select those extensions in VaultQuery's **Index other file content** setting. No place note or `Location` property is required.

~~~places
query: |
  SELECT * FROM places_files
  WHERE path LIKE 'Tracks/Scranton/%'
track:
  defaultVisibility: visible
~~~

Each file groups its tracks, segments and waypoints into one place. The filename supplies the default title.

When selecting individual columns, include `overlay_source`:

~~~places
query: SELECT path, title, overlay_source FROM places_files
track:
  defaultVisibility: visible
~~~

Overlay loading and track inspection require indexed content. In manual mode, reindex after changes. Errors affect only the invalid file. Use `WHERE content_status = 'ready'` to skip unavailable files.

For direct queries on `other_files`, return `content AS overlay_source` for text or binary data. Use `UNION ALL` to combine files and notes.

~~~places
query: |
  SELECT path, title, location, overlay_source, overlay_cache FROM places
  UNION ALL
  SELECT path, title, NULL, overlay_source, NULL FROM places_files
  WHERE content_status = 'ready'
track:
  defaultVisibility: visible
~~~

## Photos

Enable **Other files > Index image metadata** in VaultQuery. Geotagged images in `image_files` provide `location` as `latitude, longitude` without a place note.

~~~places
query: |
  SELECT path, basename AS title, location, '📷' AS icon,
         captured, camera_model, lens_model, iso,
         exposure_time_text, f_number, focal_length,
         oriented_width, oriented_height, description
  FROM image_files
  WHERE location IS NOT NULL
popup:
  content:
    - renderer: image.preview
~~~

Use `path` for the image file or `image_path` when joining a photo to a note. `image.preview` uses the selected capture, camera, lens and exposure fields. Include `oriented_width` and `oriented_height` to reserve space before loading.

Set `iconImage: "{this.path}"` to use each photo as its marker. Click a photo to open it full screen. The desktop context menu offers **Open in default app** and **Show in system explorer**. External images use absolute paths and also offer **Copy path**. Open unsupported formats such as camera raw in an external viewer.

`captured` is epoch milliseconds. `captured_local` preserves camera time. Use `gps_direction` with `iconRotation` for camera bearing.

## Column rules

- Indexed property names use lowercase and underscores (`Overlay Source` becomes `overlay_source`, `track.colorBy` becomes `track_colorby`). SQL lookup ignores case. Quote aliases containing dots or spaces.
- `title` is the note name. In `places`, a frontmatter property named `title` becomes `"title:1"`.
- List properties return JSON array text. Missing properties return SQL `NULL`.
- Both full views join frontmatter tags with line breaks in `note_tags`.

## Note properties and query overrides

Return one column per setting. Quote dotted aliases.

~~~places
query: |
  SELECT path, title, location, icon, overlay_source, overlay_cache,
         'none' AS "track.colorBy",
         'visible' AS "track.defaultVisibility",
         '5 solid #16a34a' AS "track.style"
  FROM places_tracks
  WHERE overlay_source IS NOT NULL OR overlay_cache IS NOT NULL
track:
  colorBy: elevation
  defaultVisibility: hidden
~~~

**Query rows > note properties > code block > templates > global defaults**. Missing or null settings inherit.

~~~yaml
track.colorBy: grade
track.defaultVisibility: hidden
~~~

Use dotted aliases such as `"track.defaultVisibility"` without a `places:` or `settings:` wrapper.

`path` loads note metadata and presentation properties, including lists, even in `places_simple`. Return `location` or drawable overlay data explicitly, along with any required `icon`, `overlay_source` or `overlay_cache`. Rows without paths can also set presentation columns.

Query values override note metadata. Other columns remain available to templates and style conditions. Keep aliases unique.

Popup content also uses individual columns, such as `'knap' AS "popup.content.renderer"` and `'99 - Templates/Place Details.knap.md' AS "popup.content.options.templateFile"`. Return `'none' AS "popup.content"` to clear the body. See `places-style-help` for the complete property inventory, style rules, zoom limits, and multiple popup sections.

Renderer options use the corresponding block paths: `'captured, camera_model' AS "popup.content.options.fields"` overrides an inherited image renderer's metadata. For multiple sections, use `popup.content.0.options.fields`. `NULL` inherits; an empty string hides metadata. Renderer selection remains `popup.content.renderer`.

The pre-query `{this.*}` substitution described above also applies inside SQL strings. To return a template for each result, build its braces in SQL: `'Label: ' || char(123) || 'this.name' || char(125) AS "labelTemplate"`. Places then resolves that template against each result.

## Interactive controls

See `places-queryparameters-help` for controls that change queries and block settings.

## Overture Maps

Enable Places - Overture Maps and **Settings > VaultQuery > Integrations > Plugin integrations > Third-party provider tables**. Each `places-overture-vaultquery` block defines a local table.

~~~places-overture-vaultquery
id: nearby-food
location: 41.408, -75.662
radius: 3mi
categories: [restaurant, cafe]
excludeCategories: fast_food_restaurant
excludeClosed: true
~~~

~~~places
query: |
  SELECT name, location, tags, address, phone, website, category,
         basic_category, taxonomy, attribution, gers_id AS source_id,
         'place.details' AS "popup.content.renderer"
  FROM overture_nearby_food
  WHERE geo_within_radius(latitude, longitude, 41.408, -75.662, '1mi')
  ORDER BY name
~~~

### Area and filters

| Setting              | Description                                                                                                                                                      | Examples                               |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| `id`                 | Unique table suffix. The name gains an `overture_` prefix, becomes lowercase and uses underscores for hyphens. Query parameters cannot set the ID.               | `"{this.title}"` - follow note renames |
| `bbox`               | West, south, east, north. Split areas that cross the date line.                                                                                                  | `-75.68, 41.39, -75.64, 41.42`         |
| `location`, `radius` | Use instead of `bbox` for a circular area. Enter latitude, longitude or a quoted link to a note with a `Location` property. Enter a positive radius in mi or km. |                                        |
| `categories`         | Primary or basic categories and their descendants                                                                                                                | Omitted - include all categories       |
| `excludeCategories`  | Exclude matching categories, descendants and alternate matches. Exclusions take priority.                                                                        |                                        |
| `minConfidence`      | Minimum score from 0 to 1. Setting a minimum excludes places without a score.                                                                                    |                                        |
| `excludeClosed`      | Whether to filter permanently closed places. Unknown status remains included.                                                                                    | `true` - skip closed places            |
| `removeDuplicates`   | Whether to merge duplicate listings                                                                                                                              | `false` - keep duplicates              |
| `duplicateRadius`    | Maximum distance for approximate matches in mi or km. Exact matches ignore the radius.                                                                           | **0.5mi**                              |

Both category settings accept comma-separated [Overture category IDs](https://docs.overturemaps.org/guides/places/taxonomy-explorer/) or YAML lists. Hyphens and underscores are interchangeable. Name and tag rules in **Place search exclusions** also apply before saving rows. Refresh the table after changing those rules.

Exact duplicates share a name, phone number and full numbered address. Nearby matches require the same name, top-level category, region and country within the configured radius. Places favors listings with a phone number, then higher confidence.

### Downloads and refreshes

| Setting          | Description                                                                        | Examples                                                          |
| ---------------- | ---------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| `loadMode`       | When to load the table                                                             | `lazy` - on first query<br>`eager` - during indexing              |
| `cache`          | How long to reuse downloaded data                                                  | **24h** - one day<br>`forever` - never expire                     |
| `storage`        | Where to store the table                                                           | `disk` - keep across restarts<br>Omitted - use the vault database |
| `maxDownloadMiB` | Limit data downloaded per refresh before filtering. Catalog requests are excluded. |                                                                   |
| `maxSnapshotMiB` | Limit filtered results before SQL runs.                                            |                                                                   |
| `includeSources` | Whether to include raw source data. Attribution is always included.                | `true` - add the `sources` JSON column                            |

Each device downloads its own area before category filtering. Either optional size limit stops an oversized refresh without saving partial results. Neither limits peak memory.

### Columns and popups

| Group          | Columns                                                                                   |
| -------------- | ----------------------------------------------------------------------------------------- |
| Place          | `gers_id`, `name`, `location`, `latitude`, `longitude`, `brand`                           |
| Classification | `category`, `basic_category`, `top_level_category`, `taxonomy`, `tags`                    |
| Contact        | `address`, `city`, `region`, `country`, `postal_code`, `website`, `phone`                 |
| Listing        | `confidence`, `operating_status`, `version`, `release`, `attribution`, optional `sources` |

`taxonomy` contains the category hierarchy as JSON. `tags` contains primary, basic and alternate categories as a JSON array of hyphenated tags, or SQL `NULL` for unclassified places. Match a tag with `WHERE EXISTS (SELECT 1 FROM json_each(tags) WHERE value = 'restaurant')`.

Select `'place.details' AS "popup.content.renderer"` to show contact details, categories, tags and attribution. Select a comma-separated list as `"popup.content.options.fields"` to choose the fields. Return `NULL` for the renderer to inherit the map or note popup.
