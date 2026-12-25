---
id: image-align-help
title: Image Overlay Alignment Tool
---

# Image overlay alignment tool

## Settings

| Setting       | Description                                           | Examples                                                                                                      |
| ------------- | ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| mapProvider   | Source of the base map                                | {{dynamic:imageAlignmentProviderNames}}<br>Omitted - use the configured provider                              |
| overlays      | One image and optional reference tracks, in any order | `overlays:`<br>`  - path: 02 - Overlays/scranton-1889-usgs-topo.jpg`<br>`    bounds: -75.75,41.25,-75.5,41.5` |
| height        | Vertical space reserved for the alignment map in CSS units | **500px**                                                                                                     |
| width         | Total width of controls and output                    | **100%** - full note width                                                                                    |
| style         | Base map theme. Available styles vary by provider     | streets, satellite, outdoors                                                                                  |
| initialZoom   | Zoom level when the image opens                       | `12`<br>Omitted - fit the image                                                                               |
| initialCenter | Map center when the image opens                       | 41.408,-75.662<br>Omitted - center on the image                                                               |

~~~places-image-align
overlays:
  - path: 02 - Overlays/scranton-1889-usgs-topo.jpg
    bounds: -75.67,41.40,-75.65,41.42
    opacity: 0.4
  - path: Morning Run - Monday.md
height: 600px
~~~

Image `opacity` accepts an unquoted number from 0 to 1 (default: 1). 

Reference tracks accept GPX, FIT, CSV, GeoJSON or note paths. Notes use `Overlay Source` or `Overlay Cache`, including compressed data. Styled tracks and labels stay beneath the image regardless of list order.

## Adjust image

| Action                | Control                                                    |
| --------------------- | ---------------------------------------------------------- |
| Move image            | Drag the image                                             |
| Scale image           | Shift-drag the image or a corner; mouse wheel on the image |
| Rotate image          | Alt-drag the image or a corner                             |
| Skew image            | Drag a corner                                              |
| Fine-tune position    | Arrow keys                                                 |
| Larger position steps | Shift + Arrow keys                                         |
| Pan map               | Drag outside the image                                     |

Corner colors: northwest red, northeast green, southeast blue, southwest yellow.

**Reset shape** restores the image proportions without rotation or skew, preserving the center and approximate width. **Reset alignment** restores the starting coordinates, or the initial centered placement when coordinates are omitted. Both preserve point pairs.

## Match points

The image opens beside the map; narrow layouts stack the panes.

1. Choose **Add point pair**. Select corresponding locations in the image and map, in either order.
2. Repeat across the image. Drag markers to correct locations. Pairs can be selected, disabled, or deleted. Delete a pending pair or press Escape to cancel it.
3. Select a fitting method and choose **Fit image**.

| Fitting method                      | Minimum enabled pairs | Result                        |
| ----------------------------------- | --------------------- | ----------------------------- |
| Preserve proportions (`similarity`) | 2 distinct pairs      | Move, rotate, uniformly scale |
| Allow stretching/skew (`affine`)    | 3 non-collinear pairs | Also stretch and skew         |

Fitting uses all enabled pairs. Duplicate locations, collinear affine image points and collapsed or mirrored results prevent fitting. Hover over **Fit image** for the reason. Images with different dimensions require new pairs.

Mismatch uses feet or meters. **Fit up to date** confirms the current pairs were used. Spread pairs across both panes. Three nearly collinear map points can give zero mismatch while severely compressing the image.

Drag to pan and scroll to zoom. **Snap to track** previews and snaps points within 12 screen pixels of a segment. Track popups pause during snapping.

Manual adjustments retain point pairs. **Fit outdated** indicates changed pairs or settings. Refitting replaces manual placement. **Undo** and **Redo** cover point edits, fits, adjustments and resets. Each drag counts once.

## Saving

The floating clipboard icon copies the complete alignment YAML: corners, pairs, fitting settings, opacity, references, and other block settings. Paste it into the block to save. The tool does not edit the note.

~~~places-image-align
overlays:
  - path: 02 - Overlays/scranton-1889-usgs-topo.jpg
    opacity: 0.4
    alignment:
      fit: similarity
      points:
        - pixel: [320, 180]
          latlng: [41.419, -75.668]
        - pixel: [1450, 920]
          latlng: [41.407, -75.653]
  - path: Morning Run - Monday.md
~~~

- `pixel`: numeric `[x, y]` from the image's top-left edge; x increases rightwards, y downwards.
- `latlng`: numeric `[latitude, longitude]` within the Mercator map.
- `enabled: false`: excludes a pair from fitting.
- `alignment.imageSize`: `[width, height]`, written by the tool to detect resized or replaced images.

Saved `corners` determine placement on reopening. Point pairs alone do not trigger fitting. Unsaved alignment state persists for the app session, keyed to the block and image. Editing the block YAML discards that state.

## Coordinate output

In **Match points**, the output below the panes matches the clipboard's complete alignment YAML and updates with point edits, fitting, undo, and redo. **Adjust image** displays coordinate snippets for ordinary `places` overlays.

| Format    | Coordinate order                                |
| --------- | ----------------------------------------------- |
| `corners` | nwLat,nwLng,neLat,neLng,seLat,seLng,swLat,swLng |
| `bounds`  | west,south,east,north                           |

`bounds` appears only for axis-aligned images.

~~~places
overlays:
  - path: 02 - Overlays/scranton-1889-usgs-topo.jpg
    corners: 41.42,-75.67,41.42,-75.65,41.40,-75.65,41.40,-75.67
~~~

## Related documentation

- `places-overlay-help` - Image overlay display options
