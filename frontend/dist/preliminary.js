(() => {
  const panel = document.querySelector('#preliminary-panel');
  if (!panel) return;

  let closeTimer = 0;
  let countdownTimer = 0;
  let enterTimer = 0;
  let displaySequence = 0;
  const field = id => document.querySelector(id);
  const intensityPresentation = event => {
    const observations = Array.isArray(event.feltObservations)
      ? event.feltObservations.map(report => Number(report?.mmi)).filter(value => Number.isFinite(value) && value > 0)
      : [];
    const csisValues = Array.isArray(event.csisAreaIntensities)
      ? event.csisAreaIntensities.map(area => Number(area?.intensity)).filter(value => Number.isFinite(value) && value > 0)
      : [];
    const source = String(event.source || '').toUpperCase();
    if (source === 'BMKG') {
      const parsed = Number(event.maxIntensity);
      const maximum = Math.max(Number.isFinite(parsed) ? parsed : 0, ...observations);
      return maximum > 0 ? {label:'Max intensity', value:romanIntensity(maximum)} : null;
    }
    if (source === 'CWA') {
      const reported = String(event.maxIntensity ?? '').trim();
      return reported && reported !== '—' ? {label:'Max intensity · CWA', value:reported} : null;
    }
    if (source === 'CENC') {
      const parsed = Number(event.maxIntensity);
      const maximum = Math.max(Number.isFinite(parsed) ? parsed : 0, ...csisValues);
      return maximum > 0 ? {label:'Max intensity · CSIS', value:String(maximum)} : null;
    }
    if (source === 'GEONET') {
      const reported = Number(event.maxIntensity);
      return Number.isFinite(reported) && reported > 0 ? {label:'Reported intensity · GeoNet (MMI)', value:String(reported)} : null;
    }
    if (source.includes('USGS')) {
      const reported = Number(event.maxIntensity);
      return Number.isFinite(reported) && reported > 0
        ? {label:'Max intensity · MMI', value:String(event.maxIntensity)}
        : null;
    }
    return null;
  };
  const updateIntensityField = event => {
    const wrap = field('#preliminary-intensity-wrap');
    if (!wrap) return;
    const presentation = intensityPresentation(event);
    wrap.hidden = !presentation;
    wrap.querySelector('small').textContent = presentation?.label || 'Max intensity';
    field('#preliminary-intensity').textContent = presentation?.value || '—';
    panel.querySelector('.preliminary-stats')?.classList.toggle('with-intensity', Boolean(presentation));
  };
  const dismiss = () => {
    ++displaySequence;
    clearTimeout(closeTimer);
    clearInterval(countdownTimer);
    setVisible(false);
  };
  const setVisible = visible => {
    clearTimeout(enterTimer);
    panel.classList.remove('pgr-enter');
    if (visible) {
      panel.dataset.open = 'false';
      void panel.offsetWidth;
      panel.dataset.open = 'true';
      panel.classList.add('pgr-enter');
      enterTimer = window.setTimeout(() => panel.classList.remove('pgr-enter'), 380);
    } else {
      panel.dataset.open = 'false';
    }
  };
  field('#preliminary-dismiss')?.addEventListener('click', dismiss);
  window.dismissPreliminaryReport = dismiss;

  const displayReceivedEarthquake = event => {
    if (!event || window.isEEWEvent?.(event)) return;
    const sequence = ++displaySequence;
    clearTimeout(closeTimer);
    clearInterval(countdownTimer);
    const date = new Date(event.time);
    const magnitude = Number(event.mag);
    const depth = Number(event.depth);
    field('#preliminary-location').textContent = event.place || 'Unspecified region';
    field('#preliminary-magnitude').textContent = Number.isFinite(magnitude) ? `M${magnitude.toFixed(1)}` : 'Unknown';
    field('#preliminary-depth').textContent = Number.isFinite(depth) ? `${depth.toFixed(1)} km` : 'Unknown';
    field('#preliminary-time').textContent = Number.isNaN(+date) ? (event.time || 'Unknown') : `${date.toLocaleString('en-GB', {timeZone:'UTC',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false})} UTC`;
    field('#preliminary-source').textContent = event.source || 'Unknown';
    field('#preliminary-source-tab').textContent = event.source || 'Source';
    updateIntensityField(event);
    const csisAreas = Array.isArray(event.csisAreaIntensities) ? event.csisAreaIntensities.filter(area => area?.name && Number(area.intensity) > 0) : [];
    field('#preliminary-summary').textContent = event.csisUpdated && Number(event.maxIntensity) > 0
      ? `CSIS maximum-intensity update: ${event.maxIntensity}. ${csisAreas.length ? `Reported areas: ${csisAreas.map(area => `${area.name} ${area.intensity}`).join(', ')}.` : 'No area-level intensity values were supplied in this update.'}`
      : event.isUpdate
      ? `Updated earthquake information: M${Number.isFinite(magnitude) ? magnitude.toFixed(1) : '—'} at ${event.place || 'an unspecified region'}, depth ${Number.isFinite(depth) ? depth.toFixed(1) + ' km' : 'unknown'}. Latest report from ${event.source || 'the reporting agency'}.`
      : `A preliminary M${Number.isFinite(magnitude) ? magnitude.toFixed(1) : '—'} earthquake report was received for ${event.place || 'an unspecified region'}. Details may be revised by ${event.source || 'the reporting agency'}.`;
    field('#preliminary-issued').textContent = `Received ${new Date().toLocaleString('en-GB', {timeZone:'UTC',day:'2-digit',month:'short',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false})} UTC`;
    const expiresAt = Date.now() + 60000;
    field('#preliminary-countdown').textContent = 60;
    panel.dataset.reportKey = `${event.source || ''}|${event.id || ''}|${event.time || ''}|${event.reportHash || ''}|${event.maxIntensity || ''}`;
    setVisible(true);
    countdownTimer = window.setInterval(() => {
      if (sequence !== displaySequence) return clearInterval(countdownTimer);
      const secondsRemaining = Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000));
      field('#preliminary-countdown').textContent = secondsRemaining;
      if (secondsRemaining <= 0) clearInterval(countdownTimer);
    }, 250);
    closeTimer = window.setTimeout(() => {
      if (sequence === displaySequence) setVisible(false);
    }, 60000);
  };

  window.addEventListener('weq-earthquake-received', event => displayReceivedEarthquake(event.detail));
  window.addEventListener('weq-reported-intensity-available', event => {
    const report = event.detail;
    if (!report || !panel.dataset.reportKey) return;
    const [source, id] = panel.dataset.reportKey.split('|');
    if (source !== report.source || id !== report.id) return;
    updateIntensityField(report);
  });
  window.displayReceivedEarthquake = displayReceivedEarthquake;
  if (window.pendingPreliminaryEvent) displayReceivedEarthquake(window.pendingPreliminaryEvent);
})();

// Load the independent CENC early-warning receiver after the map and alert UI exist.
{
  const script = document.createElement('script');
  script.src = 'cenc-eew.js';
  document.body.append(script);
}

// CWA EEW is supplied by the official local receiver when it is installed.
{
  const script = document.createElement('script');
  script.src = 'cwa-eew.js';
  document.body.append(script);
}
