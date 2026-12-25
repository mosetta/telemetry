# Changelog

## 0.1.6

- Add Trace Waterfall 2.0 with NovaContour semantic layer coloring, collapsible hierarchy tree, critical path highlighting, time ruler, span inspector with CLI log command, and a Traces view with recent slow traces filtering without MQL.

## 0.1.5

- Publish the telemetry palette to its own project catalog with a live showcase.

## 0.1.4

- Add Explorer presets for page lists and application checkpoints, trace timelines and a catalog entry for runner phase durations.

## 0.1.3

- Describe the host `exposure` event and the `experiments` visit tags in the catalog and autocomplete.
- Answer `mosetta.experiment-results` with exposures and conversions per experiment branch, read with MQL. QA visits are excluded and a small sample is reported as such.
- Keep the host experiment tags when a declared event drops undeclared attributes.

## 0.1.2

- Add a dashboard cover and a high-contrast palette icon.

## 0.1.1

- Keep private queries off the public network when the collector binding is missing. Alert rules and dashboards remain editable, and Workbench shows no stale badges or banners.

## 0.1.0

- Combine the Workbench palette and standalone collector in this repository. Store project rules and dashboards in the palette database and resolve stack frames through the host's source map API.
