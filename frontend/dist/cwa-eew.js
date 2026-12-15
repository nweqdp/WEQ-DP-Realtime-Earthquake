(() => {
  const POLL_MS = 1000;
  const FRESH_MS = 3 * 60 * 1000;
  let lastKey = '';
  let polling = false;

  const clean = value => String(value ?? '').trim();
  const normalIntensity = value => clean(value)
    .replace(/最大震度|預估震度|预估震度|震度|級|级/g, '')
    .replace(/-/g, '弱').replace(/\+/g, '強').replace(/强/g, '強');
  const intensityRank = value => {
    const normalized = normalIntensity(value);
    return ({'0':0,'1':1,'2':2,'3':3,'4':4,'5弱':5,'5強':6,'6弱':7,'6強':8,'7':9})[normalized] ?? Number(normalized);
  };
  const spokenIntensity = value => ({
    '1':'一級','2':'二級','3':'三級','4':'四級','5弱':'五弱','5強':'五強',
    '6弱':'六弱','6強':'六強','7':'七級'
  })[normalIntensity(value)] || `${normalIntensity(value)}級`;

  const elements = document => [...document.getElementsByTagName('*')];
  const names = element => [element.localName, element.nodeName].map(value => clean(value).split(':').pop().toLowerCase());
  const valuesFor = (document, aliases) => {
    const wanted = new Set(aliases.map(value => value.toLowerCase()));
    const values = [];
    for (const element of elements(document)) {
      if (names(element).some(name => wanted.has(name))) {
        const value = clean(element.textContent);
        if (value) values.push(value);
      }
      for (const attribute of [...element.attributes]) {
        if (wanted.has(attribute.localName.toLowerCase()) || wanted.has(attribute.name.split(':').pop().toLowerCase())) {
          const value = clean(attribute.value);
          if (value) values.push(value);
        }
      }
    }
    return values;
  };
  const first = (document, aliases) => valuesFor(document, aliases)[0] || '';

  const parseTaipeiTime = value => {
    const text = clean(value).replaceAll('/', '-').replace(' ', 'T');
    if (!text) return NaN;
    return Date.parse(/[zZ]$|[+-]\d\d:?\d\d$/.test(text) ? text : `${text}+08:00`);
  };
  const numericValue = value => {
    const match = clean(value).match(/[-+]?\d+(?:\.\d+)?/);
    return match ? Number(match[0]) : NaN;
  };

  const parse = xml => {
    const document = new DOMParser().parseFromString(xml, 'application/xml');
    if (document.querySelector('parsererror')) throw new Error('invalid CWA EEW XML');
    const intensityValues = valuesFor(document, [
      'estimatedIntensity','estimateIntensity','maxIntensity','maximumIntensity',
      'localIntensity','forecastIntensity','intensity','areaIntensity'
    ]).map(value => ({value: normalIntensity(value), rank: intensityRank(value)}))
      .filter(item => Number.isFinite(item.rank) && item.rank >= 1 && item.rank <= 9)
      .sort((a, b) => b.rank - a.rank);
    if (!intensityValues.length) return null;

    const county = first(document, ['countyName','county','cityName','city','areaName','areaDesc']);
    const district = first(document, ['townName','townshipName','districtName','township','district','town']);
    const location = clean(`${county}${district}`) || first(document, ['location','locationName','epicenterName','hypocenter']);
    const sentText = first(document, ['sent','issueTime','reportTime','updateTime']);
    const originText = first(document, ['originTime','earthquakeTime']);
    const sentMs = parseTaipeiTime(sentText || originText);
    const lat = numericValue(first(document, ['epicenterLatitude','latitude','lat']));
    const lon = numericValue(first(document, ['epicenterLongitude','longitude','lon','lng']));
    const magnitude = numericValue(first(document, ['magnitudeValue','magnitude','mag']));
    const depth = numericValue(first(document, ['focalDepth','hypocenterDepth','depth']));
    return {
      id: first(document, ['identifier','eventId','earthquakeNo','reportIdentifier']),
      report: first(document, ['msgNo','reportNo','serialNo','number']) || '1',
      sentText,
      sentMs,
      originText,
      county,
      district,
      location: location || '臺灣地區',
      intensity: intensityValues[0].value,
      rank: intensityValues[0].rank,
      magnitude,
      depth,
      lat,
      lon,
      relay: 'Official receiver'
    };
  };

  const parseWolfx = raw => {
    const item = raw?.data && typeof raw.data === 'object' ? raw.data : raw;
    const intensity = normalIntensity(item?.MaxIntensity ?? item?.maxIntensity);
    const rank = intensityRank(intensity);
    const sentText = clean(item?.ReportTime ?? item?.reportTime);
    if (!clean(item?.ID ?? item?.EventID) || !Number.isFinite(rank) || rank < 1) return null;
    return {
      id: clean(item.ID ?? item.EventID),
      report: clean(item.ReportNum ?? item.reportNum ?? '1'),
      sentText,
      sentMs: parseTaipeiTime(sentText || item.OriginTime),
      originText: clean(item.OriginTime),
      county: '',
      district: '',
      location: clean(item.HypoCenter ?? item.hypocenter) || '臺灣地區',
      intensity,
      rank,
      magnitude: Number(item.Magnitude ?? item.Magunitude),
      depth: Number(item.Depth) || 0,
      lat: Number(item.Latitude),
      lon: Number(item.Longitude),
      relay: 'Wolfx backup'
    };
  };

  const announce = report => {
    if (!report || report.rank < 1) return;
    const place = clean(`${report.county || ''}${report.district || ''}`) || report.location || '臺灣地區';
    const intensity = spokenIntensity(report.intensity);
    const warning = report.rank >= 5;
    const text = warning
      ? `地震警報，請慎防強烈搖晃！${place}發生地震，預估最大震度為${intensity}。`
      : `地震速報。${place}發生地震，預估最大震度為${intensity}。`;
    const task = async () => {
      if (window.playCwaEewAlert) await window.playCwaEewAlert(report.intensity);
      if (typeof voice === 'undefined' || voice) await speakAnnouncement(text, 'zh');
    };
    if (typeof speechQueue !== 'undefined') speechQueue = speechQueue.then(task).catch(() => {});
    else task().catch(() => {});
    window.dispatchEvent(new CustomEvent('weq-cwa-eew', {detail: {...report, warning, text}}));
  };

  const receive = report => {
    const normalized = {...report};
    normalized.intensity = normalIntensity(report.intensity);
    normalized.rank = Number.isFinite(Number(report.rank)) ? Number(report.rank) : intensityRank(normalized.intensity);
    const key = [report.id, report.report, report.sentText, normalized.intensity, report.county, report.district].join('|');
    if (!key.replaceAll('|', '') || key === lastKey) return false;
    lastKey = key;
    announce(normalized);
    return true;
  };

  const poll = async () => {
    if (polling || !window.go?.main?.App?.FetchLatestCWAEEW) return;
    if (typeof sourceEnabled === 'function' && !sourceEnabled('CWA')) return;
    polling = true;
    try {
      let report = null;
      try {
        report = parse(await window.go.main.App.FetchLatestCWAEEW());
        const age = report ? Date.now() - report.sentMs : NaN;
        if (!Number.isFinite(age) || age < -30000 || age > FRESH_MS) report = null;
      } catch {}
      if (!report) {
        report = parseWolfx(JSON.parse(await invoke('fetch_feed', {url:'https://api.wolfx.jp/cwa_eew.json'})));
        const age = report ? Date.now() - report.sentMs : NaN;
        if (!Number.isFinite(age) || age < -30000 || age > FRESH_MS) report = null;
      }
      if (!report) return;
      receive(report);
    } catch {
      // Both the official receiver and Wolfx backup are currently unavailable.
    } finally {
      polling = false;
    }
  };

  window.receiveCwaEew = receive;
  window.parseCwaEewXml = parse;
  window.parseWolfxCwaEew = parseWolfx;
  poll();
  setInterval(poll, POLL_MS);
})();
