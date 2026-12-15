(() => {
  let context = null;
  const settingsKey = 'weq-dp-magnitude-audio';
  const defaults = {enabled:true, low:true, medium:true, high:true, cencLow:true, cencHigh:true, cwaForecast:true, cwaWarning:true};
  let settings = {...defaults};
  try { settings = {...defaults, ...JSON.parse(localStorage.getItem(settingsKey) || '{}')}; } catch {}
  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  const patterns = {
    low: {wave:'sine', gain:.22, notes:[{frequency:660,at:0,duration:.13},{frequency:880,at:.21,duration:.16}]},
    medium: {wave:'triangle', gain:.27, notes:[{frequency:520,at:0,duration:.18},{frequency:700,at:.24,duration:.18},{frequency:920,at:.48,duration:.28}]},
    high: {wave:'square', gain:.2, notes:[{frequency:940,at:0,duration:.2},{frequency:620,at:.24,duration:.2},{frequency:940,at:.48,duration:.2},{frequency:620,at:.72,duration:.2},{frequency:1040,at:.96,duration:.34}]},
    cencLow: {wave:'triangle', gain:.25, notes:[{frequency:740,at:0,duration:.14},{frequency:980,at:.18,duration:.18},{frequency:740,at:.42,duration:.14},{frequency:980,at:.60,duration:.24}]},
    cencHigh: {wave:'square', gain:.22, notes:[{frequency:1040,at:0,duration:.17},{frequency:760,at:.20,duration:.17},{frequency:1040,at:.40,duration:.17},{frequency:760,at:.60,duration:.17},{frequency:1180,at:.82,duration:.34}]},
    cwaForecast: {wave:'triangle', gain:.24, notes:[{frequency:660,at:0,duration:.15},{frequency:880,at:.19,duration:.18},{frequency:660,at:.43,duration:.15},{frequency:880,at:.62,duration:.25}]},
    cwaWarning: {wave:'square', gain:.22, notes:[{frequency:1120,at:0,duration:.18},{frequency:780,at:.21,duration:.18},{frequency:1120,at:.42,duration:.18},{frequency:780,at:.63,duration:.18},{frequency:1240,at:.86,duration:.36}]}
  };

  const getContext = async () => {
    if (!AudioContextClass) throw new Error('Magnitude audio is unavailable on this WebView');
    if (!context) context = new AudioContextClass();
    if (context.state === 'suspended') await context.resume();
    return context;
  };

  const bandFor = magnitude => magnitude >= 7 ? 'high' : magnitude >= 5 ? 'medium' : 'low';
  const playCustom = async band => {
    return invoke('magnitude_audio', {band});
  };
  const playPattern = async band => {
    const audioContext = await getContext();
    const pattern = patterns[band];
    const start = audioContext.currentTime + .025;
    for (const note of pattern.notes) {
      const oscillator = audioContext.createOscillator();
      const envelope = audioContext.createGain();
      oscillator.type = pattern.wave;
      oscillator.frequency.setValueAtTime(note.frequency, start + note.at);
      envelope.gain.setValueAtTime(.0001, start + note.at);
      envelope.gain.exponentialRampToValueAtTime(pattern.gain, start + note.at + .018);
      envelope.gain.exponentialRampToValueAtTime(.0001, start + note.at + note.duration);
      oscillator.connect(envelope).connect(audioContext.destination);
      oscillator.start(start + note.at);
      oscillator.stop(start + note.at + note.duration + .02);
    }
    const duration = Math.max(...pattern.notes.map(note => note.at + note.duration)) + .1;
    await new Promise(resolve => setTimeout(resolve, duration * 1000));
  };

  window.unlockMagnitudeAudio = () => getContext().catch(() => {});
  window.playMagnitudeAlert = async magnitude => {
    const band = bandFor(Number(magnitude));
    if (!settings.enabled || !settings[band]) return 'sound disabled';
    try {
      return await playCustom(band);
    } catch {
      await playPattern(band);
      return 'generated fallback';
    }
  };

  const heardKey = 'weq-dp-current-earthquake-sounds';
  let heard = new Set();
  try { heard = new Set(JSON.parse(localStorage.getItem(heardKey) || '[]')); } catch {}
  window.playCurrentMagnitudeAlert = async event => {
    if (!event || !Number.isFinite(Number(event.mag))) return 'invalid earthquake magnitude';
    const signature = `${event.id}|${typeof eventSignature === 'function' ? eventSignature(event) : `${event.time}|${event.mag}|${event.place}`}`;
    if (heard.has(signature)) return 'already played for this report';
    const result = await window.playMagnitudeAlert(Number(event.mag));
    if (result !== 'sound disabled') {
      heard.add(signature);
      while (heard.size > 200) heard.delete(heard.values().next().value);
      try { localStorage.setItem(heardKey, JSON.stringify([...heard])); } catch {}
    }
    return result;
  };

  window.playCencEewAlert = async intensity => {
    const value = Number(intensity);
    if (!Number.isFinite(value) || value < 1) return 'invalid CENC intensity';
    const band = value >= 7 ? 'cencHigh' : 'cencLow';
    if (!settings.enabled || !settings[band]) return 'sound disabled';
    try {
      return await playCustom(band);
    } catch {
      await playPattern(band);
      return 'generated fallback';
    }
  };

  const cwaIntensityRank = intensity => {
    const value = String(intensity ?? '').trim().replace(/震度|級|级/g, '').replace(/-/g, '弱').replace(/\+/g, '強').replace(/强/g, '強');
    const ranks = {'0':0,'1':1,'2':2,'3':3,'4':4,'5弱':5,'5強':6,'6弱':7,'6強':8,'7':9};
    return ranks[value] ?? Number(value);
  };
  window.playCwaEewAlert = async intensity => {
    const rank = cwaIntensityRank(intensity);
    if (!Number.isFinite(rank) || rank < 1) return 'invalid CWA intensity';
    const band = rank >= 5 ? 'cwaWarning' : 'cwaForecast';
    if (!settings.enabled || !settings[band]) return 'sound disabled';
    try {
      return await playCustom(band);
    } catch {
      await playPattern(band);
      return 'generated fallback';
    }
  };

  const modal = document.querySelector('#magnitude-audio-modal');
  modal.querySelector('.magnitude-audio-grid').insertAdjacentHTML('beforeend', `<div class="cenc-low"><span><b>CENC EEW · CSIS 1–6</b><small>China early-warning intensity WAV</small></span><div class="magnitude-audio-actions"><label><input type="checkbox" data-magnitude-band="cencLow" checked> On</label><button data-cenc-eew-test="4">Test</button></div></div><div class="cenc-high"><span><b>CENC EEW · CSIS 7–12</b><small>Severe China early-warning intensity WAV</small></span><div class="magnitude-audio-actions"><label><input type="checkbox" data-magnitude-band="cencHigh" checked> On</label><button data-cenc-eew-test="8">Test</button></div></div><div class="cwa-forecast"><span><b>CWA EEW Forecast · 1–4</b><small>Taiwan forecast alert WAV</small></span><div class="magnitude-audio-actions"><label><input type="checkbox" data-magnitude-band="cwaForecast" checked> On</label><button data-cwa-eew-test="4">Test</button></div></div><div class="cwa-warning"><span><b>CWA EEW Warning · 5弱–7</b><small>Taiwan strong-shaking warning WAV</small></span><div class="magnitude-audio-actions"><label><input type="checkbox" data-magnitude-band="cwaWarning" checked> On</label><button data-cwa-eew-test="5弱">Test</button></div></div>`);
  const status = document.querySelector('#magnitude-audio-status');
  const master = document.querySelector('#magnitude-audio-enabled');
  const bandControls = [...document.querySelectorAll('[data-magnitude-band]')];
  const saveSettings = () => {
    try { localStorage.setItem(settingsKey, JSON.stringify(settings)); } catch {}
  };
  const syncControls = () => {
    master.checked = settings.enabled;
    bandControls.forEach(control => {
      const band = control.dataset.magnitudeBand;
      control.checked = settings[band];
      const row = control.closest('.magnitude-audio-grid>div');
      row.classList.toggle('disabled', !settings.enabled || !settings[band]);
      row.querySelector('[data-magnitude-test],[data-cenc-eew-test],[data-cwa-eew-test]').disabled = !settings.enabled || !settings[band];
    });
    status.textContent = settings.enabled
      ? 'Magnitude WAV alerts enabled · Windows default output'
      : 'Magnitude WAV alerts disabled · TTS remains available';
  };
  master.onchange = () => {
    settings.enabled = master.checked;
    saveSettings();
    syncControls();
  };
  bandControls.forEach(control => control.onchange = () => {
    settings[control.dataset.magnitudeBand] = control.checked;
    saveSettings();
    syncControls();
  });
  syncControls();
  document.querySelector('#magnitude-audio').onclick = () => modal.classList.add('open');
  document.querySelector('#magnitude-audio-close').onclick = () => modal.classList.remove('open');
  document.querySelectorAll('[data-magnitude-test]').forEach(button => button.onclick = async () => {
    const magnitude = Number(button.dataset.magnitudeTest);
    status.textContent = `Testing M${magnitude.toFixed(1)} alert…`;
    button.disabled = true;
    try {
      const mode = await window.playMagnitudeAlert(magnitude);
      status.textContent = `M${magnitude.toFixed(1)} alert complete · ${mode} · Windows default output`;
    } catch (error) {
      status.textContent = `Audio test failed · ${errorText(error)}`;
    } finally {
      syncControls();
    }
  });
  document.querySelectorAll('[data-cenc-eew-test]').forEach(button => button.onclick = async () => {
    const intensity = Number(button.dataset.cencEewTest);
    status.textContent = `Testing CENC EEW intensity ${intensity} alert…`;
    button.disabled = true;
    try {
      const mode = await window.playCencEewAlert(intensity);
      status.textContent = `CENC EEW intensity ${intensity} alert complete · ${mode} · Windows default output`;
    } catch (error) {
      status.textContent = `CENC EEW audio test failed · ${errorText(error)}`;
    } finally {
      syncControls();
    }
  });
  document.querySelectorAll('[data-cwa-eew-test]').forEach(button => button.onclick = async () => {
    const intensity = button.dataset.cwaEewTest;
    status.textContent = `Testing CWA EEW intensity ${intensity} alert…`;
    button.disabled = true;
    try {
      const mode = await window.playCwaEewAlert(intensity);
      status.textContent = `CWA EEW intensity ${intensity} alert complete · ${mode} · Windows default output`;
    } catch (error) {
      status.textContent = `CWA EEW audio test failed · ${errorText(error)}`;
    } finally {
      syncControls();
    }
  });
})();
