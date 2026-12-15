(() => {
  'use strict';
  const menu=document.querySelector('#tools-panel');
  if (!menu) return;
  const button=document.createElement('button');
  button.type='button';
  button.innerHTML='<span>⌁</span> Seismic stations';
  menu.append(button);
  const panel=document.createElement('section');
  panel.className='station-view';
  panel.hidden=true;
  panel.setAttribute('aria-label','EarthScope seismic stations');
  panel.innerHTML=`<header><div><small>EARTHSCOPE · IRIS DMC</small><h2>Seismic stations</h2></div><button type="button" data-close aria-label="Close">×</button></header>
    <p>Live BHZ/HHZ waveforms from the global IU/II sample and regional stations in Latin America, Pacific islands, New Zealand, Australia, Western and Central Europe. Up to 4 stations per regional network.</p>
    <div class="station-actions"><button type="button" data-start>Start stream</button><button type="button" data-stop disabled>Stop</button></div>
    <p data-status role="status">Stream stopped</p>
    <label><input type="checkbox" data-map checked> Show stations on map</label>
    <label class="station-select">Station <select data-select><option value="">Waiting for stations</option></select></label>
    <canvas width="480" height="130" data-wave aria-label="Raw station waveform"></canvas>
    <div data-reading>No waveform received.</div>
    <small>Green = recent data · Orange = recent trigger · Gray = waiting or stale. Traces show raw instrument counts.</small>
    <section class="station-candidates"><h3>Experimental detections</h3>
      <p>Live candidates play a sound once per event. These are experimental detections. Historical replay stays silent.</p>
      <div data-candidates role="status">No candidates.</div>
    </section>
    <section class="station-candidates"><h3>Historical replay</h3>
      <p>Compare the silent detector with an archived USGS earthquake. Downloads up to 24 nearby stations, from 2 minutes before to 3 minutes after the origin.</p>
      <label class="station-select">USGS event ID <input data-replay-id value="us70004bn0" maxlength="32" placeholder="USGS event ID"></label>
      <div class="station-actions"><button type="button" data-replay-start>Run replay</button><button type="button" data-replay-stop disabled>Cancel</button></div>
      <p data-replay-status role="status">No replay run.</p>
      <div data-replay-results></div>
      <label><input type="checkbox" data-replay-map> Show replay results on map</label>
    </section>`;
  document.body.append(panel);
  const q=s=>panel.querySelector(s);
  const api=()=>window.go?.main?.App;
  let snapshot={running:false,stations:[]}, selected='', map=null, timer=0, pending=false;
  let replay={running:false,results:[]}, replayPending=false;
  const source='weq-earthscope-stations';
  const candidateSource='weq-experimental-candidates';
  const replaySource='weq-historical-replay';
  const replayCollection=()=>({type:'FeatureCollection',features:replay.reference?[
    {type:'Feature',geometry:{type:'Point',coordinates:[replay.reference.lon,replay.reference.lat]},properties:{kind:'reference'}},
    ...(replay.results||[]).map(r=>({type:'Feature',geometry:{type:'Point',coordinates:[r.candidate.lon,r.candidate.lat]},properties:{kind:'candidate'}}))
  ]:[]});
  const collection=()=>({type:'FeatureCollection',features:(snapshot.stations||[]).map(st=>({
    type:'Feature',geometry:{type:'Point',coordinates:[st.lon,st.lat]},
    properties:{id:st.id,fresh:st.lastMs>0 && Date.now()-st.lastMs<120000,
      triggered:st.triggerMs>0 && Date.now()-st.triggerMs<60000}
  }))});
  const candidateCollection=()=>({type:'FeatureCollection',features:(snapshot.candidates||[]).map(c=>({
    type:'Feature',geometry:{type:'Point',coordinates:[c.lon,c.lat]},properties:{id:c.id}
  }))});
  function installMap() {
    const current=window.adm1Map;
    if (!current || !current.isStyleLoaded()) return false;
    map=current;
    if (!map.getSource(source)) {
      map.addSource(source,{type:'geojson',data:collection()});
      map.addLayer({id:source,type:'circle',source,paint:{
        'circle-radius':['interpolate',['linear'],['zoom'],1,3,7,7],
        'circle-color':['case',['boolean',['get','triggered'],false],'#ffae47',['boolean',['get','fresh'],false],'#41d6a3','#77838e'],
        'circle-stroke-color':'#17242b','circle-stroke-width':1.2
      }});
      map.on('click',source,e=>{
        const id=e.features?.[0]?.properties?.id;
        if (id) { selected=id; panel.hidden=false; render(); }
      });
      map.on('mouseenter',source,()=>{map.getCanvas().style.cursor='pointer';});
      map.on('mouseleave',source,()=>{map.getCanvas().style.cursor='';});
    }
    if (!map.getSource(candidateSource)) {
      map.addSource(candidateSource,{type:'geojson',data:candidateCollection()});
      map.addLayer({id:candidateSource,type:'circle',source:candidateSource,paint:{
        'circle-radius':10,'circle-color':'#a879ef','circle-opacity':0.35,
        'circle-stroke-color':'#cfadff','circle-stroke-width':2
      }});
    }
    if (!map.getSource(replaySource)) {
      map.addSource(replaySource,{type:'geojson',data:replayCollection()});
      map.addLayer({id:replaySource,type:'circle',source:replaySource,paint:{
        'circle-radius':9,'circle-color':['case',['==',['get','kind'],'reference'],'#ffffff','#a879ef'],
        'circle-opacity':0.65,'circle-stroke-color':'#26333d','circle-stroke-width':2
      }});
    }
    return true;
  }
  function drawWave(st) {
    const canvas=q('[data-wave]'), ctx=canvas.getContext('2d');
    if (!ctx) return;
    const w=canvas.width,h=canvas.height;
    ctx.clearRect(0,0,w,h);
    ctx.strokeStyle='#34434b';ctx.beginPath();ctx.moveTo(0,h/2);ctx.lineTo(w,h/2);ctx.stroke();
    if (!st?.wave?.length) return;
    const peak=Math.max(1,...st.wave.map(v=>Math.abs(v)));
    ctx.strokeStyle='#63d9c2';ctx.lineWidth=2;ctx.beginPath();
    st.wave.forEach((v,i)=>{
      const x=i*w/Math.max(1,st.wave.length-1),y=h/2-v/peak*(h/2-8);
      if(i===0)ctx.moveTo(x,y);else ctx.lineTo(x,y);
    });
    ctx.stroke();
  }
  function render() {
    const stations=snapshot.stations||[];
    q('[data-status]').textContent=snapshot.status||'Stream stopped';
    q('[data-start]').disabled=!!snapshot.running;
    q('[data-stop]').disabled=!snapshot.running;
    const select=q('[data-select]');
    if (!stations.some(st=>st.id===selected)) selected=stations[0]?.id||'';
    const keys=stations.map(st=>st.id).join(',');
    if (select.dataset.keys!==keys) {
      select.replaceChildren();
      if (!stations.length) select.add(new Option('Waiting for stations',''));
      for (const st of stations) select.add(new Option(st.id+' · '+st.channel,st.id));
      select.dataset.keys=keys;
    }
    select.value=selected;
    const st=stations.find(item=>item.id===selected);
    drawWave(st);
    q('[data-reading]').textContent=st
      ? st.id+' · '+st.lat.toFixed(3)+', '+st.lon.toFixed(3)+' · '+
        (st.lastMs ? new Date(st.lastMs).toLocaleTimeString()+' · RMS '+st.rms.toFixed(1)+' counts' : 'Waiting for data')
      : 'No waveform received.';
    if (installMap()) {
      map.getSource(source).setData(collection());
      map.setLayoutProperty(source,'visibility',snapshot.running&&q('[data-map]').checked?'visible':'none');
      map.getSource(candidateSource).setData(candidateCollection());
      map.setLayoutProperty(candidateSource,'visibility',snapshot.running&&q('[data-map]').checked?'visible':'none');
    }
    renderCandidates();
  }
  function renderCandidates() {
    const container=q('[data-candidates]');
    const candidates=snapshot.candidates||[];
    const signature=JSON.stringify(candidates.map(c=>[c.id,c.updatedMs,c.lat,c.lon,c.stations.length]));
    if (container.dataset.signature===signature) return;
    container.dataset.signature=signature;
    container.replaceChildren();
    if (!candidates.length) {container.textContent='No candidates.'; return;}
    for (const c of candidates) {
      const row=document.createElement('button');
      row.type='button';
      row.className='station-candidate';
      row.textContent='Report #'+(c.reportNumber||1)+' · '+c.lat.toFixed(2)+'°, '+c.lon.toFixed(2)+'° · '+c.stations.length+' stations · RMS '+c.rmsSeconds.toFixed(1)+' s';
      const depth=c.depthEstimate?'experimental depth '+c.depthEstimate.km+' km (model range '+c.depthEstimate.lowKm+'–'+c.depthEstimate.highKm+' km)':'depth unresolved (association assumes '+c.depth+' km)';
      const magnitude=c.magnitudeEstimate?c.magnitudeEstimate.scale+' '+c.magnitudeEstimate.value.toFixed(1)+' · '+c.magnitudeEstimate.stations+' stations':'magnitude unavailable';
      row.title='Origin '+new Date(c.originMs).toLocaleString()+' · '+depth+' · '+magnitude+' · '+c.stations.join(', ');
      row.addEventListener('click',()=>{if(installMap())map.easeTo({center:[c.lon,c.lat],zoom:Math.max(map.getZoom(),5),duration:700});});
      const detail=document.createElement('small');
      detail.textContent=new Date(c.originMs).toLocaleString()+' · '+depth+' · '+magnitude+' · '+c.stations.join(', ');
      container.append(row,detail);
    }
  }
  async function poll() {
    if(pending||!api()?.GetStationStreamSnapshot)return;
    pending=true;
    try { snapshot=await api().GetStationStreamSnapshot(); render(); }
    catch { q('[data-status]').textContent='Unable to read station status.'; }
    finally {pending=false;}
  }
  function renderReplay() {
    q('[data-replay-start]').disabled=!!replay.running;
    q('[data-replay-stop]').disabled=!replay.running;
    q('[data-replay-status]').textContent=(replay.status||'No replay run.')+
      (replay.records ? ' · '+replay.processed+'/'+replay.records+' records processed' : '');
    const container=q('[data-replay-results]');
    const signature=JSON.stringify([replay.reference,replay.results,replay.comparisons,replay.validation,replay.catalogStatus,replay.status]);
    if(container.dataset.signature!==signature) {
      container.dataset.signature=signature;
      container.replaceChildren();
      if(replay.reference) {
        const ref=replay.reference, title=document.createElement('p');
        title.textContent='USGS · '+ref.place+' · '+new Date(ref.originMs).toISOString()+
          (ref.magnitude!=null?' · M'+Number(ref.magnitude).toFixed(1):'');
        container.append(title);
      }
      if(replay.status==='Replay complete') {
        const results=replay.results||[], comparisons=replay.comparisons||[], matched=comparisons.filter(r=>r.matched).length;
        const summary=document.createElement('p');
        summary.textContent=matched+' matched · '+(comparisons.length-matched)+' missed · '+
          (results.length-matched)+' unmatched candidates · '+replay.stations+' requested stations';
        container.append(summary);
        const scope=document.createElement('small');
        scope.textContent=replay.catalogStatus||'Catalog scope unavailable';
        container.append(scope);
        const v=replay.validation;
        if(v) {
          const metrics=document.createElement('small');
          const fmt=(n,suffix)=>n==null?'unavailable':n.toFixed(1)+suffix;
          metrics.textContent='Median epicenter error '+fmt(v.medianDistanceKm,' km')+' · median detection delay '+fmt(v.medianDelaySeconds,' s')+
            ' · depth MAE '+fmt(v.depthMae,' km')+' ('+v.depthSamples+') · ML proxy MAE '+fmt(v.magnitudeMae,'')+' ('+v.magnitudeSamples+')';
          container.append(metrics);
          const limits=document.createElement('small');
          limits.textContent='Depth metrics use resolved estimates only. ML proxy error uses USGS ML references only; the proxy is experimental and limited to Southern California.';
          container.append(limits);
        }
        for(const r of comparisons) {
          const line=document.createElement('small');
          const candidate=r.matched?results.find(item=>item.candidate.id===r.candidateId)?.candidate:null;
          line.textContent=(r.matched?'Matched':'Missed')+' · '+r.reference.id+' · '+r.reference.place+
            (candidate?' · report #'+(candidate.reportNumber||1):'')+
            (candidate?.magnitudeEstimate?' · MLv proxy '+candidate.magnitudeEstimate.value.toFixed(1):'')+
            (candidate?.depthEstimate?' · depth '+candidate.depthEstimate.km+' km':'')+
            (r.matched?' · '+r.distanceKm.toFixed(1)+' km error · origin error '+r.originErrorSeconds.toFixed(1)+
            ' s · detection delay '+r.delaySeconds.toFixed(1)+' s':'');
          container.append(line);
        }
        const note=document.createElement('small');
        note.textContent='Match: within 100 km and 30 s of USGS. Delay excludes network latency. Unmatched candidates are not necessarily false earthquakes.';
        container.append(note);
      }
    }
    if(installMap()) {
      map.getSource(replaySource).setData(replayCollection());
      map.setLayoutProperty(replaySource,'visibility',q('[data-replay-map]').checked?'visible':'none');
    }
  }
  async function pollReplay() {
    if(replayPending||!api()?.GetHistoricalReplay)return;
    replayPending=true;
    try {replay=await api().GetHistoricalReplay();renderReplay();}
    catch {q('[data-replay-status]').textContent='Unable to read replay status.';}
    finally {replayPending=false;}
  }
  q('[data-replay-start]').addEventListener('click',async()=>{
    try {await api().StartHistoricalReplay(q('[data-replay-id]').value.trim());await pollReplay();}
    catch(error) {q('[data-replay-status]').textContent=String(error?.message||error||'Replay could not start.');}
  });
  q('[data-replay-stop]').addEventListener('click',async()=>{
    try {await api().StopHistoricalReplay();await pollReplay();}
    catch {q('[data-replay-status]').textContent='Could not cancel replay.';}
  });
  q('[data-replay-map]').addEventListener('change',()=>{
    renderReplay();
    if(q('[data-replay-map]').checked && replay.reference && installMap())
      map.easeTo({center:[replay.reference.lon,replay.reference.lat],zoom:Math.max(map.getZoom(),5),duration:700});
  });
  button.addEventListener('click',()=>{
    panel.hidden=false;
    document.querySelector('#tools-panel')?.classList.remove('open','closing');
    document.querySelector('#tools-toggle')?.setAttribute('aria-expanded','false');
    void poll();
  });
  q('[data-close]').addEventListener('click',()=>{panel.hidden=true;});
  q('[data-start]').addEventListener('click',async()=>{
    try {await api().StartStationStream(); await poll();}
    catch {q('[data-status]').textContent='Could not start station stream.';}
  });
  q('[data-stop]').addEventListener('click',async()=>{
    try {await api().StopStationStream(); await poll();}
    catch {q('[data-status]').textContent='Could not stop station stream.';}
  });
  q('[data-select]').addEventListener('change',e=>{selected=e.target.value;render();});
  q('[data-map]').addEventListener('change',render);
  // Poll while running even when the viewer is closed to keep map markers fresh.
  async function refresh() {
    if(!panel.hidden||snapshot.running)await poll();
    if(!panel.hidden||replay.running)await pollReplay();
  }
  timer=setInterval(refresh,2000);
  void poll();
  void pollReplay();
  window.addEventListener('beforeunload',()=>clearInterval(timer));
})();
