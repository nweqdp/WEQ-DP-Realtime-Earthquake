(() => {
  const modal = document.querySelector('#source-settings-modal');
  const openButton = document.querySelector('#source-settings');
  const grid = document.querySelector('.source-control-grid');
  if (grid && !grid.querySelector('[data-source-control="CWA"]')) {
    grid.insertAdjacentHTML('beforeend', '<label><input type="checkbox" data-source-control="CWA" checked><span><b>CWA</b><small>Taiwan · key required</small></span></label>');
  }
  if (grid && !grid.querySelector('[data-source-control="GeoNet"]')) {
    grid.insertAdjacentHTML('beforeend', '<label><input type="checkbox" data-source-control="GeoNet" checked><span><b>GeoNet</b><small>New Zealand earthquake catalog and MMI</small></span></label>');
  }
  if (grid && !grid.querySelector('[data-source-control="SHAKEALERT_EEW"]')) {
    grid.insertAdjacentHTML('beforeend', '<label><input type="checkbox" data-source-control="SHAKEALERT_EEW" checked><span><b>ShakeAlert EEW</b><small>USGS recent alert messages · California, Oregon, Washington</small></span></label>');
  }
  if (grid && !grid.querySelector('[data-source-control="MANGXU"]')) {
    grid.insertAdjacentHTML('beforeend', '<label><input type="checkbox" data-source-control="MANGXU"><span><b>Mangxu Project API</b><small>Unofficial · private use only</small></span></label>');
  }
  if (grid && !grid.querySelector('[data-source-control="SC_EEW"]')) {
    grid.insertAdjacentHTML('beforeend', '<label><input type="checkbox" data-source-control="SC_EEW" checked><span><b>Sichuan EEW</b><small>Wolfx WebSocket</small></span></label><label><input type="checkbox" data-source-control="CQ_EEW" checked><span><b>Chongqing EEW</b><small>Wolfx WebSocket</small></span></label><label><input type="checkbox" data-source-control="FJ_EEW" checked><span><b>Fujian EEW</b><small>Wolfx WebSocket</small></span></label>');
  }
  const agencyOptions = [
    ['cea', 'CEA · China EEW'], ['cea_pr', 'CEA province EEW'], ['cwa_eew', 'CWA EEW'],
    ['sa_eew', 'ShakeAlert · Mangxu relay'], ['ceic', 'CEIC · China catalog'], ['usgs', 'USGS'],
    ['emsc', 'EMSC'], ['bmkg', 'BMKG'], ['geonet', 'GeoNet'], ['ingv', 'INGV'],
    ['gfz', 'GFZ'], ['cwa', 'CWA catalog'], ['hko', 'HKO'], ['kma', 'KMA'],
    ['nrcan', 'NRCan'], ['bcsf', 'BCSF'], ['usp', 'USP'], ['mmd', 'MMD']
  ];
  let agencyPanel = document.querySelector('#mangxu-agencies');
  if (grid && !agencyPanel) {
    grid.insertAdjacentHTML('afterend', '<details class="mangxu-agencies" id="mangxu-agencies"><summary>Mangxu included agencies <small>JMA excluded</small></summary><p>Choose which Mangxu channels contribute reports. This unofficial feed must not be used for emergency decisions or public rebroadcast.</p><div class="mangxu-agency-grid"></div></details>');
    agencyPanel = document.querySelector('#mangxu-agencies');
    agencyPanel.querySelector('.mangxu-agency-grid').innerHTML = agencyOptions.map(([id, label]) => `<label><input type="checkbox" data-mangxu-agency="${id}" checked><span>${label}</span></label>`).join('');
  }
  const controls = [...document.querySelectorAll('[data-source-control]')];
  const agencyControls = [...document.querySelectorAll('[data-mangxu-agency]')];
  const status = document.querySelector('#source-settings-status');

  const updateStatus = () => {
    const enabled = controls.filter(control => control.checked).length;
    controls.forEach(control => control.closest('label').classList.toggle('disabled', !control.checked));
    status.textContent = `${enabled} of ${controls.length} sources enabled`;
    const activeAgencies = agencyControls.filter(control => control.checked).length;
    agencyPanel?.querySelector('summary small')?.replaceChildren(document.createTextNode(`${activeAgencies} agencies selected · JMA excluded`));
    agencyPanel?.classList.toggle('disabled', !document.querySelector('[data-source-control="MANGXU"]')?.checked);
    agencyControls.forEach(control => control.closest('label').classList.toggle('disabled', !control.checked));
  };

  const load = () => {
    const settings = window.getSourceSettings();
    controls.forEach(control => { control.checked = settings[control.dataset.sourceControl] !== false; });
    agencyControls.forEach(control => { control.checked = settings[`MANGXU_${control.dataset.mangxuAgency.toUpperCase()}`] !== false; });
    updateStatus();
  };

  openButton.onclick = () => {
    load();
    modal.classList.add('open');
  };
  document.querySelector('#source-settings-cancel').onclick = () => modal.classList.remove('open');
  document.querySelector('#source-settings-all').onclick = () => {
    controls.forEach(control => { control.checked = true; });
    agencyControls.forEach(control => { control.checked = true; });
    updateStatus();
  };
  controls.forEach(control => control.onchange = updateStatus);
  agencyControls.forEach(control => control.onchange = updateStatus);
  document.querySelector('#source-settings-save').onclick = async () => {
    const settings = Object.fromEntries(controls.map(control => [control.dataset.sourceControl, control.checked]));
    agencyControls.forEach(control => { settings[`MANGXU_${control.dataset.mangxuAgency.toUpperCase()}`] = control.checked; });
    status.textContent = 'Applying source selection…';
    await window.applySourceSettings(settings);
    modal.classList.remove('open');
  };
})();
