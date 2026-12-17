const epicenterMarker=document.querySelector('#epicenter-marker');
const epicenterLabel=epicenterMarker.querySelector('b');
const csisMaxChip=document.querySelector('#csis-max-chip');
let markerTimer=0;
function scheduleMarkerPosition(delay){clearTimeout(markerTimer);markerTimer=setTimeout(positionEpicenterMarker,delay)}

function positionEpicenterMarker(){
  const event=events.find(item=>item.id===selected);
  const map=document.querySelector('#map');
  if(!event||!map){
    epicenterMarker.classList.remove('show');
    scheduleMarkerPosition(document.hidden?500:250);
    return;
  }
  const rect=(window.adm1Map?.getContainer()||map).getBoundingClientRect();
  const markerLon=window.adm1Map&&typeof wrappedLongitude==='function'?wrappedLongitude(event.lon,window.adm1Map.getCenter().lng):event.lon;
  const projected=window.adm1Map?.project([markerLon,event.lat]);
  const worldWidth=rect.width*zoom;
  const worldHeight=worldWidth/2;
  const centerX=(viewLon+180)/360*worldWidth;
  const centerY=(90-viewLat)/180*worldHeight;
  const x=projected?rect.left+projected.x:rect.left+rect.width/2-centerX+(event.lon+180)/360*worldWidth;
  const y=projected?rect.top+projected.y:rect.top+rect.height/2-centerY+(90-event.lat)/180*worldHeight;
  const visible=x>-45&&x<innerWidth+45&&y>-45&&y<innerHeight+45;
  epicenterMarker.classList.toggle('show',visible);
  epicenterMarker.style.left=`${x}px`;
  epicenterMarker.style.top=`${y}px`;
epicenterLabel.textContent=event.place;
  const csisMax=String(event.source||'').toUpperCase()==='CENC'?Number(event.maxIntensity):0;
  if(csisMaxChip){const colors={1:'#d9dde3',2:'#d9dde3',3:'#2f95d0',4:'#74c9ef',5:'#43bf87',6:'#f4cf3f',7:'#f7941d',8:'#e56717',9:'#ff6b6b',10:'#d7191c',11:'#8e44ad',12:'#6f2b90'};csisMaxChip.hidden=!(Number.isInteger(csisMax)&&csisMax>=1&&csisMax<=12);csisMaxChip.textContent=csisMaxChip.hidden?'':`CSIS MAX ${['','I','II','III','IV','V','VI','VII','VIII','IX','X','XI','XII'][csisMax]}`;csisMaxChip.style.setProperty('--csis-color',colors[csisMax]||'#d9dde3')}
  scheduleMarkerPosition(document.hidden?500:50);
}

document.addEventListener('visibilitychange',()=>scheduleMarkerPosition(0));
window.addEventListener('weq-earthquake-received', event=>{
  const report=event.detail;
  if(!report || window.isEEWEvent?.(report)) return;
  if(!Number.isFinite(Number(report.lat)) || !Number.isFinite(Number(report.lon))) return;
  if(events.some(item=>item.id===report.id)) selected=report.id;
  window.selectMonitorView?.('feed');
  positionEpicenterMarker();
});
scheduleMarkerPosition(0);
