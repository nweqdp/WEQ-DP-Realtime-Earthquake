(() => {
  const tools = document.querySelector('#tools-panel');
  const sourceButton = document.querySelector('#source-settings');
  const button = document.createElement('button');
  button.id = 'cwa-settings';
  button.title = 'CWA OpenData authorization';
  button.innerHTML = '<span>TW</span>CWA authorization';
  sourceButton?.insertAdjacentElement('afterend', button);

  const modal = document.createElement('section');
  modal.className = 'modal';
  modal.id = 'cwa-settings-modal';
  modal.innerHTML = `<div class="modal-card cwa-settings-card">
    <small>TAIWAN CENTRAL WEATHER ADMINISTRATION</small>
    <h2>CWA OpenData authorization</h2>
    <p>Enter your CWA OpenData key to enable official significant and local felt-earthquake reports. The key remains in memory for this session. CWA EEW prefers the official local receiver and uses Wolfx only as a backup.</p>
    <label>Authorization key<input id="cwa-authorization-key" type="password" autocomplete="off" placeholder="CWA-XXXXXXXX-XXXX-XXXX-XXXX-XXXXXXXXXXXX"></label>
    <div class="engine-status" id="cwa-settings-status">Not configured · CWA earthquake reports offline</div>
    <footer><button id="cwa-settings-cancel">Close</button><button id="cwa-settings-save">Validate and enable</button></footer>
  </div>`;
  document.body.append(modal);
  const networkCount = document.querySelector('.network p');
  if (networkCount?.lastChild) networkCount.lastChild.nodeValue = '/10 SOURCES';

  const originalParseAgency = parseAgency;
  const cwaIntensity = value => String(value ?? '').trim()
    .replace(/最大震度|震度|級|级/g, '')
    .replace(/-/g, '弱').replace(/\+/g, '強').replace(/强/g, '強');
  const cwaIntensityRank = value => ({'0':0,'1':1,'2':2,'3':3,'4':4,'5弱':5,'5強':6,'6弱':7,'6強':8,'7':9})[cwaIntensity(value)] ?? -1;
  const asArray = value => Array.isArray(value) ? value : value ? [value] : [];
  const stationIntensityData = item => asArray(item.Intensity?.ShakingArea).flatMap(area => {
    const level = area.AreaIntensity;
    const stations = asArray(area.EqStation ?? area.eqStation);
    if (!stations.length && (area.StationLatitude != null || area.StationLongitude != null)) stations.push(area);
    return stations.map(station => {
      const intensity = cwaIntensity(station.SeismicIntensity ?? station.AreaIntensity ?? level);
      const rank = cwaIntensityRank(intensity);
      const lat = Number(station.StationLatitude ?? station.Latitude);
      const lon = Number(station.StationLongitude ?? station.Longitude);
      if (rank < 0 || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
      return {lat, lon, intensity, rank, stationName: String(station.StationName || ''), stationId: String(station.StationID || '')};
    });
  }).filter(Boolean);
  const spokenCwaIntensity = value => ['1','2','3','4','7'].includes(cwaIntensity(value)) ? `${cwaIntensity(value)}級` : cwaIntensity(value);
  parseAgency = (name, text) => {
    if (name !== 'CWA') return originalParseAgency(name, text);
    const list = JSON.parse(text);
    return (list || []).map((item, index) => {
      const info = item.EarthquakeInfo || {};
      const epicenter = info.Epicenter || {};
      const magnitude = info.EarthquakeMagnitude || {};
      const areas = (item.Intensity?.ShakingArea || [])
        .map(area => ({area, intensity:cwaIntensity(area.AreaIntensity), rank:cwaIntensityRank(area.AreaIntensity)}))
        .filter(entry => entry.rank >= 0).sort((a, b) => b.rank - a.rank);
      const strongest = areas[0];
      const strongestArea = strongest?.area || {};
      const maxIntensityLocations = strongest ? [...new Set(areas.filter(entry => entry.rank === strongest.rank).map(({area}) => [area.CountyName || area.CityName, area.TownName || area.DistrictName].filter(Boolean).join('')).filter(Boolean))] : [];
      const stationIntensities = stationIntensityData(item);
      const observedLocation = [strongestArea.CountyName, strongestArea.TownName || strongestArea.DistrictName]
        .filter(Boolean).join('') || strongestArea.AreaDesc || strongestArea.EqStation?.[0]?.StationName || '';
      const originTime = String(info.OriginTime || 'unknown-time');
      const latitude = Number(epicenter.EpicenterLatitude);
      const longitude = Number(epicenter.EpicenterLongitude);
      const magnitudeValue = Number(magnitude.MagnitudeValue);
      // Local felt reports may reuse EarthquakeNo (often 000). Include stable
      // origin parameters so unrelated historical events never share an ID.
      const stableId = [item.EarthquakeNo || 'local', originTime, latitude.toFixed(4), longitude.toFixed(4), magnitudeValue.toFixed(1)].join('-');
      return {
        id: `CWA-${stableId}`,
        source: name,
        time: originTime,
        lat: latitude,
        lon: longitude,
        depth: Number(info.FocalDepth) || 0,
        mag: magnitudeValue,
        place: epicenter.Location || item.ReportContent || 'Taiwan region',
        maxIntensity: strongest?.intensity || null,
        maxIntensityLocation: observedLocation,
        maxIntensityLocations,
        stationIntensities,
        revision: String(item.ReportNo ?? item.ReportDateTime ?? item.ReportTime ?? item.ReportContent ?? '')
      };
    }).filter(item => item.mag >= 2.5 && Number.isFinite(item.lat) && Number.isFinite(item.lon));
  };

  const originalAnnouncementFor = announcementFor;
  announcementFor = event => {
    if (event.source !== 'CWA') return originalAnnouncementFor(event);
    const time = eventTime(event, 'zh-TW', 'Asia/Taipei', '2-digit');
    const observation = event.maxIntensity
      ? `此次地震觀測到的最大震度為${spokenCwaIntensity(event.maxIntensity)}，地點為${(event.maxIntensityLocations?.length ? event.maxIntensityLocations : [event.maxIntensityLocation || '臺灣地區']).join('、')}。`
      : '';
    return {language:'zh', text:`地震報告。約在臺灣時間${time}，${event.place}發生規模${event.mag.toFixed(1)}地震，震源深度${event.depth.toFixed(1)}公里。${observation}`};
  };

  button.onclick = () => modal.classList.add('open');
  document.querySelector('#cwa-settings-cancel').onclick = () => modal.classList.remove('open');
  document.querySelector('#cwa-settings-save').onclick = async () => {
    const input = document.querySelector('#cwa-authorization-key');
    const status = document.querySelector('#cwa-settings-status');
    const apiKey = input.value.trim();
    if (!apiKey) {
      status.textContent = 'Paste your CWA OpenData authorization key.';
      return;
    }
    status.textContent = 'Validating with CWA OpenData…';
    try {
      await window.go.main.App.ConfigureCWAAuthorization(apiKey);
      input.value = '';
      button.classList.add('active');
      status.textContent = 'CWA authorization active · official earthquake reports enabled';
      // Establish the existing CWA history as a silent baseline. Without this,
      // enabling the key makes old reports look like newly received events.
      suppressNextAlerts = true;
      await refresh();
    } catch (error) {
      status.textContent = `Authorization failed · ${errorText(error)}`;
    }
  };
})();
