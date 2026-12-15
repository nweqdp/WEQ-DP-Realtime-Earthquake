(() => {
  const FEED = 'shakealert://eew';
  const POLL_MS = 5000;
  const RECENT_MS = 180000;
  let busy = false;
  const announced = new Set();
  const updateCounts = new Map();

  const setStatus = (ok, disabled = false) => {
    if (typeof sourceStatus !== 'undefined') {
      sourceStatus.set('ShakeAlert', {ok, disabled});
      window.renderSourceStatus?.();
    }
  };

  async function poll() {
    if (typeof sourceEnabled === 'function' && !sourceEnabled('SHAKEALERT_EEW')) {
      setStatus(false, true);
      announced.clear();
      return;
    }
    if (busy) return;
    busy = true;
    try {
      const payload = JSON.parse(await invoke('fetch_feed', {url: FEED}));
      setStatus(true);
      const now = Date.now();
      const reports = (payload.features || []).map(feature => {
        const p = feature.properties || {};
        const coordinates = feature.geometry?.coordinates || [];
        const sentAt = Number(p.updated || p.time);
        const originMs = Number(p.time);
        const explicitUpdate = Number(p.updateNumber ?? p.updateNum ?? p.reportNum ?? p.update_count);
        return {
          id: String(feature.id || p.code || p.ids || ''),
          sentAt,
          originMs,
          lat: Number(coordinates[1]),
          lon: Number(coordinates[0]),
          depth: Number(coordinates[2]) || 0,
          magnitude: Number(p.mag),
          location: String(p.place || 'United States'),
          updateNumber: Number.isFinite(explicitUpdate) && explicitUpdate > 0 ? Math.floor(explicitUpdate) : null,
          status: String(p.status || '').toLowerCase(),
          revision: String(p.updated || p.time || '')
        };
      }).filter(report => report.id && Number.isFinite(report.sentAt) && now - report.sentAt <= RECENT_MS && now >= report.sentAt - 30000 && Number.isFinite(report.originMs) && Number.isFinite(report.lat) && Number.isFinite(report.lon) && Number.isFinite(report.magnitude) && !['deleted', 'duplicate'].includes(report.status)).sort((a, b) => a.sentAt - b.sentAt);

      for (const report of reports) {
        const key = `${report.id}:${report.revision}`;
        if (announced.has(key)) continue;
        announced.add(key);
        const updateNumber = report.updateNumber || (updateCounts.get(report.id) || 0) + 1;
        updateCounts.set(report.id, Math.max(updateCounts.get(report.id) || 0, updateNumber));
        window.dispatchEvent(new CustomEvent('weq-shakealert-eew', {detail: {
          eventId: report.id,
          reportNum: updateNumber,
          originMs: report.originMs,
          updatedAt: report.sentAt,
          lat: report.lat,
          lon: report.lon,
          depth: report.depth,
          magnitude: report.magnitude,
          location: report.location,
          intensity: 'EEW',
          warning: true
        }}));
        const text = `Earthquake Warning, Update number ${updateNumber}. Earthquake in ${report.location}. Magnitude ${report.magnitude.toFixed(1)}. Hypocenter depth is ${report.depth.toFixed(1)} kilometers.`;
        if (typeof speechQueue !== 'undefined') speechQueue = speechQueue.then(async () => {
          if (window.playGeneralEEWSound) await window.playGeneralEEWSound('shakealertEEW');
          if (typeof voice === 'undefined' || voice) await speakAnnouncement(text, 'en');
        }).catch(() => {});
      }
      while (announced.size > 128) announced.delete(announced.values().next().value);
    } catch {
      setStatus(false);
    } finally {
      busy = false;
    }
  }

  window.addEventListener('weq-source-settings-changed', poll);
  poll();
  window.setInterval(poll, POLL_MS);
})();
