(() => {
  'use strict';
  const menu = document.querySelector('#tools-panel');
  if (!menu) return;

  const button = document.createElement('button');
  button.type = 'button';
  button.innerHTML = '<span>◎</span> Earthquake simulator';
  menu.append(button);

  const panel = document.createElement('section');
  panel.className = 'sim-panel';
  panel.hidden = true;
  panel.setAttribute('aria-label', 'Earthquake simulator');
  panel.innerHTML =
    '<header><div><small>OFFLINE PREVIEW</small><h2>Earthquake simulator</h2></div><button type="button" data-sim-close aria-label="Close simulator">×</button></header>' +
    '<p>Choose an epicenter on the map, then set the magnitude and depth. Simulated events stay out of the live feed.</p>' +
    '<button type="button" class="sim-pick">Choose location on map</button>' +
    '<div class="sim-fields"><label>Latitude<input name="latitude" type="number" min="-85" max="85" step="any"></label>' +
    '<label>Longitude<input name="longitude" type="number" min="-180" max="180" step="any"></label>' +
    '<label>Magnitude<input name="magnitude" type="number" min="0" max="10" step="0.1" value="6.0"></label>' +
    '<label>Depth (km)<input name="depth" type="number" min="0" max="700" step="0.1" value="10"></label></div>' +
    '<div class="sim-fields"><label>Location name (optional)<input name="locationName" type="text" maxlength="100" placeholder="Coordinates if blank"></label>' +
    '<label>Report number<input name="reportNumber" type="number" min="1" max="9999" step="1" value="1"></label></div>' +
    '<div class="sim-fields sim-eew-fields"><label>Intensity scale<select name="scale"><option value="csis">CSIS</option><option value="mmi">Mercalli (MMI)</option><option value="jma">JMA</option><option value="cwa">CWA</option></select></label>' +
    '<label>Maximum intensity<select name="intensity"></select></label></div>' +
    '<p class="sim-alert-type" role="status"></p>' +
    '<label class="sim-sound-toggle"><input name="sound" type="checkbox" checked> Play simulated EEW sound</label>' +
    '<details class="sim-sounds"><summary>Custom simulation sounds</summary>' +
    '<div class="sim-sound-row" data-sim-sound="simForecast"><b>EEW Forecast</b><small>Bundled sound</small><div><button type="button" data-pick>Choose WAV</button><button type="button" data-test>Test</button><button type="button" data-default>Default</button></div><input type="file" accept=".wav,audio/wav" hidden></div>' +
    '<div class="sim-sound-row" data-sim-sound="simWarning"><b>EEW Warning</b><small>Bundled sound</small><div><button type="button" data-pick>Choose WAV</button><button type="button" data-test>Test</button><button type="button" data-default>Default</button></div><input type="file" accept=".wav,audio/wav" hidden></div>' +
    '<small class="sim-note">These sounds apply only to simulations.</small></details>' +
    '<div class="sim-actions"><button type="button" data-sim-start>Start simulation</button><button type="button" data-sim-stop disabled>Stop</button></div>' +
    '<p class="sim-status" role="status" aria-live="polite">Ready</p>' +
    '<small class="sim-note">P/S fronts use simplified 6.0 / 3.5 km/s speeds. No live alerts or speech are generated.</small>';
  document.body.append(panel);
  const find = selector => panel.querySelector(selector);
  const field = name => find('[name="' + name + '"]');
  const status = text => { find('.sim-status').textContent = text; };
  const roman = ['','I','II','III','IV','V','VI','VII','VIII','IX','X','XI','XII'];
  function intensityChoices(scale) {
    if (scale === 'csis' || scale === 'mmi') return Array.from({length:12}, (_, i) => ({value:String(i+1), label:roman[i+1], warning:i+1>=7}));
    return ['1','2','3','4','5-','5+','6-','6+','7'].map(value => ({
      value, label:scale === 'jma' ? value.replace('-',' lower').replace('+',' upper') : value.replace('-','弱').replace('+','強'),
      warning:Number(value[0])>=5
    }));
  }
  function updateAlertType() {
    const scale=field('scale').value, choice=intensityChoices(scale).find(item=>item.value===field('intensity').value);
    const warning=Boolean(choice?.warning);
    find('.sim-alert-type').textContent='SIMULATED EEW '+(warning?'WARNING':'FORECAST')+' · '+(choice?.label||'—');
    find('.sim-alert-type').classList.toggle('warning',warning);
    return {scale,warning,intensity:choice?.value||'',label:choice?.label||'—'};
  }
  function refreshIntensity() {
    const scale=field('scale').value, select=field('intensity');
    select.replaceChildren(...intensityChoices(scale).map(item=>{
      const option=document.createElement('option');
      option.value=item.value; option.textContent=item.label;
      return option;
    }));
    select.value=scale==='csis'||scale==='mmi'?'4':'4';
    updateAlertType();
  }
  field('scale').addEventListener('change',refreshIntensity);
  field('intensity').addEventListener('change',updateAlertType);
  refreshIntensity();
  async function playSimulatedAlert(alert) {
    if (!field('sound').checked) return;
    const key=alert.warning?'simWarning':'simForecast';
    try {
      if (!window.go?.main?.App?.PlayMagnitudeAudio) throw new Error('Audio unavailable');
      await window.go.main.App.PlayMagnitudeAudio(key);
    } catch (error) {
      status('Simulation running · alert sound unavailable.');
    }
  }
  panel.querySelectorAll('[data-sim-sound]').forEach(row=>{
    const key=row.dataset.simSound, input=row.querySelector('input'), label=row.querySelector('small');
    const api=()=>window.go?.main?.App;
    if (api()?.HasCustomAlertSound) {
      api().HasCustomAlertSound(key).then(custom=>{if(custom) label.textContent='Custom WAV';}).catch(()=>{});
    }
    row.querySelector('[data-pick]').addEventListener('click',()=>input.click());
    row.querySelector('[data-test]').addEventListener('click',async()=>{
      try { await api().PlayMagnitudeAudio(key); label.textContent='Sound test completed'; }
      catch { label.textContent='Sound test failed'; }
    });
    row.querySelector('[data-default]').addEventListener('click',async()=>{
      try { await api().ResetCustomAlertSound(key); label.textContent='Bundled sound'; }
      catch { label.textContent='Could not restore default'; }
    });
    input.addEventListener('change',async()=>{
      const file=input.files?.[0];
      if (!file) return;
      try {
        if (file.size>20*1024*1024) throw new Error('WAV exceeds 20 MB');
        const bytes=new Uint8Array(await file.arrayBuffer());
        let binary='';
        for(let i=0;i<bytes.length;i+=0x8000) binary+=String.fromCharCode(...bytes.subarray(i,i+0x8000));
        await api().SetCustomAlertSound(key,btoa(binary));
        label.textContent=file.name;
      } catch(error) { label.textContent='Could not save WAV'; }
      finally { input.value=''; }
    });
  });
  let map, epicenterMarker, picking = false, running = false, frame = 0, lastDraw = 0, started = 0, event = null;
  const empty = () => ({type:'FeatureCollection', features:[]});
  const sourceId = 'weq-simulator-waves';
  let originalMove;

  function installMap() {
    if (map || !window.adm1Map || !window.adm1Map.isStyleLoaded()) return false;
    map = window.adm1Map;
    map.addSource(sourceId, {type:'geojson', data:empty()});
    map.addLayer({id:'weq-sim-s-fill', type:'fill', source:sourceId, filter:['==',['get','kind'],'S-fill'], paint:{'fill-color':['get','color'],'fill-opacity':0.20}});
    map.addLayer({id:'weq-sim-waves', type:'line', source:sourceId, filter:['==',['get','kind'],'wave'], paint:{'line-color':['get','color'],'line-width':2.5}});
    const markerElement=document.createElement('div');
    markerElement.className='sim-epicenter-marker';
    markerElement.setAttribute('aria-label','Simulated epicenter');
    markerElement.style.visibility='hidden';
    epicenterMarker=new maplibregl.Marker({element:markerElement,anchor:'center'}).setLngLat([0,0]).addTo(map);
    map.on('click', e => {
      if (!picking) return;
      const lon = ((e.lngLat.lng + 180) % 360 + 360) % 360 - 180;
      setCoordinates(Math.max(-85, Math.min(85, e.lngLat.lat)), lon);
      setPicking(false);
      drawPreview();
      status('Epicenter selected.');
    });
    // Keep live feeds running, but do not let a live report move the camera
    // away while the user is picking or watching a simulation.
    if (typeof window.moveToEarthquake === 'function') {
      originalMove = window.moveToEarthquake;
      window.moveToEarthquake = function(...args) {
        if (!picking && !running) return originalMove.apply(this, args);
      };
    }
    return true;
  }
  const mapTimer = setInterval(() => { if (installMap()) clearInterval(mapTimer); }, 250);
  installMap();

  function setCoordinates(lat, lon) {
    field('latitude').value = lat.toFixed(4);
    field('longitude').value = lon.toFixed(4);
  }
  function setPicking(value) {
    picking = value;
    find('.sim-pick').textContent = value ? 'Cancel location selection' : 'Choose location on map';
    if (map) map.getCanvas().style.cursor = value ? 'crosshair' : '';
  }
  function readEvent() {
    const names = ['latitude','longitude','magnitude','depth'];
    const values = names.map(name => field(name).valueAsNumber);
    const [lat, lon, mag, depth] = values;
    if (values.some(v => !Number.isFinite(v)) || Math.abs(lat)>85 || Math.abs(lon)>180 || mag<0 || mag>10 || depth<0 || depth>700) {
      status('Enter valid coordinates, magnitude 0–10 and depth 0–700 km.');
      return null;
    }
    const reportNum=field('reportNumber').valueAsNumber;
    if (!Number.isInteger(reportNum) || reportNum<1 || reportNum>9999) {
      status('Enter a report number from 1 to 9999.');
      return null;
    }
    return {lat, lon, mag, depth, reportNum, location:field('locationName').value.trim() || `${lat.toFixed(4)}°, ${lon.toFixed(4)}°`, alert:updateAlertType()};
  }
  function color(mag) {
    return mag>=7?'#a855f7':mag>=6?'#ef4444':mag>=5?'#ff963b':mag>=4?'#f5d547':mag>=3?'#34c759':'#ffa348';
  }
  function circle(lat, lon, km) {
    const rad = Math.PI/180, phi = lat*rad, lambda = lon*rad, d = km/6371.0088;
    const points = [];
    let previous = lon;
    for (let i=0;i<=96;i++) {
      const bearing = i/96*2*Math.PI;
      const p = Math.asin(Math.sin(phi)*Math.cos(d)+Math.cos(phi)*Math.sin(d)*Math.cos(bearing));
      let l = (lambda+Math.atan2(Math.sin(bearing)*Math.sin(d)*Math.cos(phi),Math.cos(d)-Math.sin(phi)*Math.sin(p)))/rad;
      while(l-previous>180) l-=360;
      while(l-previous< -180) l+=360;
      points.push([l,p/rad]); previous=l;
    }
    points[points.length-1]=points[0].slice();
    return points;
  }
  function feature(kind, geometry, colorValue) {
    return {type:'Feature',properties:{kind,color:colorValue},geometry};
  }
  function draw(seconds) {
    if (!map || !event) return;
    const {lat,lon,depth,mag} = event;
    epicenterMarker?.setLngLat([lon,lat]);
    if (epicenterMarker) epicenterMarker.getElement().style.visibility='visible';
    const features = [feature('epicenter',{type:'Point',coordinates:[lon,lat]},'#ff5364')];
    for (const [speed, stroke, sWave] of [[6,'#56d6ff',false],[3.5,color(mag),true]]) {
      const travel = seconds*speed;
      const radius = Math.sqrt(Math.max(0,travel*travel-depth*depth));
      if (radius<0.05) continue;
      const ring = circle(lat,lon,radius);
      if (sWave) features.push(feature('S-fill',{type:'Polygon',coordinates:[ring]},stroke));
      features.push(feature('wave',{type:'LineString',coordinates:ring},stroke));
    }
    map.getSource(sourceId)?.setData({type:'FeatureCollection',features});
  }
  function drawPreview() {
    event = readEvent();
    if (event) draw(0);
  }
  function stop(clear=false) {
    running=false;
    cancelAnimationFrame(frame);
    find('[data-sim-start]').disabled=false;
    find('[data-sim-stop]').disabled=true;
    if (clear) {
      window.clearSimulatedEewTab?.();
      event=null;
      map?.getSource(sourceId)?.setData(empty());
      if (epicenterMarker) epicenterMarker.getElement().style.visibility='hidden';
    }
  }
  function tick(now) {
    if (!running) return;
    const seconds=(performance.now()-started)/1000;
    if (now-lastDraw>=150) {
      lastDraw=now;
      draw(seconds);
      status('SIMULATED '+(event.alert.warning?'WARNING':'FORECAST')+' · M'+event.mag.toFixed(1)+' · '+seconds.toFixed(1)+' s elapsed');
    }
    if (seconds>=120) { stop(true); status('Simulation expired.'); return; }
    frame=requestAnimationFrame(tick);
  }
  button.addEventListener('click', () => {
    if (!installMap() && !map) { status('Map is still loading.'); panel.hidden=false; return; }
    panel.hidden=false;
    menu.classList.remove('open','closing');
    document.querySelector('#tools-toggle')?.setAttribute('aria-expanded','false');
    if (!field('latitude').value) {
      const center=map.getCenter();
      setCoordinates(Math.max(-85,Math.min(85,center.lat)),((center.lng+180)%360+360)%360-180);
      drawPreview();
    }
  });
  find('[data-sim-close]').addEventListener('click', () => {
    setPicking(false); stop(true); panel.hidden=true; status('Ready');
  });
  find('.sim-pick').addEventListener('click', () => {
    if (!map) { status('Map is still loading.'); return; }
    stop(true);
    setPicking(!picking);
    status(picking?'Click the map to place the epicenter.':'Selection cancelled.');
  });
  panel.querySelectorAll('input').forEach(input => input.addEventListener('change', () => {
    if (!running && !picking) drawPreview();
  }));
  find('[data-sim-start]').addEventListener('click', () => {
    if (!installMap() && !map) { status('Map is still loading.'); return; }
    const next=readEvent();
    if (!next) return;
    setPicking(false); stop(true); event=next;
    map.easeTo({center:[event.lon,event.lat],zoom:Math.max(map.getZoom(),4),duration:600});
    running=true; started=performance.now(); lastDraw=0;
    window.showEewTab?.({
      simulated:true, source:'Simulator', location:event.location,
      reportNum:event.reportNum, intensity:event.alert.label, warning:event.alert.warning,
      lat:event.lat, lon:event.lon, depth:event.depth, magnitude:event.mag,
      originMs:Date.now(), rank:Number.parseInt(event.alert.intensity,10) || Number.parseInt(field('intensity').selectedIndex+1,10)
    });
    find('[data-sim-start]').disabled=true;
    find('[data-sim-stop]').disabled=false;
    frame=requestAnimationFrame(tick);
    void playSimulatedAlert(event.alert);
  });
  find('[data-sim-stop]').addEventListener('click', () => {
    stop(true); drawPreview(); status('Simulation stopped.');
  });
  window.addEventListener('weq-sim-eew-expired', () => {
    if (!running) return;
    stop(true);
    status('Simulated EEW expired.');
  });
})();
