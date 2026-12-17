const usgsIntensityCache=new Map();
try{for(const[id,value]of Object.entries(JSON.parse(localStorage.getItem('weq-dp-usgs-maxmmi')||'{}')))if(Number(value)>0)usgsIntensityCache.set(id,Number(value))}catch{}
function rememberUSGSIntensity(id,value){if(!id||!Number.isFinite(Number(value))||Number(value)<=0)return;usgsIntensityCache.set(id,Number(value));while(usgsIntensityCache.size>500)usgsIntensityCache.delete(usgsIntensityCache.keys().next().value);try{localStorage.setItem('weq-dp-usgs-maxmmi',JSON.stringify(Object.fromEntries(usgsIntensityCache)))}catch{}}
const parseBeforeUSGSIntensity=parse;
parse=(name,text)=>{const parsed=parseBeforeUSGSIntensity(name,text);if(name!=='USGS'||!Array.isArray(parsed))return parsed;return parsed.map(event=>({...event,maxIntensity:Number(event.maxIntensity)>0?Number(event.maxIntensity):usgsIntensityCache.get(event.id)||null}))};

const parseAgencyWithoutCSIS=parseAgency;
parseAgency=function(name,text){
  const events=parseAgencyWithoutCSIS(name,text);
  if(name!=='CENC'||!Array.isArray(events))return events;
  try{
    const records=Object.values(JSON.parse(text)).filter(item=>item&&typeof item==='object'&&Number.isFinite(Number(item.latitude))&&Number.isFinite(Number(item.longitude)));
    return events.map((event,index)=>{
      const record=records.find(item=>Math.abs(Number(item.latitude)-event.lat)<.0001&&Math.abs(Number(item.longitude)-event.lon)<.0001)||records[index]||{};
      const reportText=String(record.ReportTime||record.reportTime||'').trim();
      const reportDate=reportText?new Date(/^\d{4}[-/]\d{2}[-/]\d{2}[ T]/.test(reportText)?`${reportText.replace(' ','T')}+08:00`:reportText):null;
      const feedUpdatedAt=reportDate&&!Number.isNaN(+reportDate)?reportDate.toISOString():event.time;
      const feedIntensity=csisIntensityValue(record.intensity)||null,hash=String(record.md5||''),previous=cencIntensityState.get(event.id);
      const websocketIsNewer=Number.isFinite(Date.parse(previous?.updatedAt||''))&&Date.parse(previous.updatedAt)>Date.parse(feedUpdatedAt);
      const maxIntensity=websocketIsNewer?previous.intensity:feedIntensity??previous?.intensity??null,updatedAt=websocketIsNewer?previous.updatedAt:feedUpdatedAt;
      const intensityChanged=previous!==undefined&&!websocketIsNewer&&feedIntensity!==null&&feedIntensity!==previous.intensity;
      const csisUpdated=Boolean(intensityChanged);
      cencIntensityState.set(event.id,{...previous,intensity:maxIntensity,hash:hash||previous?.hash,updatedAt});
      return{...event,eventId:String(record.EventID||''),maxIntensity,csisAreaIntensities:previous?.areas||[],csisMapData:previous?.map||null,updatedAt,reportType:String(record.type||'reviewed').toLowerCase(),reportHash:hash||previous?.hash||'',csisUpdated,chinaProvince:chinaProvinceFromLocation(event.place)};
    });
  }catch{return events}
};

const cencIntensityState=new Map();
const chinaProvinceNames=[['北京','北京市'],['天津','天津市'],['上海','上海市'],['重庆','重庆市'],['河北','河北省'],['山西','山西省'],['辽宁','辽宁省'],['吉林','吉林省'],['黑龙江','黑龙江省'],['江苏','江苏省'],['浙江','浙江省'],['安徽','安徽省'],['福建','福建省'],['江西','江西省'],['山东','山东省'],['河南','河南省'],['湖北','湖北省'],['湖南','湖南省'],['广东','广东省'],['海南','海南省'],['四川','四川省'],['贵州','贵州省'],['云南','云南省'],['陕西','陕西省'],['甘肃','甘肃省'],['青海','青海省'],['台湾','台湾省'],['内蒙古','内蒙古自治区'],['广西','广西壮族自治区'],['西藏','西藏自治区'],['宁夏','宁夏回族自治区'],['新疆','新疆维吾尔自治区'],['香港','香港特别行政区'],['澳门','澳门特别行政区']];
function chinaProvinceFromLocation(location){const text=String(location||'');return chinaProvinceNames.find(([name])=>text.includes(name))?.[1]||text||'震中所在地区'}
function chineseEventTime(value){const date=new Date(value);if(Number.isNaN(+date))return String(value||'未知时间');const parts=Object.fromEntries(new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',year:'numeric',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false}).formatToParts(date).map(part=>[part.type,part.value]));return`${parts.year}年${parts.month}月${parts.day}日${parts.hour}时${parts.minute}分`}
const announcementWithoutCENC=announcementFor;
announcementFor=function(event){
  if(event.source!=='CENC')return announcementWithoutCENC(event);
  const magnitude=Number(event.mag).toFixed(1),depth=Number(event.depth).toFixed(0),time=chineseEventTime(event.time),status=/automatic|\bauto\b|自动|速报/i.test(String(event.reportType||''))?'自动测定':'正式测定';
  const areas=Array.isArray(event.csisAreaIntensities)?event.csisAreaIntensities.filter(area=>area&&area.name&&Number.isFinite(Number(area.intensity))):[];
  const base=`地震信息（${status}）。约在${time}，${event.place}发生了一次震级为${magnitude}的地震，震源深度为${depth}千米。`;
  if(event.csisUpdated&&Number(event.maxIntensity)>0){const maximum=Number(event.maxIntensity),places=[...new Set(areas.filter(area=>Number(area.intensity)===maximum).map(area=>String(area.name).trim()).filter(Boolean))],location=places.length?places.join('、'):event.chinaProvince||event.place;return{language:'zh',text:`${base}此次地震观测到的最大烈度为${maximum}度，地点为${location}。`}}
  return{language:'zh',text:base};
};

const CSIS_SOCKET_URL='wss://api-cencint-public.nowquake.cn/websocket';
const csisSocketState={socket:null,retry:1000,timer:0,pending:[],lastAnnounced:new Map()};
function csisIntensityValue(value){if(typeof value==='number'&&Number.isInteger(value)&&value>=1&&value<=12)return value;let text=String(value??'').trim().toUpperCase().replace(/[度级級烈度\s]/g,'');const unicode={'Ⅰ':'I','Ⅱ':'II','Ⅲ':'III','Ⅳ':'IV','Ⅴ':'V','Ⅵ':'VI','Ⅶ':'VII','Ⅷ':'VIII','Ⅸ':'IX','Ⅹ':'X','Ⅺ':'XI','Ⅻ':'XII'};text=unicode[text]||text;if(/^\d+(?:\.0+)?$/.test(text)){const number=Number(text);return Number.isInteger(number)&&number>=1&&number<=12?number:0}if(/^[IVX]+$/.test(text)){const values={I:1,V:5,X:10};let number=0;for(let i=0;i<text.length;i++)number+=(values[text[i]]||0)<(values[text[i+1]]||0)?-(values[text[i]]||0):(values[text[i]]||0);return number>=1&&number<=12?number:0}const chinese={'一':1,'二':2,'三':3,'四':4,'五':5,'六':6,'七':7,'八':8,'九':9,'十':10,'十一':11,'十二':12};return chinese[text]||0}function csisWalk(value,visit,depth=0){if(!value||typeof value!=='object'||depth>8)return;visit(value);if(Array.isArray(value))value.forEach(item=>csisWalk(item,visit,depth+1));else Object.values(value).forEach(item=>csisWalk(item,visit,depth+1))}
function csisGetFirst(object,keys){for(const key of keys)if(object?.[key]!=null&&object[key]!=='')return object[key];return null}
function csisAreaIntensity(area){if(!area||typeof area!=='object')return null;const fields=area.properties&&typeof area.properties==='object'?{...area,...area.properties}:area,name=csisGetFirst(fields,['name','areaName','regionName','cityName','countyName','districtName','provinceName','locationName','location','city','county','district','province','region','label','NAME_2','NAME_1','name_zh','行政区划','区县','地市','省']),intensity=csisIntensityValue(csisGetFirst(fields,['csisIntensity','maxIntensity','MaxIntensity','max_intensity','intensity','intensityValue','intensityLevel','level','mmi','MMI','value']));return name&&intensity?{name:String(name).trim(),intensity}:null}
function csisParseReportTime(value){if(value==null||value==='')return NaN;const number=Number(value);if(Number.isFinite(number)&&number>0)return number<1e12?number*1000:number;const text=String(value).trim().replaceAll('/','-').replace(' ','T');return Date.parse(/[zZ]$|[+-]\d\d:?\d\d$/.test(text)?text:`${text}+08:00`)}
function csisNormalizePayload(payload){let root=payload;if(typeof root==='string'){try{root=JSON.parse(root)}catch{return[]}}if(!root||typeof root!=='object'||root.type==='heartbeat'||root.type==='pong')return[];const reports=[];csisWalk(root,node=>{const eventId=String(csisGetFirst(node,['EventID','eventId','event_id','eventID','earthquakeId','earthquake_id'])||'').trim();if(!eventId)return;const rawIntensity=csisGetFirst(node,['maxIntensity','MaxIntensity','max_intensity','maximumIntensity','maximum_intensity','maxIntensityLevel','max_intensity_level','intensityMax','intensity_max','intensity','mmi','shindo']);const intensity=csisIntensityValue(rawIntensity);if(!intensity)return;let geoJSON=null;const geo=csisGetFirst(node,['geojson','geoJSON','shakeMapGeoJSON','intensityGeoJSON','features']);if(geo&&typeof geo==='object'){const candidate=geo.type==='FeatureCollection'?geo:Array.isArray(geo)?{type:'FeatureCollection',features:geo}:null;if(candidate?.features?.length)geoJSON=candidate}const areaArrays=[];for(const[key,value]of Object.entries(node))if(Array.isArray(value)&&/area|region|city|county|district|intensit|feature|shake/i.test(key))areaArrays.push(value);const areas=[];for(const rows of areaArrays)for(const area of rows){const parsed=csisAreaIntensity(area);if(parsed)areas.push(parsed)}const time=csisGetFirst(node,['ReportTime','reportTime','updatedAt','updated_at','issuedAt','timestamp','time']);const reportTime=csisParseReportTime(time);const hash=String(csisGetFirst(node,['md5','MD5','hash','checksum'])||'');reports.push({eventId,intensity,areas:[...new Map(areas.map(area=>[`${area.name}|${area.intensity}`,area])).values()],geoJSON,reportTime,hash})});return[...new Map(reports.map(report=>[`${report.eventId}|${report.intensity}|${report.hash}|${JSON.stringify(report.areas)}`,report])).values()]}
function csisNormalizePayloadWithNestedData(payload){
  const reports=csisNormalizePayload(payload);
  if(reports.length!==1)return reports;
  let root=payload;
  if(typeof root==='string'){try{root=JSON.parse(root)}catch{return reports}}
  const extraAreas=[];
  let geoJSON=reports[0].geoJSON||null;
  csisWalk(root,node=>{
    if(Array.isArray(node.features)&&node.features.some(feature=>feature?.geometry))geoJSON=node.type==='FeatureCollection'?node:{type:'FeatureCollection',features:node.features};
    for(const[key,rows]of Object.entries(node))if(Array.isArray(rows)&&/area|region|city|county|district|intensit|feature|shake/i.test(key))for(const area of rows){const parsed=csisAreaIntensity(area);if(parsed)extraAreas.push(parsed)}
  });
  for(const feature of geoJSON?.features||[]){const parsed=csisAreaIntensity(feature);if(parsed)extraAreas.push(parsed)}
  const areas=[...new Map([...reports[0].areas,...extraAreas].map(area=>[`${area.name}|${area.intensity}`,area])).values()];
  return reports.map(report=>({...report,areas,geoJSON:report.geoJSON||geoJSON}));
}
function csisIsChinaEvent(event){if(!event||event.source!=='CENC')return false;const country=(geoms||[]).find(feature=>featureContains(feature,event.lon,event.lat));if(country)return String(country.properties?.shapeISO||country.properties?.shapeGroup||'').toUpperCase()==='CHN';return chinaProvinceNames.some(([name])=>String(event.place||'').includes(name))}
function csisStoreUpdate(event,report){const areas=report.areas||[],previous=Number(event.maxIntensity)||0;if(!csisIsChinaEvent(event)||report.intensity<=0)return false;const mapText=report.geoJSON?JSON.stringify(report.geoJSON):'',oldMapText=event.csisMapHash||'',newMap=report.geoJSON||event.csisMapData||null;const areasChanged=areas.length>0&&JSON.stringify(areas)!==JSON.stringify(event.csisAreaIntensities||[]),changed=previous!==report.intensity||Boolean(mapText&&mapText!==oldMapText)||areasChanged;if(!changed)return false;event.maxIntensity=report.intensity;event.csisAreaIntensities=areas.length?areas:(event.csisAreaIntensities||[]);event.csisMapData=newMap;if(mapText)event.csisMapHash=mapText;event.csisUpdated=true;event.updatedAt=Number.isFinite(report.reportTime)?new Date(report.reportTime).toISOString():new Date().toISOString();if(report.hash)event.reportHash=report.hash;const state=cencIntensityState.get(event.id)||{};cencIntensityState.set(event.id,{...state,intensity:report.intensity,hash:report.hash||state.hash,areas:event.csisAreaIntensities,map:newMap,mapHash:event.csisMapHash});const stored=(sourceItems.get('CENC')||[]).find(item=>item.id===event.id);if(stored){stored.maxIntensity=event.maxIntensity;stored.csisAreaIntensities=event.csisAreaIntensities;stored.csisMapData=newMap;stored.csisMapHash=event.csisMapHash;stored.csisUpdated=true;stored.updatedAt=event.updatedAt;if(report.hash)stored.reportHash=report.hash}eventState.set(event.id,eventSignature(event));render();if(selected===event.id)loadEventLayers(event);else if(isCurrentEarthquake(event))focusEvent(event,true);if(seen.has(event.id)){window.dispatchEvent(new CustomEvent('weq-earthquake-received',{detail:{...event,isUpdate:true}}));const token=`${event.id}|${report.intensity}|${report.hash||''}|${JSON.stringify(event.csisAreaIntensities)}|${event.csisMapHash||''}`;if(csisSocketState.lastAnnounced.get(event.id)!==token){const reportAge=Number.isFinite(report.reportTime)?Date.now()-report.reportTime:Date.now()-Date.parse(event.time);const fresh=reportAge>=-2*60*1000&&reportAge<=15*60*1000;if(fresh){csisSocketState.lastAnnounced.set(event.id,token);queueEventAlert(event,voice?announcementFor(event):null)}}}return true}
function csisHandlePayload(payload){for(const report of csisNormalizePayloadWithNestedData(payload)){const candidates=(events||[]).filter(event=>event.source==='CENC'&&csisIsChinaEvent(event));const normalized=report.eventId.replace(/^CENC[-_:]?/i,'');const event=candidates.find(item=>String(item.eventId||item.id.replace(/^CENC-/,'')).replace(/^CENC[-_:]?/i,'')===normalized);if(event)csisStoreUpdate(event,report);else{csisSocketState.pending.push(report);if(csisSocketState.pending.length>100)csisSocketState.pending.shift()}}}
function csisProcessPending(){if(!csisSocketState.pending.length)return;const pending=csisSocketState.pending.splice(0);pending.forEach(csisHandlePayload)}
function csisConnect(){if(sourceEnabled('CENC')===false||csisSocketState.socket||typeof WebSocket!=='function')return;let socket;try{socket=new WebSocket(CSIS_SOCKET_URL)}catch{csisScheduleReconnect();return}csisSocketState.socket=socket;socket.onopen=()=>{csisSocketState.retry=1000;try{socket.send(JSON.stringify({type:'heartbeat',time:Date.now(),conn_id:'weq-dp'}))}catch{}};socket.onmessage=message=>csisHandlePayload(message.data);socket.onclose=()=>{if(csisSocketState.socket===socket)csisSocketState.socket=null;csisScheduleReconnect()};socket.onerror=()=>socket.close()}
function csisScheduleReconnect(){if(sourceEnabled('CENC')===false||csisSocketState.timer)return;const delay=csisSocketState.retry;csisSocketState.timer=setTimeout(()=>{csisSocketState.timer=0;csisConnect()},delay);csisSocketState.retry=Math.min(delay*2,30000)}
function csisApplySettings(){if(sourceEnabled('CENC')===false){clearTimeout(csisSocketState.timer);csisSocketState.timer=0;csisSocketState.socket?.close();csisSocketState.socket=null;return}csisConnect()}csisConnect();window.addEventListener('weq-source-settings-changed',csisApplySettings);window.addEventListener('weq-earthquake-sources-updated',csisProcessPending);window.addEventListener('beforeunload',()=>{clearTimeout(csisSocketState.timer);csisSocketState.socket?.close()},{once:true});

function showCSISEpicenterCounty(event,features){
  const map=window.adm1Map,maximum=csisIntensityValue(event.maxIntensity);
  if(!map||!maximum||!Array.isArray(features)||!features.length)return null;
  // Wolfx supplies the event's maximum CSIS intensity, not an intensity value
  // for every county. Render a clearly labeled distance-based estimate using
  // the actual county boundaries so the map has the same spatial presentation
  // as a maximum-intensity map without presenting estimated counties as reports.
  const magnitude=Number(event.mag)||3,bandKm=Math.max(25,Math.min(90,30*Math.pow(2,magnitude-3))),epicenterInside=features.some(feature=>featureContains(feature,Number(event.lon),Number(event.lat))),painted=[];
  for(const feature of features){
    const samples=intensitySamples(feature,event);if(!samples.length)continue;
    const distance=Math.min(...samples.map(point=>distanceKm(Number(event.lon),Number(event.lat),point[0],point[1])));
    let drop=distance<=bandKm*.35?0:distance<=bandKm?1:distance<=bandKm*2?2:distance<=bandKm*3?3:distance<=bandKm*4?4:99;
    const level=Math.max(3,maximum-drop);
    if(drop===99||level>maximum)continue;
    painted.push({...feature,properties:{...(feature.properties||{}),csisIntensity:level,csisColor:mmiColors[level]||mmiColors[3]}});
  }
  if(!painted.length)return null;
  map.addSource('csis-epicenter-county',{type:'geojson',data:{type:'FeatureCollection',features:painted},maxzoom:7});
  const before=map.getLayer('cenc-adm2-lines')?'cenc-adm2-lines':map.getLayer('adm1-lines')?'adm1-lines':undefined;
  map.addLayer({id:'csis-epicenter-county-fill',type:'fill',source:'csis-epicenter-county',paint:{'fill-color':['get','csisColor'],'fill-opacity':0.84}},before);
  map.addLayer({id:'csis-epicenter-county-lines',type:'line',source:'csis-epicenter-county',paint:{'line-color':'#f8fafc','line-opacity':0.82,'line-width':['interpolate',['linear'],['zoom'],3,.8,6,1.4,9,2]}},before);
  return{level:maximum,count:painted.length,matchedEpicenter:epicenterInside};
}
function clearCSISOfficialMap(){const map=window.adm1Map;if(!map)return;for(const id of ['csis-official-lines','csis-official-fill','csis-epicenter-county-lines','csis-epicenter-county-fill'])if(map.getLayer(id))map.removeLayer(id);for(const id of ['csis-official-intensity','csis-epicenter-county'])if(map.getSource(id))map.removeSource(id)}
function showCSISOfficialMap(data){const map=window.adm1Map;if(!map||!data||!Array.isArray(data.features))return 0;const features=data.features.filter(feature=>['Polygon','MultiPolygon'].includes(feature?.geometry?.type)).map(feature=>{const props=feature.properties||{},level=csisIntensityValue(csisGetFirst(props,['csisIntensity','maxIntensity','MaxIntensity','max_intensity','intensity','mmi','MMI','level','value'])),color=csisGetFirst(props,['fillColor','fill_color','color','hexColor','hex_color']);return level&&typeof color==='string'&&/^(#[0-9a-f]{3,8}|rgba?\([\d\s.,%]+\))$/i.test(color)?{...feature,properties:{...props,csisIntensity:level,csisColor:color}}:null}).filter(Boolean);const levels=new Set(features.map(feature=>feature.properties.csisIntensity));
  // A single-color/event-maximum polygon is not a spatial ShakeMap. Leave it
  // to the county spread estimator below instead of treating it as complete.
  if(features.length<2||levels.size<2)return 0;
  clearCSISOfficialMap();map.addSource('csis-official-intensity',{type:'geojson',data:{type:'FeatureCollection',features}});const before=map.getLayer('cenc-adm2-lines')?'cenc-adm2-lines':map.getLayer('adm1-lines')?'adm1-lines':undefined;map.addLayer({id:'csis-official-fill',type:'fill',source:'csis-official-intensity',paint:{'fill-color':['get','csisColor'],'fill-opacity':0.84}},before);map.addLayer({id:'csis-official-lines',type:'line',source:'csis-official-intensity',paint:{'line-color':'#f8fafc','line-opacity':0,'line-width':['interpolate',['linear'],['zoom'],3,.65,7,1.5]}},before);map.moveLayer('csis-official-lines');return features.length}

let adm1MapReady=false;
let pendingMapEvent=null;
let activeIntensity=null;
// Keep all earthquake-intensity boundaries steady. The fills, reported values,
// and boundary visibility remain intact; only the recurring opacity flash stops.
function stopIntensityLineFlash(){const map=window.adm1Map;if(!map)return;for(const id of ['intensity-outline','cwa-observed-lines','bmkg-reported-lines','csis-official-lines'])if(map.getLayer(id))map.setPaintProperty(id,'line-opacity',0)}
function startIntensityLineFlash(){stopIntensityLineFlash()}
function setIntensityOutlineFilter(ids){const map=window.adm1Map;if(!map?.getLayer('intensity-outline'))return;map.setFilter('intensity-outline',ids.length?['in',['get','shapeID'],['literal',ids]]:['==',['get','shapeID'],''])}

function emptyCollection(){return{type:'FeatureCollection',features:[]}}

const mmiColors={2:'#d9dde3',3:'#2f95d0',4:'#74c9ef',5:'#43bf87',6:'#f4cf3f',7:'#f7941d',8:'#e56717',9:'#ff6b6b',10:'#d7191c',11:'#8e44ad',12:'#6f2b90'};
const cwaIntensityColors={0:'#d9dde3',1:'#74c9ef',2:'#3c9eff',3:'#43bf87',4:'#f4cf3f',5:'#f7941d',6:'#e56717',7:'#ff6b6b',8:'#d7191c',9:'#8e44ad'};
function mmiColorExpression(){return['match',['get','mmi'],...Object.entries(mmiColors).flatMap(([mmi,color])=>[Number(mmi),color]),'#d9dde3']}
function intensityNumber(value){if(typeof value==='string'){const text=value.trim().toUpperCase();if(/^[IVX]+$/.test(text))return romanValue(text)}const number=Number(value);return Number.isFinite(number)&&number>0?number:0}
function setIntensityLegend(scale='mmi'){
  const title=document.querySelector('#intensity-legend-title'),method=document.querySelector('#mmi-method'),spans=[...document.querySelectorAll('.mmi-legend>span')];
  const config=scale==='cwa'
    ?{title:'CWA OBSERVED INTENSITY',labels:['0','1','2','3','4','5弱','5強','6弱','6強','7'],method:'CWA OBSERVED STATION INTENSITY'}
    :scale==='csis'
      ?{title:'CHINESE SEISMIC INTENSITY',labels:['I–II','III','IV','V','VI','VII','VIII','IX','X','XI–XII'],method:'CENC EEW · CHINA ADM1 ESTIMATE'}
      :{title:'MERCALLI INTENSITY',labels:['I–II','III','IV','V','VI','VII','VIII','IX','X','XI+'],method:'ADM1 INTENSITY ESTIMATE'};
  if(title)title.textContent=config.title;
  if(method)method.textContent=config.method;
  spans.forEach((span,index)=>{
    const label=config.labels[index]||'';
    span.style.display=label?'':'none';
    const swatch=span.querySelector('i');
    if(swatch)swatch.style.setProperty('--mmi',scale==='cwa'?cwaIntensityColors[index]||cwaIntensityColors[0]:Object.values(mmiColors)[index]||mmiColors[2]);
    const bold=span.querySelector('b');
    if(bold)bold.textContent=label;
    else{
      const text=[...span.childNodes].find(node=>node.nodeType===Node.TEXT_NODE);
      if(text)text.nodeValue=label;
    }
  });
}
function estimatedMaxMMI(event,reported){if(Number.isFinite(reported)&&reported>0)return Math.max(2,Math.min(11,Math.round(reported)));return Math.max(2,Math.min(11,Math.round(1.5*event.mag+1.5-1.5*Math.log10(Math.max(1,event.depth)+5))))}
function estimatedMaxCSIS(event,reported){if(Number.isFinite(reported)&&reported>0)return Math.max(2,Math.min(12,Math.round(reported)));return Math.max(2,Math.min(12,Math.round(1.5*event.mag+1.5-1.5*Math.log10(Math.max(1,event.depth)+5))))}
function wrappedLongitude(lon,reference=0){return lon+360*Math.round((reference-lon)/360)}
function distanceKm(aLon,aLat,bLon,bLat){const r=6371,p1=aLat*Math.PI/180,p2=bLat*Math.PI/180,dp=(bLat-aLat)*Math.PI/180,dl=(((bLon-aLon+540)%360)-180)*Math.PI/180,h=Math.sin(dp/2)**2+Math.cos(p1)*Math.cos(p2)*Math.sin(dl/2)**2;return 2*r*Math.asin(Math.min(1,Math.sqrt(h)))}
function estimatedMMIAt(event,maximum,lon,lat){const distance=distanceKm(event.lon,event.lat,lon,lat),outer=Math.max(25,Math.min(1200,40*Math.pow(2,event.mag-3)));if(distance>outer)return 0;if(distance<7)return maximum;return Math.max(2,Math.min(maximum,Math.floor(2+Math.log(distance/outer)/Math.log(.64))))}
function flattenCoordinates(value,points=[]){if(typeof value?.[0]==='number')points.push(value);else if(Array.isArray(value))value.forEach(item=>flattenCoordinates(item,points));return points}
const geometrySummaryCache=new WeakMap();
function geometrySummary(feature){const geometry=feature?.geometry;if(!geometry||typeof geometry!=='object')return{points:[],center:null,bounds:null};let summary=geometrySummaryCache.get(geometry);if(summary)return summary;const points=flattenCoordinates(geometry.coordinates);if(!points.length){summary={points,center:null,bounds:null}}else{const bounds=points.reduce((b,p)=>[Math.min(b[0],p[0]),Math.min(b[1],p[1]),Math.max(b[2],p[0]),Math.max(b[3],p[1])],[Infinity,Infinity,-Infinity,-Infinity]);summary={points,center:[(bounds[0]+bounds[2])/2,(bounds[1]+bounds[3])/2],bounds}}geometrySummaryCache.set(geometry,summary);return summary}
function featureCenter(feature){return geometrySummary(feature).center}
function intensitySamples(feature,event){const{points,center}=geometrySummary(feature);if(!points.length)return center?[center]:[];const step=Math.max(1,Math.floor(points.length/24)),samples=center?[center]:[];for(let i=0;i<points.length;i+=step)samples.push(points[i]);samples.sort((a,b)=>distanceKm(event.lon,event.lat,a[0],a[1])-distanceKm(event.lon,event.lat,b[0],b[1]));return samples.slice(0,10)}
function axisValues(axis){if(Array.isArray(axis?.values))return axis.values;if(Number.isFinite(axis?.start)&&Number.isFinite(axis?.stop)&&axis?.num>1)return Array.from({length:axis.num},(_,index)=>axis.start+(axis.stop-axis.start)*index/(axis.num-1));return[]}
function coverageSampler(coverage){const x=axisValues(coverage?.domain?.axes?.x),y=axisValues(coverage?.domain?.axes?.y),entry=Object.entries(coverage?.ranges||{}).find(([key])=>/mmi/i.test(key)),range=entry?.[1],values=range?.values;if(!x.length||!y.length||!Array.isArray(values))return null;const nearest=(array,value)=>{const ascending=array[0]<=array.at(-1);if(value<Math.min(array[0],array.at(-1))||value>Math.max(array[0],array.at(-1)))return-1;let low=0,high=array.length-1;while(low<=high){const middle=(low+high)>>1,current=array[middle];if(current===value)return middle;if((current<value)===ascending)low=middle+1;else high=middle-1}if(low>=array.length)return high;if(high<0)return low;return Math.abs(array[low]-value)<Math.abs(array[high]-value)?low:high};return(lon,lat)=>{const xi=nearest(x,lon),yi=nearest(y,lat);if(xi<0||yi<0)return 0;const order=range.axisNames||['y','x'],index=order[0]==='x'?xi*y.length+yi:yi*x.length+xi;return Math.max(0,Math.min(11,Math.round(Number(values[index])||0)))}}
async function waitForADM1Tiles(){const map=window.adm1Map;if(!map||(!map.isMoving()&&map.isSourceLoaded('adm1')))return;await new Promise(resolve=>{let timer;const finish=()=>{clearTimeout(timer);map.off('idle',finish);resolve()};map.on('idle',finish);timer=setTimeout(finish,2400)})}
function aggregateDYFIRegions(observations){const map=window.adm1Map;if(!map)return new Map();const regions=map.querySourceFeatures('adm1',{sourceLayer:'regions'}),values=new Map();for(const observation of observations){const point=featureCenter(observation),value=intensityNumber(observation.properties?.cdi??observation.properties?.mmi??observation.properties?.intensity);if(!point||!value)continue;for(const region of regions){if(!featureContains(region,point[0],point[1]))continue;const id=String(region.properties?.shapeID??region.id??'');if(id)values.set(id,Math.max(values.get(id)||0,Math.max(2,Math.min(12,Math.round(value)))));break}}return values}
function applyADM1Intensity(){
  const map=window.adm1Map;
  if(!map||!map.getLayer('intensity-fill')||!adm1MapReady||!activeIntensity||!map.isSourceLoaded('adm1'))return;
  const isUSGS=String(activeIntensity.event.source||'').toUpperCase().includes('USGS');
  if(activeIntensity.regionObservations){const observed=activeIntensity.regionObservations,ids=[...observed.keys()];map.setFilter('intensity-fill',ids.length?['in',['get','shapeID'],['literal',ids]]:['==',['get','shapeID'],'']);setIntensityOutlineFilter(activeIntensity.eew?[]:ids);map.setPaintProperty('intensity-fill','fill-color',ids.length?['match',['get','shapeID'],...ids.flatMap(id=>[id,mmiColors[observed.get(id)]||mmiColors[2]]),'rgba(0,0,0,0)']:'rgba(0,0,0,0)');if(ids.length&&!activeIntensity.eew)startIntensityLineFlash();else stopIntensityLineFlash();return}
  if(activeIntensity.dyfiData||(isUSGS&&!activeIntensity.sample)){
    map.setFilter('intensity-fill',['==',['get','shapeID'],'']);setIntensityOutlineFilter([]);stopIntensityLineFlash();
    return;
  }
  const epicenterPoint=map.project([wrappedLongitude(activeIntensity.event.lon,map.getCenter().lng),activeIntensity.event.lat]);
  const epicenterFeature=map.queryRenderedFeatures(epicenterPoint,{layers:['adm1-fill']}).find(feature=>!activeIntensity.countryOnly||feature.properties?.shapeGroup===activeIntensity.countryOnly);
  const epicenterRegionId=String(epicenterFeature?.properties?.shapeID??epicenterFeature?.id??'');
  const features=map.querySourceFeatures('adm1',{sourceLayer:'regions'}),intensityByRegion=new Map(),encounteredIds=new Set(),cachedValues=activeIntensity.regionValues||(activeIntensity.regionValues=new Map());
  for(const feature of features){
    if(activeIntensity.countryOnly&&feature.properties?.shapeGroup!==activeIntensity.countryOnly)continue;
    const id=String(feature.properties?.shapeID??feature.id??'');
    if(!id)continue;
    encounteredIds.add(id);
    if(id===epicenterRegionId&&!activeIntensity.sample){cachedValues.set(id,activeIntensity.maximum);intensityByRegion.set(id,activeIntensity.maximum);continue}
    if(cachedValues.has(id)){const cached=cachedValues.get(id);if(cached>=2)intensityByRegion.set(id,cached);continue}
    let intensity=intensityByRegion.get(id)||0;
    for(const point of intensitySamples(feature,activeIntensity.event)){
      const value=activeIntensity.sample?activeIntensity.sample(point[0],point[1]):estimatedMMIAt(activeIntensity.event,activeIntensity.maximum,point[0],point[1]);
      intensity=Math.max(intensity,value);
    }
    if(intensity>=2)intensityByRegion.set(id,intensity);
  }
  for(const id of encounteredIds)if(!cachedValues.has(id))cachedValues.set(id,intensityByRegion.get(id)||0);
  const ids=[...intensityByRegion.keys()];
  map.setFilter('intensity-fill',ids.length?['in',['get','shapeID'],['literal',ids]]:['==',['get','shapeID'],'']);
  setIntensityOutlineFilter(activeIntensity.eew?[]:ids);
  map.setPaintProperty('intensity-fill','fill-color',ids.length?['match',['get','shapeID'],...ids.flatMap(id=>[id,mmiColors[intensityByRegion.get(id)]||mmiColors[2]]),'rgba(0,0,0,0)']:'rgba(0,0,0,0)');
  if(ids.length&&!activeIntensity.eew)startIntensityLineFlash();else stopIntensityLineFlash();
}

window.showEEWIntensity=function(detail={}){
  const source=String(detail.source||detail.agency||'').toUpperCase();
  const lat=Number(detail.lat??detail.latitude),lon=Number(detail.lon??detail.longitude);
  if(!Number.isFinite(lat)||!Number.isFinite(lon))return false;
  const rawRank=Number(detail.rank??detail.intensity),isCWA=source.startsWith('CWA'),isCENC=source.startsWith('CENC');
  if(!Number.isFinite(rawRank)||rawRank<=0)return false;
  const maximum=isCWA?Math.max(2,Math.min(10,Math.round(rawRank)+1)):Math.max(2,Math.min(12,Math.round(rawRank)));
  const fallbackMagnitude=Math.max(3,Math.min(8.5,2.4+maximum*.48));
  const magnitude=Number.isFinite(Number(detail.magnitude))?Number(detail.magnitude):fallbackMagnitude;
  const depth=Number.isFinite(Number(detail.depth))?Math.max(0,Number(detail.depth)):10;
  activeIntensity={
    event:{lon,lat,mag:magnitude,depth,source:isCWA?'CWA':isCENC?'CENC':source||'EEW'},
    maximum,sample:null,scale:isCWA?'cwa':isCENC?'csis':'mmi',
    countryOnly:isCWA?'TWN':isCENC?'CHN':source.startsWith('SHAKEALERT')?'USA':null,
    regionValues:new Map(),eew:true
  };
  setIntensityLegend(activeIntensity.scale);
  const status=document.querySelector('#geo-status');
  if(status){status.style.display='block';status.textContent=`${activeIntensity.event.source} EEW · ADM1 estimated intensity colors`;setTimeout(()=>{if(activeIntensity?.eew)status.style.display='none'},3000)}
  if(window.adm1Map?.getLayer('intensity-fill'))window.adm1Map.setFilter('intensity-fill',['==',['get','shapeID'],'']);
  applyADM1Intensity();
  setTimeout(applyADM1Intensity,180);
  setTimeout(applyADM1Intensity,650);
  return true;
};

window.clearEEWIntensity=function(){
  if(!activeIntensity?.eew)return;
  activeIntensity=null;
  const map=window.adm1Map;
  if(map?.getLayer('intensity-fill'))map.setFilter('intensity-fill',['==',['get','shapeID'],'']);
  setIntensityLegend('mmi');
  const method=document.querySelector('#mmi-method');
  if(method)method.textContent='SELECT AN EVENT';
};

async function startADM1Map(){
  const status=document.querySelector('#geo-status');
  try{
    const catalog=await fetch('adm1-catalog.json').then(response=>response.json());
    const palette=['#454851','#40444c','#494c55','#42464e','#4b4e57','#3f444b'];
    const colorMatch=['match',['get','shapeGroup']];
    catalog.countries.forEach((country,index)=>colorMatch.push(country.iso,palette[index%palette.length]));
    colorMatch.push('#444850');
    const map=new maplibregl.Map({
      container:'adm1-map',
      style:{version:8,sources:{},layers:[{id:'ocean',type:'background',paint:{'background-color':'#202124'}}]},
      center:[0,12],zoom:1.25,minZoom:.55,maxZoom:12,renderWorldCopies:true,attributionControl:false,
      fadeDuration:0,refreshExpiredTiles:false,pixelRatio:Math.min(window.devicePixelRatio||1,1),canvasContextAttributes:{antialias:false}
    });
    window.adm1Map=map;
    map.on('load',()=>{
      map.addSource('adm1',{type:'vector',tiles:[location.origin+'/tiles/{z}/{x}/{y}.pbf'],minzoom:0,maxzoom:6,promoteId:'shapeID'});
      map.addLayer({id:'adm1-fill',type:'fill',source:'adm1','source-layer':'regions',paint:{'fill-color':colorMatch,'fill-opacity':.96}});
      map.addLayer({id:'intensity-fill',type:'fill',source:'adm1','source-layer':'regions',filter:['==',['get','shapeID'],''],paint:{'fill-color':'rgba(0,0,0,0)','fill-opacity':.94}});
      map.addLayer({id:'adm1-lines',type:'line',source:'adm1','source-layer':'regions',paint:{'line-color':'#737782','line-opacity':['interpolate',['linear'],['zoom'],.5,.55,4,.78,8,.92],'line-width':['interpolate',['linear'],['zoom'],.5,.45,4,.75,8,1.25]}});
      map.addLayer({id:'intensity-outline',type:'line',source:'adm1','source-layer':'regions',filter:['==',['get','shapeID'],''],paint:{'line-color':'#f6fbff','line-opacity':0,'line-width':['interpolate',['linear'],['zoom'],.5,.9,4,1.35,8,2]}});
      adm1MapReady=true;
      window.weqMapReady=true;
      status.textContent=`Offline ADM1 map · ${catalog.countries.length} countries · ${catalog.countries.reduce((sum,country)=>sum+country.count,0).toLocaleString()} regions`;
      setTimeout(()=>status.style.display='none',3500);
      if(pendingMapEvent){moveToEarthquake(pendingMapEvent,false);loadEventLayers(pendingMapEvent)}
    });
    let intensityFrame=0,intensityTimer=0;
    const scheduleIntensity=()=>{if(intensityTimer)clearTimeout(intensityTimer);intensityTimer=setTimeout(()=>{intensityTimer=0;if(!intensityFrame)intensityFrame=requestAnimationFrame(()=>{intensityFrame=0;applyADM1Intensity()})},80)};
    map.on('moveend',scheduleIntensity);
    map.on('sourcedata',event=>{if(event.sourceId==='adm1'&&event.isSourceLoaded)scheduleIntensity()});
    map.on('move',()=>{const center=map.getCenter();viewLon=center.lng;viewLat=center.lat;zoom=map.getZoom()});
    const tip=document.querySelector('#map-hover');
    map.on('mousemove','adm1-fill',event=>{
      const feature=event.features?.[0];
      if(!feature)return;
      const rect=map.getContainer().getBoundingClientRect();
      tip.style.left=`${Math.min(rect.left+event.point.x+16,innerWidth-205)}px`;
      tip.style.top=`${Math.min(rect.top+event.point.y+16,innerHeight-68)}px`;
      tip.innerHTML=`<b>${feature.properties.shapeName||'ADM1 region'}</b>${feature.properties.country||feature.properties.shapeGroup||''} · ${map.getZoom().toFixed(1)}×`;
      tip.classList.add('show');
      map.getCanvas().style.cursor='pointer';
    });
    map.on('mouseleave','adm1-fill',()=>{tip.classList.remove('show');map.getCanvas().style.cursor='grab'});
    map.on('error',event=>{console.error('ADM1 map:',event.error);status.style.display='block';status.textContent='A local ADM1 tile could not be rendered'});
  }catch(error){
    console.error(error);status.style.display='block';status.textContent='The offline ADM1 map could not start';
  }
}

function moveToEarthquake(event,animate=true){
  pendingMapEvent=event;
  if(!adm1MapReady||!window.adm1Map)return;
  const longitude=wrappedLongitude(event.lon,window.adm1Map.getCenter().lng);
  const options={center:[longitude,event.lat],zoom:6,bearing:0,pitch:0};
  if(animate)window.adm1Map.easeTo({...options,duration:1700,easing:t=>t<.5?4*t*t*t:1-Math.pow(-2*t+2,3)/2});
  else window.adm1Map.jumpTo(options);
}

stopCameraAnimation=function(){if(cameraAnimation)cancelAnimationFrame(cameraAnimation);cameraAnimation=0;window.adm1Map?.stop()};
animateCamera=function(lon,lat,targetZoom=6){if(window.adm1Map){const longitude=wrappedLongitude(lon,window.adm1Map.getCenter().lng);window.adm1Map.easeTo({center:[longitude,lat],zoom:targetZoom,duration:1700,easing:t=>t<.5?4*t*t*t:1-Math.pow(-2*t+2,3)/2})}};
focusEvent=function(event,animate=true){selected=event.id;moveToEarthquake(event,animate);loadEventLayers(event)};
draw=function(){};
ensureCountryLayers=async function(){};

function clearBMKGShakeMap(){
  stopIntensityLineFlash();
  const map=window.adm1Map;
  cwaStationMarkers.forEach(marker=>marker.remove());cwaStationMarkers=[];
  if(!map)return;
  if(map.getLayer('cenc-adm2-lines'))map.removeLayer('cenc-adm2-lines');
  if(map.getSource('cenc-adm2-regions'))map.removeSource('cenc-adm2-regions');
  if(map.getLayer('bmkg-shakemap-overlay'))map.removeLayer('bmkg-shakemap-overlay');
  if(map.getSource('bmkg-shakemap-overlay'))map.removeSource('bmkg-shakemap-overlay');
  if(map.getLayer('bmkg-reported-lines'))map.removeLayer('bmkg-reported-lines');
  if(map.getLayer('bmkg-reported-fill'))map.removeLayer('bmkg-reported-fill');
  if(map.getSource('bmkg-reported-regions'))map.removeSource('bmkg-reported-regions');
  if(map.getLayer('cwa-observed-lines'))map.removeLayer('cwa-observed-lines');
  if(map.getLayer('cwa-observed-fill'))map.removeLayer('cwa-observed-fill');
  if(map.getSource('cwa-observed-regions'))map.removeSource('cwa-observed-regions');
}

let bmkgADM2Promise=null;
let taiwanADM2Promise=null;
let chinaADM2Promise=null;
let cwaStationMarkers=[];
async function showChinaADM2Boundaries(event,request){
  if(!chinaADM2Promise)chinaADM2Promise=(async()=>{
    const response=await fetch('china-adm2.json');
    if(!response.ok)throw new Error(`Bundled China ADM2 boundaries unavailable (${response.status})`);
    const data=await response.json();
    if(!Array.isArray(data.features)||!data.features.length)throw new Error('China ADM2 boundary data empty');
    return data.features;
  })().catch(error=>{chinaADM2Promise=null;throw error});
  const all=await chinaADM2Promise;if(request!==layerRequest)return 0;
  // Use precomputed feature bboxes and keep only the counties inside the
  // estimated spread. The basemap and its tiles remain fully local/offline.
  const bandKm=Math.max(25,Math.min(90,30*Math.pow(2,(Number(event.mag)||3)-3))),radiusKm=bandKm*4+35;
  const latPad=radiusKm/111.32,lonPad=Math.min(12,radiusKm/(111.32*Math.max(.25,Math.cos(Number(event.lat)*Math.PI/180))));
  const west=Number(event.lon)-lonPad,east=Number(event.lon)+lonPad,south=Number(event.lat)-latPad,north=Number(event.lat)+latPad;
  const features=all.filter(feature=>{const bounds=feature.bbox;return bounds&&bounds[2]>=west&&bounds[0]<=east&&bounds[3]>=south&&bounds[1]<=north});
  if(!features.length)throw new Error('No China county boundaries near this event');
  return features;
}
async function loadTaiwanADM2(){
  if(!taiwanADM2Promise)taiwanADM2Promise=fetch('twn-adm2.json').then(response=>{if(!response.ok)throw new Error(`Taiwan district boundaries unavailable (${response.status})`);return response.json()}).then(data=>Array.isArray(data.features)?data.features:[]).catch(error=>{taiwanADM2Promise=null;throw error});
  return taiwanADM2Promise;
}
function cwaRankLabel(rank){return ['0','1','2','3','4','5弱','5強','6弱','6強','7'][rank]||'—'}
async function showCWAObservedIntensity(event,request){
  const stations=Array.isArray(event.stationIntensities)?event.stationIntensities:[];
  if(!stations.length)throw new Error('CWA supplied no station-level intensity observations for this report');
  const districts=await loadTaiwanADM2();if(request!==layerRequest)return 0;
  if(!districts.length)throw new Error('Taiwan district boundaries are empty');
  const regionRanks=new Map(),stationFeatures=[];
  for(const station of stations){
    const lat=Number(station.lat),lon=Number(station.lon),rank=Number(station.rank);
    if(!Number.isFinite(lat)||!Number.isFinite(lon)||!Number.isInteger(rank)||rank<0||rank>9)continue;
    const district=districts.find(feature=>featureContains(feature,lon,lat));
    if(district){const id=String(district.properties?.shapeID||district.id||'');if(id)regionRanks.set(id,{feature:district,rank:Math.max(regionRanks.get(id)?.rank??-1,rank)});}
    stationFeatures.push({type:'Feature',geometry:{type:'Point',coordinates:[lon,lat]},properties:{rank,label:cwaRankLabel(rank),color:cwaIntensityColors[rank],name:station.stationName||station.stationId||''}});
  }
  if(!stationFeatures.length)throw new Error('CWA station observations did not include usable coordinates or intensity values');
  const regions=[...regionRanks.values()].map(({feature,rank})=>({...feature,properties:{...feature.properties,cwaRank:rank,cwaColor:cwaIntensityColors[rank]}}));
  const map=window.adm1Map;if(!map)throw new Error('Intensity map is not ready');
  if(regions.length){
    map.addSource('cwa-observed-regions',{type:'geojson',data:{type:'FeatureCollection',features:regions}});
    map.addLayer({id:'cwa-observed-fill',type:'fill',source:'cwa-observed-regions',paint:{'fill-color':['get','cwaColor'],'fill-opacity':0.78}},map.getLayer('adm1-lines')?'adm1-lines':undefined);
    map.addLayer({id:'cwa-observed-lines',type:'line',source:'cwa-observed-regions',paint:{'line-color':'#f5f7fa','line-opacity':0,'line-width':['interpolate',['linear'],['zoom'],3,0.8,7,1.7]}},map.getLayer('adm1-lines')?'adm1-lines':undefined);map.moveLayer('cwa-observed-lines');
  }
  for(const station of stationFeatures){
    const element=document.createElement('span');element.className='cwa-station-label';element.textContent=station.properties.label;element.title=station.properties.name||`CWA intensity ${station.properties.label}`;element.style.setProperty('--cwa-color',station.properties.color);
    cwaStationMarkers.push(new maplibregl.Marker({element,anchor:'center'}).setLngLat(station.geometry.coordinates).addTo(map));
  }
  return {stations:stationFeatures.length,districts:regions.length};
}
function normalizeBMKGRegion(value){return String(value||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/\b(kabupaten|kab\.?|kota|regency|city|district|administrative)\b/g,' ').replace(/[^a-z0-9]+/g,' ').trim().replace(/\s+/g,' ')}
const bmkgLocalityAliases={tiakur:['maluku barat daya'],saumlaki:['kepulauan tanimbar','tanimbar islands'],waingapu:['sumba timur'],'timur tengah utara':['timor tengah utara']};
async function loadBMKGADM2(){
  if(!bmkgADM2Promise)bmkgADM2Promise=(async()=>{const raw=JSON.parse(await invoke('admin_index',{iso:'IDN',level:'ADM2'})),meta=Array.isArray(raw)?raw[0]:raw,url=meta?.simplifiedGeometryGeoJSON||meta?.gjDownloadURL;if(!url)throw new Error('Indonesia ADM2 boundaries are unavailable');const data=JSON.parse(await invoke('map_file',{url}));return Array.isArray(data.features)?data.features:[]})().catch(error=>{bmkgADM2Promise=null;throw error});
  return bmkgADM2Promise;
}
function matchBMKGReports(reports,features){
  const values=new Map(),featureName=feature=>String(feature.properties?.shapeName||feature.properties?.name||feature.properties?.shapeID||'');
  for(const report of reports||[]){
    const original=String(report.area||'').trim(),key=normalizeBMKGRegion(original),aliases=bmkgLocalityAliases[key]||[],targets=new Set([key,...aliases]);
    let matches=features.filter(feature=>targets.has(normalizeBMKGRegion(featureName(feature))));
    const prefix=original.match(/^(kabupaten|kab\.?|kota)\b/i)?.[1]?.toLowerCase();
    if(key==='kupang'&&prefix){
      const specific=matches.filter(feature=>prefix.startsWith('kab')?/\bkabupaten\b/i.test(featureName(feature)):/\bkota\b|\bcity\b/i.test(featureName(feature)));
      if(specific.length)matches=specific;
    }else if(key==='kupang'){
      const cities=matches.filter(feature=>/\bkota\b|\bcity\b/i.test(featureName(feature)));
      if(cities.length)matches=cities;
    }
    for(const feature of matches){const id=String(feature.properties?.shapeID||feature.id||featureName(feature));if(!id)continue;values.set(id,{feature,mmi:Math.max(values.get(id)?.mmi||0,Math.min(12,Math.round(report.mmi)))});}
  }
  return [...values.values()].map(({feature,mmi})=>({...feature,properties:{...feature.properties,mmi,mmiColor:mmiColors[mmi]||mmiColors[2]}}));
}
async function showBMKGFeltRegions(event,request){
  const reports=Array.isArray(event.feltObservations)?event.feltObservations:[];
  if(!reports.length)throw new Error('BMKG supplied no location-specific felt-intensity reports');
  const features=await loadBMKGADM2();if(request!==layerRequest)return 0;
  const matched=matchBMKGReports(reports,features);if(!matched.length)throw new Error('BMKG felt-report place names did not match Indonesia ADM2 boundaries');
  const map=window.adm1Map;map.addSource('bmkg-reported-regions',{type:'geojson',data:{type:'FeatureCollection',features:matched}});
  map.addLayer({id:'bmkg-reported-fill',type:'fill',source:'bmkg-reported-regions',paint:{'fill-color':['get','mmiColor'],'fill-opacity':0.82}},map.getLayer('adm1-lines')?'adm1-lines':undefined);
  map.addLayer({id:'bmkg-reported-lines',type:'line',source:'bmkg-reported-regions',paint:{'line-color':'#f3f5f7','line-opacity':0,'line-width':['interpolate',['linear'],['zoom'],3,0.7,7,1.5]}},map.getLayer('adm1-lines')?'adm1-lines':undefined);map.moveLayer('bmkg-reported-lines');
  return matched.length;
}

async function addBMKGShakeMap(event,request){
  const map=window.adm1Map,filename=String(event.shakeMapUrl||'').split('/').pop();
  if(!map||!/^\d{14}\.mmi\.jpg$/i.test(filename))throw new Error('No official BMKG felt ShakeMap is available for this event');
  const base64=await invoke('bmkg_shakemap',{filename});
  if(request!==layerRequest)return false;
  const centerLon=wrappedLongitude(Number(event.lon),map.getCenter().lng),centerLat=Number(event.lat);
  // Geographic frame read from BMKG's printed map axes; the image is centered
  // on the reported epicenter. Keep its original plotted extent in map space.
  const halfLon=3.09,halfLat=3.07;
  const coordinates=[[centerLon-halfLon,centerLat+halfLat],[centerLon+halfLon,centerLat+halfLat],[centerLon+halfLon,centerLat-halfLat],[centerLon-halfLon,centerLat-halfLat]];
  clearBMKGShakeMap();
  map.addSource('bmkg-shakemap-overlay',{type:'image',url:`data:image/png;base64,${base64}`,coordinates});
  map.addLayer({id:'bmkg-shakemap-overlay',type:'raster',source:'bmkg-shakemap-overlay',paint:{'raster-opacity':0.96,'raster-fade-duration':0,'raster-resampling':'linear'}},map.getLayer('adm1-lines')?'adm1-lines':undefined);
  return true;
}

function focalTensorFromProduct(properties){
  const value=name=>Number(properties?.[name]);
  const mrr=value('tensor-mrr'),mtt=value('tensor-mtt'),mpp=value('tensor-mpp'),mtp=value('tensor-mtp'),mrt=value('tensor-mrt'),mrp=value('tensor-mrp');
  if([mrr,mtt,mpp,mtp,mrt,mrp].every(Number.isFinite)&&[mrr,mtt,mpp,mtp,mrt,mrp].some(v=>v!==0))return[[mtt,-mtp,mrt],[-mtp,mpp,-mrp],[mrt,-mrp,mrr]];
  const strike=value('nodal-plane-1-strike'),dip=value('nodal-plane-1-dip'),rake=value('nodal-plane-1-slip');
  if(![strike,dip,rake].every(Number.isFinite))return null;
  const rad=Math.PI/180,phi=strike*rad,delta=dip*rad,lambda=rake*rad;
  const slip=[Math.cos(lambda)*Math.cos(phi)+Math.sin(lambda)*Math.cos(delta)*Math.sin(phi),Math.cos(lambda)*Math.sin(phi)-Math.sin(lambda)*Math.cos(delta)*Math.cos(phi),Math.sin(lambda)*Math.sin(delta)];
  const normal=[-Math.sin(phi)*Math.sin(delta),Math.cos(phi)*Math.sin(delta),-Math.cos(delta)];
  return slip.map((a,i)=>slip.map((b,j)=>a*normal[j]+normal[i]*b));
}

function paintFocalMechanism(properties,sourceName){
  const canvas=document.querySelector('#focal-mechanism'),matrix=focalTensorFromProduct(properties);
  if(!canvas)return false;
  canvas.classList.remove('show');
  if(!matrix)return false;
  const ctx=canvas.getContext('2d',{alpha:true}),size=canvas.width,center=(size-1)/2,radius=size*.44,image=ctx.createImageData(size,size);
  let max=0;matrix.flat().forEach(v=>max=Math.max(max,Math.abs(v)));if(!max)return false;
  for(let y=0;y<size;y++)for(let x=0;x<size;x++){
    const px=(x-center)/radius,py=(y-center)/radius,r2=px*px+py*py;if(r2>1)continue;
    const down=1-r2/2,horizontal=Math.sqrt(Math.max(0,1-down*down)),scale=r2?horizontal/Math.sqrt(r2):0,n=px*scale,e=-py*scale,d=down;
    const motion=n*(matrix[0][0]*n+matrix[0][1]*e+matrix[0][2]*d)+e*(matrix[1][0]*n+matrix[1][1]*e+matrix[1][2]*d)+d*(matrix[2][0]*n+matrix[2][1]*e+matrix[2][2]*d);
    const offset=(y*size+x)*4,shade=motion>=0?18:244;image.data[offset]=shade;image.data[offset+1]=shade;image.data[offset+2]=shade;image.data[offset+3]=255;
  }
  ctx.clearRect(0,0,size,size);ctx.putImageData(image,0,0);ctx.beginPath();ctx.arc(center,center,radius,0,Math.PI*2);ctx.strokeStyle='rgba(255,255,255,.95)';ctx.lineWidth=2;ctx.stroke();
  canvas.title=`USGS focal mechanism · ${sourceName||'USGS'} · ${properties?.['review-status']||'automatic'}`;canvas.classList.add('show');return true;
}

function showUSGSFocalMechanism(detail){
  const canvas=document.querySelector('#focal-mechanism');if(!canvas)return;
  canvas.classList.remove('show');
  const products=detail?.properties?.products||{},solutions=[...(products['moment-tensor']||[]),...(products['focal-mechanism']||[])].sort((a,b)=>(b.preferredWeight||0)-(a.preferredWeight||0)||(b.updateTime||0)-(a.updateTime||0));
  for(const product of solutions){if(paintFocalMechanism(product.properties,product.properties?.['beachball-source']))return}
}

loadEventLayers=async function(event){
  const request=++layerRequest,status=document.querySelector('#geo-status'),isUSGS=String(event.source||'').toUpperCase().includes('USGS');
  document.querySelector('#focal-mechanism')?.classList.remove('show');
  clearBMKGShakeMap();
  clearCSISOfficialMap();
  setIntensityOutlineFilter([]);
  if(event.source==='CENC'){
    activeIntensity=null;
    if(window.adm1Map?.getLayer('intensity-fill'))window.adm1Map.setFilter('intensity-fill',['==',['get','shapeID'],'']);
    setIntensityLegend('csis');
    const method=document.querySelector('#mmi-method');
    if(method)method.textContent=Number(event.maxIntensity)>0?'CSIS MAXIMUM INTENSITY · OFFICIAL SPATIAL MAP DATA UNAVAILABLE':'CSIS MAXIMUM INTENSITY · WAITING FOR OFFICIAL MAP';
    status.style.display='block';
    const inChina=Number(event.lon)>=73&&Number(event.lon)<=135&&Number(event.lat)>=18&&Number(event.lat)<=54;
    if(inChina){
      try{const features=await showChinaADM2Boundaries(event,request);if(request!==layerRequest)return;const mapped=showCSISOfficialMap(event.csisMapData),epicenterArea=mapped?null:showCSISEpicenterCounty(event,features);if(mapped)startIntensityLineFlash();if(mapped&&method)method.textContent='OFFICIAL CSIS MAXIMUM-INTENSITY MAP';else if(epicenterArea&&method)method.textContent=`CSIS MAX ${epicenterArea.level} · ESTIMATED COUNTY SPREAD`;status.textContent=mapped?`Official CSIS maximum-intensity map · ${mapped} mapped areas · maximum ${event.maxIntensity}`:epicenterArea?`CSIS maximum ${epicenterArea.level} · estimated intensity spread across ${epicenterArea.count} nearby counties`:`CSIS maximum intensity ${event.maxIntensity||'pending'} · waiting for report map data`}
      catch(error){if(request!==layerRequest)return;status.textContent=`China county boundaries unavailable · waiting for official CSIS maximum-intensity map`}
    }else status.textContent='Waiting for an official CSIS maximum-intensity map';
    setTimeout(()=>{if(request===layerRequest)status.style.display='none'},5000);
    return;
  }
  if(event.source==='CWA'){
    activeIntensity=null;
    if(window.adm1Map?.getLayer('intensity-fill'))window.adm1Map.setFilter('intensity-fill',['==',['get','shapeID'],'']);
    setIntensityLegend('cwa');
    const method=document.querySelector('#mmi-method');
    if(method)method.textContent='CWA OBSERVED STATION INTENSITY · TAIWAN DISTRICTS';
    status.style.display='block';status.textContent='Mapping official CWA station observations…';
    try{
      const result=await showCWAObservedIntensity(event,request);if(request!==layerRequest)return;if(result.districts>0)startIntensityLineFlash();
      status.textContent=`CWA reported stations · ${result.stations} observations · ${result.districts} measured districts highlighted`;
    }catch(error){
      if(request!==layerRequest)return;
      if(method)method.textContent='CWA OBSERVED INTENSITY · DATA UNAVAILABLE';
      status.textContent=`CWA station intensity unavailable: ${error.message||error}`;
    }
    setTimeout(()=>{if(request===layerRequest)status.style.display='none'},5000);
    return;
  }
  if(event.source==='BMKG'){
    activeIntensity=null;
    if(window.adm1Map?.getLayer('intensity-fill'))window.adm1Map.setFilter('intensity-fill',['==',['get','shapeID'],'']);
    setIntensityLegend('mmi');
    const method=document.querySelector('#mmi-method');
    clearBMKGShakeMap();
    if(method)method.textContent='BMKG FELT REPORTS · OBSERVED MMI BY DISTRICT';
    status.style.display='block';status.textContent='Mapping BMKG reported felt intensities to Indonesian districts…';
    try{
      const count=await showBMKGFeltRegions(event,request);
      if(request!==layerRequest)return;
      startIntensityLineFlash();
      status.textContent=`BMKG observed felt intensity · ${count} reported districts highlighted`;
    }catch(error){
      if(request!==layerRequest)return;
      if(method)method.textContent='BMKG FELT INTENSITY · REGION DATA UNAVAILABLE';
      status.textContent=`BMKG felt-intensity regions unavailable: ${error.message||error}`;
    }
    setTimeout(()=>{if(request===layerRequest)status.style.display='none'},5000);
    return;
  }
  status.style.display='block';status.textContent='Loading USGS intensity coverage…';
  let reported=intensityNumber(event.maxIntensity),sample=null,shakeMapMaximum=0,regionObservations=null,dyfiCellCount=0;
  if(isUSGS&&event.detail){
    try{
      const detail=JSON.parse(await invoke('usgs_resource',{url:event.detail}));
      if(request!==layerRequest)return;showUSGSFocalMechanism(detail);
      const products=detail.properties?.products?.shakemap||[],product=[...products].sort((a,b)=>(b.preferredWeight||0)-(a.preferredWeight||0)||(b.updateTime||0)-(a.updateTime||0))[0];
      shakeMapMaximum=intensityNumber(product?.properties?.maxmmi??product?.properties?.maxMMI);
      const coverageItem=Object.entries(product?.contents||{}).filter(([name,item])=>item?.url&&/coverage_mmi_(low|medium|high)_res\.covjson$/i.test(name)).sort(([a],[b])=>{const rank=name=>/high_res/i.test(name)?0:/medium_res/i.test(name)?1:2;return rank(a)-rank(b)})[0]?.[1];
      if(coverageItem?.url){try{const coverage=JSON.parse(await invoke('usgs_resource',{url:coverageItem.url}));sample=coverageSampler(coverage)}catch(error){console.warn('Official USGS ShakeMap grid unavailable',error)}}
      if(shakeMapMaximum>0){reported=shakeMapMaximum;event.maxIntensity=shakeMapMaximum;window.dispatchEvent(new CustomEvent('weq-reported-intensity-available',{detail:{id:event.id,source:event.source,maxIntensity:shakeMapMaximum}}))}
      if(!sample){
        const dyfiProducts=detail.properties?.products?.dyfi||[],dyfi=[...dyfiProducts].sort((a,b)=>(b.preferredWeight||0)-(a.preferredWeight||0)||(b.updateTime||0)-(a.updateTime||0))[0];
        const dyfiFiles=Object.entries(dyfi?.contents||{}).filter(([name,item])=>item?.url&&/dyfi_(geo_10km|zip)\.geojson$/i.test(name)).sort(([a],[b])=>/geo_10km/i.test(a)?-1:/geo_10km/i.test(b)?1:0);
        for(const[,item]of dyfiFiles){try{const data=JSON.parse(await invoke('usgs_resource',{url:item.url})),observations=(data.features||[]).filter(feature=>intensityNumber(feature.properties?.cdi??feature.properties?.mmi??feature.properties?.intensity)>0);if(!observations.length)continue;dyfiCellCount=observations.length;await waitForADM1Tiles();if(request!==layerRequest)return;regionObservations=aggregateDYFIRegions(observations);break}catch(error){console.warn('USGS DYFI regional observations unavailable',error)}}
      }
    }catch(error){console.warn('USGS intensity product unavailable',error)}
  }
  if(request!==layerRequest)return;
  if(window.adm1Map?.getLayer('intensity-fill'))window.adm1Map.setFilter('intensity-fill',['==',['get','shapeID'],'']);
  const isCSIS=event.source==='CENC';
  if(isUSGS&&!(Number(event.maxIntensity)>0)&&reported>0){event.maxIntensity=reported;rememberUSGSIntensity(event.id,reported);const stored=(sourceItems.get('USGS')||[]).find(item=>item.id===event.id);if(stored)stored.maxIntensity=reported;render()}
  activeIntensity={event,maximum:isCSIS?estimatedMaxCSIS(event,reported):estimatedMaxMMI(event,reported),sample,regionObservations:isUSGS&&!sample&&regionObservations?.size?regionObservations:null,dyfiData:null,scale:isCSIS?'csis':'mmi',countryOnly:isCSIS?'CHN':null,regionValues:new Map()};
  applyADM1Intensity();
  setTimeout(applyADM1Intensity,180);
  setTimeout(applyADM1Intensity,650);
  const method=document.querySelector('#mmi-method');
  setIntensityLegend(isCSIS?'csis':'mmi');
  if(isCSIS){status.textContent=`China ADM1 colors · CENC reported CSIS ${activeIntensity.maximum} spread estimate`;method.textContent='CENC MAX CSIS · CHINA ADM1 ESTIMATE'}
  else if(sample){status.textContent=`USGS ShakeMap · official MMI grid · maximum ${Math.round(reported)}`;method.textContent='USGS OFFICIAL SHAKEMAP MMI GRID'}
  else if(activeIntensity.regionObservations){status.textContent=`USGS DYFI · ${dyfiCellCount} reports aggregated to ${regionObservations.size} observed ADM1 regions`;method.textContent='USGS DYFI OBSERVED INTENSITY BY ADM1'}
  else if(isUSGS){status.textContent='USGS has no ShakeMap grid or usable DYFI regional reports for this event';method.textContent='USGS INTENSITY COVERAGE UNAVAILABLE'}
  else if(event.source==='BMKG'&&reported){status.textContent=`ADM1 colors · BMKG reported MMI ${Math.round(reported)} estimate`;method.textContent='BMKG MAX MMI · ADM1 ESTIMATE'}
  else{status.textContent=`ADM1 colors · ${event.source} intensity estimate`;method.textContent=`${event.source} · ADM1 ESTIMATE`}
  setTimeout(()=>{if(request===layerRequest)status.style.display='none'},3500);
};

document.querySelector('#plus').onclick=()=>window.adm1Map?.zoomIn({duration:260});
document.querySelector('#minus').onclick=()=>window.adm1Map?.zoomOut({duration:260});
document.querySelector('#reset').onclick=()=>{selected=null;window.adm1Map?.easeTo({center:[0,12],zoom:1.25,duration:700});document.querySelector('#epicenter-marker')?.classList.remove('show')};

startADM1Map();
