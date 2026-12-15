(() => {
  const originalParseAgency = parseAgency;
  const originalIsEEWEvent = window.isEEWEvent;
  const lastReportByAgency = new Map();
  const eewChannel = row => {
    // Mangxu can identify a record in one field (for example `agency: CWA`) and
    // put its product/channel in another (`source: CWA-EEW`). Check every
    // metadata value; choosing the first non-empty field silently lost EEW.
    const values = [];
    const collect = (value, depth = 0) => {
      if (depth > 3 || value == null) return;
      if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
        values.push(String(value));
      } else if (Array.isArray(value)) {
        value.forEach(item => collect(item, depth + 1));
      } else if (typeof value === 'object') {
        Object.entries(value).forEach(([key, item]) => {
          values.push(key);
          collect(item, depth + 1);
        });
      }
    };
    collect(row);
    const context = values.join(' ').toUpperCase().replace(/[_–—]/g, '-');
    if (/(?:CEA-PR|CEA\s+PR)(?:\s|-)*(?:EEW|WARNING)|^CEA-PR\b/.test(context)) return {id:'cea_pr', label:'CEA province EEW'};
    if (/(?:^|\b)CEA(?:\b|\s+EEW)|CEA[- ]EEW/.test(context)) return {id:'cea', label:'CEA EEW'};
    if (/(?:^|\b)CWA(?:-?\s*)EEW\b/.test(context)) return {id:'cwa_eew', label:'CWA-EEW'};
    if (/(?:SHAKEALERT|(?:^|\b)SA[- ]?EEW\b)/.test(context)) return {id:'sa_eew', label:'ShakeAlert EEW'};
    return null;
  };
  window.isMangxuEEWRecord = row => Boolean(eewChannel(row));
  window.isEEWEvent = event => window.isMangxuEEWRecord(event) || Boolean(originalIsEEWEvent?.(event));
  const parseUTC = value => {
    const text = String(value || '').trim().replace(' ', 'T');
    if (!text) return new Date(NaN);
    return new Date(/[zZ]|[+-]\d{2}:?\d{2}$/.test(text) ? text : `${text}Z`);
  };
  const eventTime = row => {
    const utc = String(row?.time_utc || row?.origin_time || row?.originTime || '').trim();
    if (utc) {
      const parsed = parseUTC(utc);
      if (!Number.isNaN(+parsed)) return parsed;
    }
    const timestamp = Number(row?.timestamp);
    if (Number.isFinite(timestamp) && timestamp > 0) {
      const milliseconds = timestamp < 1e12 ? timestamp * 1000 : timestamp;
      return new Date(milliseconds);
    }
    return new Date();
  };
  const parseReportTime = value => {
    if (value == null || value === '') return NaN;
    const numeric = Number(value);
    const date = Number.isFinite(numeric) && numeric > 0
      ? new Date(numeric < 1e12 ? numeric * 1000 : numeric)
      : parseUTC(value);
    return Number.isNaN(+date) ? NaN : +date;
  };
  const reportFreshness = row => {
    for (const field of ['updated_at', 'updatedAt', 'report_time', 'reportTime', 'issued_at', 'issuedAt']) {
      const value = row?.[field];
      if (value == null || value === '') continue;
      const time = parseReportTime(value);
      if (Number.isFinite(time)) return time;
    }
    for (const field of ['origin_time', 'originTime', 'time_utc', 'timestamp']) {
      const time = parseReportTime(row?.[field]);
      if (Number.isFinite(time)) return time;
    }
    return NaN;
  };
  const intensityRank = value => {
    const numeric = Number(value);
    if (Number.isFinite(numeric) && numeric > 0) return Math.round(numeric);
    if (typeof romanValue === 'function') return romanValue(String(value || ''));
    return 0;
  };
  const publishEEW = (row, channel) => {
    if (sourceSettings[mangxuSettingKey(channel.id)] === false) return;
    const lat = Number(row.latitude ?? row.lat);
    const lon = Number(row.longitude ?? row.lon ?? row.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
    const magnitude = Number(row.magnitude ?? row.mag);
    const depth = Number(row.depth_km ?? row.depth) || 0;
    const rawIntensity = row.intensity ?? row.max_intensity ?? row.maxIntensity ?? row.mmi ?? row.rank;
    const estimate = Number.isFinite(magnitude)
      ? Math.max(1, Math.min(11, Math.round(1.5 * magnitude + 1.5 - 1.5 * Math.log10(Math.max(1, depth) + 5))))
      : 0;
    const rank = intensityRank(rawIntensity) || estimate;
    const origin = eventTime(row);
    const now = Date.now();
    const freshness = reportFreshness(row);
    if (!Number.isFinite(freshness) || now - freshness > 3 * 60 * 1000 || freshness - now > 2 * 60 * 1000) return;
    const id = String(row.id ?? row.event_id ?? row.eventId ?? row.event ?? `${channel.id}-${origin.toISOString()}`);
    const report = String(row.report_num ?? row.reportNum ?? row.report_no ?? row.reportNo ?? row.report ?? row.sequence ?? '1');
    const intensity = rawIntensity == null || rawIntensity === '' ? (rank ? String(rank) : 'Unknown') : String(rawIntensity);
    const location = String(row.location ?? row.region ?? row.place ?? channel.label);
    const key = [id, report, intensity, magnitude, depth, location, lat, lon].join('|');
    const reportKey = `${channel.id}|${id}`;
    if (lastReportByAgency.get(reportKey) === key) return;
    lastReportByAgency.set(reportKey, key);
    const detail = {
      source: `MANGXU · ${channel.label}`,
      agency: channel.label,
      id,
      reportNum: report,
      location,
      lat,
      lon,
      magnitude,
      depth,
      intensity,
      rank,
      updatedAt: freshness,
      warning: channel.id === 'cwa_eew' && rank >= 5,
      originTime: origin.toISOString()
    };
    window.showEewTab?.(detail);
    if (typeof speechQueue !== 'undefined' && window.playGeneralEEWSound) speechQueue = speechQueue.then(() => window.playGeneralEEWSound('mangxuEEW')).catch(() => {});
    if (typeof window.animateCamera === 'function') window.animateCamera(lon, lat, 6);
  };

  const pendingRows = window.pendingMangxuEEWRows || [];
  window.pendingMangxuEEWRows = [];
  pendingRows.forEach(row => { const channel = eewChannel(row); if (channel) publishEEW(row, channel); });

  parseAgency = window.parseAgency = (name, text) => {
    if (name !== 'MANGXU') return originalParseAgency(name, text);
    let rows;
    try { rows = JSON.parse(text); } catch { return originalParseAgency(name, text); }
    if (!Array.isArray(rows)) return originalParseAgency(name, text);
    const earthquakes = [];
    for (const row of rows) {
      const channel = eewChannel(row);
      if (channel) publishEEW(row, channel);
      else earthquakes.push(row);
    }
    return originalParseAgency(name, JSON.stringify(earthquakes));
  };
})();
