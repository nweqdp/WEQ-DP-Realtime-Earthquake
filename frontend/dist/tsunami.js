(() => {
  'use strict';
  const FEEDS = [
    { key: 'NTWC', name: 'National Tsunami Warning Center', url: 'https://www.tsunami.gov/events/xml/PAAQCAP.xml' },
    { key: 'PTWC', name: 'Pacific Tsunami Warning Center', url: 'https://www.tsunami.gov/events/xml/PHEBCAP.xml' },
  ];
  const LEVELS = ['warning', 'advisory', 'watch', 'information'];
  const COLORS = { warning: '#ef343d', advisory: '#ff9138', watch: '#f4cf45', information: '#42bf88', threat: '#a879ff' };
  const container = document.querySelector('#tsunami-centers');
  if (!container || !window.go?.main?.App) return;

  let latest = new Map(), zoneCache = new Map(), zoneBusy = new Set(), zoneQueue = [], zoneWorkers = 0, eventDataCache = new Map(), activeAlertFeatures = [], activeAlertZones = [], mapSourceReady = false, polling = false, mapUpdateFrame = 0, activeAreaFlashTimer = 0, activeAreaFlashOn = true;
  const seen = (() => { try { return new Set(JSON.parse(localStorage.getItem('weq-tsunami-announced') || '[]')); } catch { return new Set(); } })();
  const announcedMeasurements = (() => { try { return new Set(JSON.parse(localStorage.getItem('weq-tsunami-measurements') || '[]')); } catch { return new Set(); } })();
  const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
  const nodeText = (parent, name) => {
    const node = [...(parent?.children || [])].find(child => child.localName?.toLowerCase() === name.toLowerCase());
    return node?.textContent?.trim() || '';
  };
  const children = (parent, name) => [...(parent?.children || [])].filter(child => child.localName?.toLowerCase() === name.toLowerCase());
  const params = info => Object.fromEntries(children(info, 'parameter').map(item => [nodeText(item, 'valueName'), nodeText(item, 'value')]).filter(([key, value]) => key && value));
  const allText = info => ['headline', 'description', 'instruction', 'web'].map(key => nodeText(info, key)).filter(Boolean).join(' ');
  function alertLevel(info, parameter) {
    const text = `${parameter.TsunamiSystemCategory || ''} ${parameter.TsunamiThreatForecast || ''} ${nodeText(info, 'event')} ${nodeText(info, 'headline')} ${nodeText(info, 'eventCode')}`.toLowerCase();
    return LEVELS.find(level => new RegExp(`\\b${level}\\b`).test(text)) || 'information';
  }
  function parseUGC(value) {
    const found = new Set();
    const text = String(value || '').toUpperCase();
    for (const match of text.matchAll(/([A-Z]{2}[CZ])(\d{3})(?:>(\d{3}))?/g)) {
      const first = Number(match[2]), last = match[3] ? Number(match[3]) : first;
      if (last >= first && last - first <= 80) for (let number = first; number <= last; number++) found.add(`${match[1]}${String(number).padStart(3, '0')}`);
    }
    return [...found];
  }
  function areaDetails(info, parameter) {
    const rows = children(info, 'area').map(area => {
      const codes = children(area, 'geocode').flatMap(code => {
        const type = nodeText(code, 'valueName');
        return /UGC/i.test(type) ? parseUGC(nodeText(code, 'value')) : [];
      });
      return { description: nodeText(area, 'areaDesc'), codes: [...new Set(codes)], polygons: children(area, 'polygon').map(poly => poly.textContent.trim()).filter(Boolean) };
    });
    const globalCodes = parseUGC(parameter.NWSUGC || parameter.UGC || '');
    if (!rows.length && globalCodes.length) rows.push({ description: '', codes: globalCodes, polygons: [] });
    else if (globalCodes.length) rows[0].codes = [...new Set([...rows[0].codes, ...globalCodes])];
    return rows;
  }
  function polygonFeature(value, level, description) {
    const ring = String(value).trim().split(/\s+/).map(pair => pair.split(',').map(Number)).filter(pair => pair.length === 2 && pair.every(Number.isFinite)).map(([lat, lon]) => [lon, lat]);
    if (ring.length < 3) return null;
    if (ring[0][0] !== ring.at(-1)[0] || ring[0][1] !== ring.at(-1)[1]) ring.push(ring[0]);
    return { type: 'Feature', properties: { level, description }, geometry: { type: 'Polygon', coordinates: [ring] } };
  }
  function collectResources(info) {
    return children(info, 'resource').map(item => nodeText(item, 'uri')).find(uri => /\/events\/(PAAQ|PHEB)\//i.test(uri) && /\.json(?:$|\?)/i.test(uri)) || '';
  }
  function normalizeAlert(xmlText, center) {
    const xml = new DOMParser().parseFromString(xmlText, 'application/xml');
    if (xml.querySelector('parsererror')) throw new Error('Invalid CAP XML');
    const root = xml.documentElement;
    if (root.localName.toLowerCase() !== 'alert') throw new Error('Unexpected CAP root');
    const infos = children(root, 'info').filter(info => !nodeText(info, 'language') || /^en/i.test(nodeText(info, 'language')));
    if (!infos.length) throw new Error('No English CAP information section');
    const entries = infos.map(info => {
      const parameter = params(info), level = alertLevel(info, parameter), areas = areaDetails(info, parameter);
      return { info, parameter, level, areas, resource: collectResources(info), text: allText(info) };
    });
    const sent = nodeText(root, 'sent'), id = nodeText(root, 'identifier'), messageType = nodeText(root, 'msgType') || 'Alert';
    const first = entries[0], p = first.parameter;
    const centerName = nodeText(root, 'senderName') || center.name;
    const eventLocation = p.EventLocationName || p.EventLocation || p.Location || '';
    const magnitude = p.EventPreliminaryMagnitude || p.EventMagnitude || p.Magnitude || '';
    const depth = p.EventDepth || p.Depth || '';
    const origin = p.EventOriginTime || p.OriginTime || '';
    const coordinateParts = String(p.EventLatLon || p.EventCoordinates || '').match(/[-+]?\d+(?:\.\d+)?/g)?.map(Number) || [];
    const epicenter = coordinateParts.length >= 2 && Math.abs(coordinateParts[0]) <= 90 && Math.abs(coordinateParts[1]) <= 180 ? [coordinateParts[1], coordinateParts[0]] : null;
    const threatText = String(p.TsunamiThreatForecast || p.ThreatForecast || '').trim();
    const internationalThreat = center.key === 'PTWC' && /^(?:threat|potential threat|threat forecast|yes|1)$/i.test(threatText);
    const sentence = entries.map(item => item.text).join(' ');
    const resources = [...new Set(entries.map(item => item.resource).filter(Boolean))];
    const level = entries.map(item => item.level).sort((a, b) => LEVELS.indexOf(a) - LEVELS.indexOf(b))[0] || 'information';
    const noThreat = level === 'information' && /no\s+(?:tsunami\s+)?(?:threat|danger)|no tsunami is expected|not expected to generate a tsunami/i.test(sentence);
    return { center, centerName, id, sent, messageType, entries, level, eventLocation, magnitude, depth, origin, epicenter, internationalThreat, noThreat, resources, alertKey: `${center.key}|${id}|${sent}|${messageType}` };
  }
  const fmtTime = value => { const date = new Date(value); return Number.isNaN(+date) ? String(value || 'Not supplied') : `${date.toLocaleString()} (${date.toISOString().replace('.000', '')})`; };
  const isExpired = alert => alert.entries.every(item => { const expires = Date.parse(nodeText(item.info, 'expires')); return Number.isFinite(expires) && expires < Date.now(); });
  const hasAction = alert => alert.messageType === 'Cancel' || !isExpired(alert);
  function persistSet(set, key) { try { localStorage.setItem(key, JSON.stringify([...set].slice(-250))); } catch {} }
  function announcement(alert) {
    const lines = [`${alert.centerName} statement.`];
    if (alert.magnitude) lines.push(`An earthquake with a magnitude of ${alert.magnitude} occurred${alert.eventLocation ? ` near ${alert.eventLocation}` : ''}.`);
    else if (alert.eventLocation) lines.push(`Tsunami information for ${alert.eventLocation}.`);
    if (alert.depth) lines.push(`Hypocenter depth is ${alert.depth} kilometers.`);
    if (alert.messageType === 'Cancel') lines.push(`The tsunami alert is canceled. ${alert.entries.map(item => item.areas.map(area => area.description).filter(Boolean).join(', ')).filter(Boolean).join('. ')}`);
    else if (alert.level === 'information') lines.push(alert.noThreat ? 'There is no tsunami threat for this earthquake.' : 'This is an information statement. The bulletin does not state that there is no tsunami threat.');
    else {
      const levels = [...new Set(alert.entries.map(item => item.level).filter(level => level !== 'information'))].sort((a, b) => LEVELS.indexOf(a) - LEVELS.indexOf(b));
      for (const level of levels) {
        const locations = [...new Set(alert.entries.filter(item => item.level === level).flatMap(item => item.areas.map(area => area.description).filter(Boolean)))];
        const spokenLocations = locations.length > 8 ? `${locations.slice(0, 8).join(', ')}, and additional areas` : locations.join(', ');
        lines.push(`A tsunami ${level} is in effect${spokenLocations ? ` for ${spokenLocations}` : ''}.`);
      }
    }
    return lines.filter(Boolean).join(' ');
  }
  function speakOnce(alert, startup) {
    if (seen.has(alert.alertKey) || !hasAction(alert)) return;
    const age = Date.now() - Date.parse(alert.sent);
    if (startup && alert.level === 'information' && (!Number.isFinite(age) || age > 15 * 60_000)) return;
    seen.add(alert.alertKey); persistSet(seen, 'weq-tsunami-announced');
    const speak = () => { if (localStorage.getItem('weq-dp-voice-alerts') !== 'false' && typeof queueAnnouncement === 'function') queueAnnouncement(announcement(alert), 'en'); };
    if (window.playTsunamiAlertSound) window.playTsunamiAlertSound(alert.level).then(speak).catch(error => { console.warn('Tsunami alert sound failed', error); speak(); });
    else speak();
  }
  function walkObjects(value, output = [], depth = 0) {
    if (!value || typeof value !== 'object' || depth > 12) return output;
    if (!Array.isArray(value)) output.push(value);
    for (const child of Object.values(value)) if (child && typeof child === 'object') walkObjects(child, output, depth + 1);
    return output;
  }
  function numberWithUnits(row, prefix) {
    const raw = row[`${prefix}PosAmplitude`] ?? row[`${prefix}Amplitude`] ?? row[`${prefix}Height`] ?? row[`${prefix}WaveHeight`];
    if (raw == null || raw === '') return null;
    const value = Number(raw), unit = String(row[`${prefix}PosAmplitudeUnits`] ?? row[`${prefix}AmplitudeUnits`] ?? row[`${prefix}HeightUnits`] ?? row.units ?? '').toLowerCase();
    if (!Number.isFinite(value)) return null;
    if (/^(cm|centimeter|centimeters)$/.test(unit)) return { value: value / 100, unit: 'm' };
    if (/^(mm|millimeter|millimeters)$/.test(unit)) return { value: value / 1000, unit: 'm' };
    if (/^(ft|feet|foot)$/.test(unit)) return { value: value * 0.3048, unit: 'm' };
    if (/^(m|meter|meters)$/.test(unit)) return { value, unit: 'm' };
    return { value, unit: unit || 'units as reported' };
  }
  function extractPoints(data) {
    const objects = walkObjects(data), points = [];
    for (const row of objects) {
      const location = row.locationName || row.stationName || row.name || row.location || '';
      if (!location) continue;
      const lat = Number(row.lat ?? row.latitude), lon = Number(row.lon ?? row.longitude ?? row.lng);
      const observed = numberWithUnits(row, 'observed'), forecast = numberWithUnits(row, 'predicted') || numberWithUnits(row, 'forecast');
      const observedTime = row.observedMaxTime || row.observationTime || row.observedTime || '';
      const forecastTime = row.predictedArrivalTime || row.forecastArrivalTime || row.arrivalTime || '';
      if (observed) points.push({ kind: 'observed', location, lat, lon, ...observed, time: observedTime });
      if (forecast) points.push({ kind: 'forecast', location, lat, lon, ...forecast, time: forecastTime });
    }
    return [...new Map(points.map(point => [`${point.kind}|${point.location}|${point.value}|${point.time}`, point])).values()];
  }
  function measurementAnnouncements(alert, points, startup) {
    if (!points.length) return;
    const newRows = [];
    for (const point of points.filter(point => point.value != null)) {
      const key = `${alert.center.key}|${alert.id}|${point.kind}|${point.location}|${point.value}|${point.time}`;
      if (announcedMeasurements.has(key)) continue;
      announcedMeasurements.add(key);
      const observationAge = point.time ? Date.now() - Date.parse(point.time) : NaN;
      if (!startup || (Number.isFinite(observationAge) && observationAge <= 10 * 60_000)) newRows.push(point);
    }
    persistSet(announcedMeasurements, 'weq-tsunami-measurements');
    if (!newRows.length) return;
    if (localStorage.getItem('weq-dp-voice-alerts') === 'false' || typeof queueAnnouncement !== 'function') return;
    const rows = newRows.slice(0, 6).map(row => row.kind === 'observed'
      ? `A tsunami was observed at ${row.location} with a height of ${row.value.toFixed(2)} ${row.unit}${row.time ? ` at ${fmtTime(row.time)}` : ''}.`
      : `A tsunami is forecast to arrive at ${row.location}${row.time ? ` at ${fmtTime(row.time)}` : ''} with a forecast wave height of ${row.value.toFixed(2)} ${row.unit}.`);
    const text = `${alert.centerName} tsunami data update. ${rows.join(' ')}`;
    if (window.playTsunamiAlertSound) window.playTsunamiAlertSound('information').then(() => queueAnnouncement(text, 'en')).catch(() => queueAnnouncement(text, 'en'));
    else queueAnnouncement(text, 'en');
  }
  function renderResourceRows(points) {
    const rows = points.map(point => `<li class="tsunami-${point.kind}"><b>${point.kind === 'observed' ? 'OBSERVED' : 'FORECAST'}</b><span>${esc(point.location)}</span><strong>${point.value.toFixed(2)} ${esc(point.unit)}</strong><small>${point.time ? esc(fmtTime(point.time)) : 'Time not supplied'}</small></li>`).join('');
    return rows ? `<ul class="tsunami-readings">${rows}</ul>` : '<p class="tsunami-muted">No forecast or observation values supplied in the linked bulletin data.</p>';
  }
  function renderCard(alert, points) {
    const active = !isExpired(alert) && alert.messageType !== 'Cancel';
    const className = alert.messageType === 'Cancel' ? 'information' : alert.level;
    const areas = alert.entries.flatMap(item => item.areas.map(area => ({ ...area, level: item.level })));
    const areaHtml = areas.map(area => `<li><b class="tsunami-level ${esc(area.level)}">${esc(area.level.toUpperCase())}</b><span>${esc(area.description || 'Area details not supplied')}${area.codes.length ? ` · ${esc(area.codes.join(', '))}` : ''}</span></li>`).join('');
    const summary = alert.entries.map(item => nodeText(item.info, 'headline')).filter(Boolean).join(' · ') || `${alert.centerName} ${alert.level} bulletin`;
    const content = alert.entries.map(item => [nodeText(item.info, 'description'), nodeText(item.info, 'instruction')].filter(Boolean).join('\n')).filter(Boolean).join('\n\n');
    const candidateLink = alert.resources[0] || alert.entries.map(item => nodeText(item.info, 'web')).find(Boolean) || '';
    let resourceLink = '';
    try { const parsed = new URL(candidateLink); if (parsed.protocol === 'https:' && ['www.tsunami.gov', 'tsunami.gov'].includes(parsed.hostname.toLowerCase())) resourceLink = parsed.href; } catch {}
    return `<article class="tsunami-card ${esc(className)}"><header><div><b>${esc(alert.centerName)}</b><span class="tsunami-state">${alert.messageType === 'Cancel' ? 'CANCELED' : active ? alert.level.toUpperCase() : 'EXPIRED'} · ${esc(alert.messageType.toUpperCase())}</span></div><small>${esc(fmtTime(alert.sent))}</small></header><h3>${esc(summary)}</h3><div class="tsunami-quake-facts"><span>Magnitude <b>${esc(alert.magnitude || 'Not supplied')}</b></span><span>Depth <b>${esc(alert.depth ? `${alert.depth} km` : 'Not supplied')}</b></span><span>Origin <b>${esc(fmtTime(alert.origin))}</b></span></div>${alert.eventLocation ? `<p class="tsunami-location">${esc(alert.eventLocation)}</p>` : ''}${alert.noThreat ? '<p class="tsunami-no-threat">Official bulletin states there is no tsunami threat for this earthquake.</p>' : ''}${content ? `<p class="tsunami-copy">${esc(content)}</p>` : ''}${areaHtml ? `<h4>Affected forecast areas</h4><ul class="tsunami-areas">${areaHtml}</ul>` : ''}<h4>Forecast and observations</h4>${renderResourceRows(points)}<p class="tsunami-disclaimer">Forecast arrivals/heights and observed gauge readings are shown separately. Forecasts are not observations.</p>${resourceLink ? `<a class="tsunami-source" href="${esc(resourceLink)}" target="_blank" rel="noreferrer">Open official bulletin details</a>` : ''}</article>`;
  }
  function capPolygonFeatures(alert) {
    return alert.entries.flatMap(item => item.areas.flatMap(area => area.polygons.map(polygon => polygonFeature(polygon, item.level, area.description)).filter(Boolean)));
  }
  function syncNWSActiveAlerts(raw) {
    const data = JSON.parse(raw), features = [], zones = [];
    for (const item of Array.isArray(data.features) ? data.features : []) {
      const properties = item?.properties || {}, event = String(properties.event || properties.headline || '').toLowerCase();
      const level = LEVELS.find(value => new RegExp(`\\b${value}\\b`).test(event));
      if (!level || level === 'information' || /cancel/i.test(String(properties.messageType || ''))) continue;
      const expires = Date.parse(properties.expires || properties.ends || '');
      if (Number.isFinite(expires) && expires <= Date.now()) continue;
      const description = String(properties.areaDesc || properties.headline || `NWS tsunami ${level}`).trim();
      const geometry = item.geometry || properties.geometry;
      if (geometry && ['Polygon', 'MultiPolygon'].includes(geometry.type) && Array.isArray(geometry.coordinates)) {
        features.push({ type: 'Feature', properties: { level, description }, geometry });
      } else {
        const ugc = properties.geocode?.UGC || properties.geocode?.ugc || [];
        const affected = Array.isArray(properties.affectedZones) ? properties.affectedZones.join(' ') : properties.affectedZones || '';
        const codes = parseUGC(`${Array.isArray(ugc) ? ugc.join(' ') : ugc} ${affected}`);
        for (const code of codes) zones.push({ code, level, description });
      }
    }
    activeAlertFeatures = features;
    activeAlertZones = zones;
  }
  function loadZone(code, level, description) {
    const key = `${code}|${level}|${description}`;
    if (zoneCache.has(key) || zoneBusy.has(code)) return;
    zoneBusy.add(code);
    zoneQueue.push({ code, key, level, description });
    pumpZoneQueue();
  }
  function pumpZoneQueue() {
    while (zoneWorkers < 4 && zoneQueue.length) {
      const { code, key, level, description } = zoneQueue.shift();
      zoneWorkers++;
      window.go.main.App.FetchNWSForecastZone(code).then(raw => {
        const result = JSON.parse(raw), geometry = result.geometry || result.features?.[0]?.geometry;
        if (geometry?.type && Array.isArray(geometry.coordinates)) zoneCache.set(key, { type: 'Feature', properties: { level, description: description || result.properties?.name || code, zone: code }, geometry });
      }).catch(() => { /* Foreign/legacy codes without an official NWS polygon remain unshaded. */ }).finally(() => {
        zoneBusy.delete(code); zoneWorkers--; updateMap(); pumpZoneQueue();
      });
    }
  }
  function installMapSource(map) {
    if (mapSourceReady || !map?.isStyleLoaded?.()) return;
    try {
      if (!map.getSource('weq-tsunami-zones')) map.addSource('weq-tsunami-zones', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
      if (!map.getLayer('weq-tsunami-zone-fill')) map.addLayer({ id: 'weq-tsunami-zone-fill', type: 'fill', source: 'weq-tsunami-zones', paint: { 'fill-color': ['match', ['get', 'level'], 'warning', COLORS.warning, 'advisory', COLORS.advisory, 'watch', COLORS.watch, COLORS.information], 'fill-opacity': 0.36 } }, map.getLayer('adm1-lines') ? 'adm1-lines' : undefined);
      if (!map.getLayer('weq-tsunami-zone-line')) map.addLayer({ id: 'weq-tsunami-zone-line', type: 'line', source: 'weq-tsunami-zones', paint: { 'line-color': ['match', ['get', 'level'], 'warning', COLORS.warning, 'advisory', COLORS.advisory, 'watch', COLORS.watch, COLORS.information], 'line-width': ['interpolate', ['linear'], ['zoom'], 1, 1.2, 6, 2.2], 'line-opacity': 0.95 } }, map.getLayer('adm1-lines') ? 'adm1-lines' : undefined);
      if (!map.getSource('weq-tsunami-observations')) map.addSource('weq-tsunami-observations', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
      if (!map.getLayer('weq-tsunami-observation-points')) map.addLayer({ id: 'weq-tsunami-observation-points', type: 'circle', source: 'weq-tsunami-observations', paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 1, 4, 7, 7], 'circle-color': ['match', ['get', 'kind'], 'observed', '#fff2a6', '#72deff'], 'circle-stroke-color': '#15232c', 'circle-stroke-width': 1.5 } });
      if (!map.getSource('weq-tsunami-epicenters')) map.addSource('weq-tsunami-epicenters', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
      if (!map.getLayer('weq-tsunami-epicenter-points')) map.addLayer({ id: 'weq-tsunami-epicenter-points', type: 'circle', source: 'weq-tsunami-epicenters', paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 1, 5, 7, 8], 'circle-color': ['case', ['==', ['get', 'threat'], true], COLORS.threat, ['match', ['get', 'level'], 'warning', COLORS.warning, 'advisory', COLORS.advisory, 'watch', COLORS.watch, COLORS.information]], 'circle-stroke-color': '#fff', 'circle-stroke-width': 2 } });
      mapSourceReady = true;
    } catch (error) { console.warn('Tsunami map layers could not be initialized', error); }
  }
  function updateMap() {
    const map = window.adm1Map;
    if (!map) return;
    if (mapUpdateFrame) cancelAnimationFrame(mapUpdateFrame);
    mapUpdateFrame = requestAnimationFrame(() => applyMapData(map));
  }
  function setAlertAreaFlashPaint(map, visible) {
    if (!map?.getLayer('weq-tsunami-zone-fill') || !map?.getLayer('weq-tsunami-zone-line')) return;
    const activeLevel = ['in', ['get', 'level'], ['literal', ['warning', 'advisory', 'watch']]];
    map.setPaintProperty('weq-tsunami-zone-fill', 'fill-opacity', ['case', activeLevel, visible ? 0.54 : 0.14, 0.36]);
    map.setPaintProperty('weq-tsunami-zone-line', 'line-opacity', ['case', activeLevel, visible ? 1 : 0.24, 0.95]);
  }
  function syncAlertAreaFlash(map, features) {
    const hasActionableArea = features.some(feature => ['warning', 'advisory', 'watch'].includes(feature.properties?.level));
    if (!hasActionableArea) {
      if (activeAreaFlashTimer) clearInterval(activeAreaFlashTimer);
      activeAreaFlashTimer = 0;
      activeAreaFlashOn = true;
      setAlertAreaFlashPaint(map, true);
      return;
    }
    if (activeAreaFlashTimer) return;
    activeAreaFlashOn = true;
    setAlertAreaFlashPaint(map, activeAreaFlashOn);
    activeAreaFlashTimer = setInterval(() => {
      const currentMap = window.adm1Map;
      if (!currentMap) { clearInterval(activeAreaFlashTimer); activeAreaFlashTimer = 0; return; }
      activeAreaFlashOn = !activeAreaFlashOn;
      setAlertAreaFlashPaint(currentMap, activeAreaFlashOn);
    }, 520);
  }
  function applyMapData(map) {
    mapUpdateFrame = 0;
    installMapSource(map);
    if (!mapSourceReady) return;
    const featuresByKey = new Map(), wantedZones = new Set();
    const addFeature = feature => {
      if (!feature?.geometry) return;
      const key = `${feature.properties?.level || ''}|${JSON.stringify(feature.geometry)}`;
      if (!featuresByKey.has(key)) featuresByKey.set(key, feature);
    };
    activeAlertFeatures.forEach(addFeature);
    for (const area of activeAlertZones) {
      const key = `${area.code}|${area.level}|${area.description}`;
      wantedZones.add(key);
      loadZone(area.code, area.level, area.description);
    }
    for (const alert of latest.values()) {
      if (alert.messageType === 'Cancel' || isExpired(alert)) continue;
      const activeItems = alert.entries.filter(item => LEVELS.indexOf(item.level) < LEVELS.indexOf('information'));
      for (const item of activeItems) {
        for (const area of item.areas) for (const polygon of area.polygons) { const feature = polygonFeature(polygon, item.level, area.description); if (feature) addFeature(feature); }
        for (const area of item.areas) for (const code of area.codes) { const key = `${code}|${item.level}|${area.description}`; wantedZones.add(key); loadZone(code, item.level, area.description); }
      }
    }
    for (const key of wantedZones) { const feature = zoneCache.get(key); if (feature) addFeature(feature); }
    const warningFeatures = [...featuresByKey.values()];
    map.getSource('weq-tsunami-zones')?.setData({ type: 'FeatureCollection', features: warningFeatures });
    syncAlertAreaFlash(map, warningFeatures);
    const points = [], epicenters = [];
    for (const alert of latest.values()) if (!isExpired(alert) && alert.messageType !== 'Cancel') for (const point of eventDataCache.get(alert.alertKey)?.points || []) if (Number.isFinite(point.lon) && Number.isFinite(point.lat) && Math.abs(point.lat) <= 90 && Math.abs(point.lon) <= 180) points.push({ type: 'Feature', properties: { kind: point.kind, location: point.location }, geometry: { type: 'Point', coordinates: [point.lon, point.lat] } });
    for (const alert of latest.values()) if (alert.epicenter && !isExpired(alert) && alert.messageType !== 'Cancel') epicenters.push({ type: 'Feature', properties: { threat: alert.internationalThreat, level: alert.level }, geometry: { type: 'Point', coordinates: alert.epicenter } });
    map.getSource('weq-tsunami-observations')?.setData({ type: 'FeatureCollection', features: points });
    map.getSource('weq-tsunami-epicenters')?.setData({ type: 'FeatureCollection', features: epicenters });
    // Keep active warning boundaries above earthquake-intensity fills and other
    // map overlays, while keeping tsunami observations and epicenters visible.
    try {
      map.moveLayer('weq-tsunami-zone-fill');
      map.moveLayer('weq-tsunami-zone-line');
      map.moveLayer('weq-tsunami-observation-points');
      map.moveLayer('weq-tsunami-epicenter-points');
    } catch {}
  }
  function render() {
    container.innerHTML = FEEDS.map(center => {
      const alert = latest.get(center.key);
      if (!alert) return `<article class="tsunami-card tsunami-empty"><header><b>${esc(center.name)}</b><span>CONNECTING</span></header><p>Waiting for official tsunami.gov bulletin data.</p></article>`;
      return renderCard(alert, eventDataCache.get(alert.alertKey)?.points || []);
    }).join('');
    updateMap();
  }
  async function loadEventData(alert, startup) {
    const resource = alert.resources[0];
    const cached = eventDataCache.get(alert.alertKey);
    if (!resource || (cached && Date.now() - cached.fetchedAt < 25_000)) return;
    try {
      const raw = await window.go.main.App.FetchTsunamiEventData(resource), data = JSON.parse(raw), points = extractPoints(data);
      const signature = JSON.stringify(points);
      eventDataCache.set(alert.alertKey, { data, points, fetchedAt: Date.now(), signature });
      measurementAnnouncements(alert, points, startup);
      if (!cached || cached.signature !== signature) render();
    } catch (error) { console.warn(`Tsunami event details unavailable from ${alert.center.key}`, error); }
  }
  async function poll(startup = false) {
    if (polling) return;
    polling = true;
    try { await Promise.all(FEEDS.map(async center => {
      try {
        const xml = await window.go.main.App.FetchFeed(center.url), alert = normalizeAlert(xml, center), previous = latest.get(center.key);
        latest.set(center.key, alert);
        if (!previous || previous.alertKey !== alert.alertKey) speakOnce(alert, startup);
        await loadEventData(alert, startup);
      } catch (error) { console.warn(`${center.key} tsunami CAP unavailable`, error); }
    }));
      try { syncNWSActiveAlerts(await window.go.main.App.FetchActiveNWSTsunamiAlerts()); }
      catch (error) { console.warn('NWS active tsunami warning geometry unavailable', error); }
      render();
    } finally { polling = false; }
  }
  function watchMap() {
    const map = window.adm1Map;
    if (!map) { setTimeout(watchMap, 1000); return; }
    if (map.isStyleLoaded?.()) { installMapSource(map); updateMap(); }
    else map.once('load', () => { installMapSource(map); updateMap(); });
  }
  render(); watchMap(); poll(true);
  setInterval(() => poll(false), 30_000);
})();
