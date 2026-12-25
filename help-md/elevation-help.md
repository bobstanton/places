---
id: elevation-help
title: Places Elevation Help
---

# Places elevation help

Add or replace track elevation data and compare profiles when the track already has elevations.

{{dynamic:elevationProviders}}

## Basic usage

~~~places-elevation
track: [[Lake Scranton Weekend Run]]
~~~

## Settings

| Setting         | Description                                                                           | Examples                                                                                      |
| --------------- | ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| track           | Track note or file to populate                                                        | `[[Lake Scranton Weekend Run]]`<br>Omitted - the current note                                 |
| provider        | Elevation service to use                                                              | autocomplete suggests installed providers<br>Omitted - the first available elevation provider |
| height          | Preview chart height                                                                  | **320px**                                                                                     |
| width           | Total block width including the legend and information panel                          | **100%** - full note width<br>`100vw` - full window width                                     |
| title           | Chart title                                                                           | "Elevation Replacement Preview"                                                               |
| showGrid        | Display chart grid lines                                                              | **true**                                                                                      |
| showPoints      | Show individual data points                                                           | **false**                                                                                     |
| smoothing       | Smooth chart lines                                                                    | **true**                                                                                      |
| fillArea        | Shade the area under chart lines                                                      | **false**                                                                                     |
| autorefresh     | Re-render when the vault index changes                                                | **true**                                                                                      |
| queryParameters | Interactive block settings. See `places-queryparameters-help` for controls and layout | `queryParameters:`<br>`  - name: limit`<br>`    type: int`<br>`    default: 10`               |
