# WEQ-DP Realtime Earthquake

A Windows desktop earthquake monitoring dashboard built with Go, Wails 2 and WebView2. This repository contains the alpha 7.27 Wails project, including its offline map assets and bundled alert sounds.

## Features

- Worldwide earthquake list with magnitude filters, source labels, epicenter navigation and preliminary report details.
- Regional intensity and ShakeMap displays where source data is available, including CWA, CENC/CSIS, BMKG and USGS.
- Earthquake early warning views with estimated P- and S-wave displays.
- Tsunami bulletin display and alerts for warnings, advisories, watches and other statements.
- Earthquake and warning speech, magnitude sounds, and configurable custom alert sounds.
- Offline map tiles and boundary data bundled with the frontend.

## Data sources

The application integrates international and regional feeds, including USGS, EMSC, GFZ/GEOFON, EARLY-EST, BMKG, CENC, CWA, SSN, INGV, GeoNet and Mangxu. ShakeAlert and tsunami.gov information are handled in their respective alert views. Availability and detail depend on the provider and network connection.

Intensity scales differ by agency. Reported intensities and estimated wave displays should be interpreted according to their source.

## Project layout

| Path | Contents |
| --- | --- |
| `main.go`, `app.go` | Wails application and Go backend |
| `frontend/dist/` | Dashboard scripts, styles, map boundaries and offline tiles |
| `audio/` | Bundled alert sounds |
| `build/windows/` | Windows application resources |
| `packaging/` | NSIS installer script |
| `wails.json` | Wails configuration |

## Notes

This is experimental software. Feed delays, outages and incomplete reports are possible. Use official agency bulletins for emergency decisions. Offline map assets do not provide live earthquake data without a network connection.

Local Go caches, generated executables and output folders are excluded by `.gitignore`.

