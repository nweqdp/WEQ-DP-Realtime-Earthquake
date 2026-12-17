const toolsToggle=document.querySelector('#tools-toggle');
const toolsPanel=document.querySelector('#tools-panel');
const uiScaleSelect=document.querySelector('#ui-scale');
const uiScaleKey='weq-dp-ui-scale';
const applyUIScale=value=>{const scale=Math.min(1.2,Math.max(.8,Number(value)||1));document.documentElement.style.setProperty('--ui-scale',String(scale));if(uiScaleSelect)uiScaleSelect.value=String(scale);try{localStorage.setItem(uiScaleKey,String(scale))}catch{}};
applyUIScale(localStorage.getItem(uiScaleKey)||1);
uiScaleSelect?.addEventListener('change',()=>applyUIScale(uiScaleSelect.value));
let toolsCloseTimer=0;

function closeToolsMenu(){
  if(!toolsPanel.classList.contains('open')||toolsPanel.classList.contains('closing'))return;
  toolsPanel.classList.add('closing');
  toolsToggle.setAttribute('aria-expanded','false');
  clearTimeout(toolsCloseTimer);
  toolsCloseTimer=setTimeout(()=>toolsPanel.classList.remove('open','closing'),230);
}

toolsToggle.addEventListener('click',event=>{
  event.stopPropagation();
  const open=!toolsPanel.classList.contains('open')||toolsPanel.classList.contains('closing');
  clearTimeout(toolsCloseTimer);
  toolsPanel.classList.remove('closing');
  if(open){toolsPanel.classList.add('open')}else closeToolsMenu();
  toolsToggle.setAttribute('aria-expanded',String(open));
});
toolsPanel.addEventListener('click',event=>event.stopPropagation());
document.addEventListener('click',closeToolsMenu);
document.addEventListener('keydown',event=>{if(event.key==='Escape')closeToolsMenu()});

document.querySelector('#stations-open')?.addEventListener('click',()=>{
  closeToolsMenu();
  document.querySelector('#station-modal')?.classList.add('open');
});

document.querySelector('#voice').onclick=()=>{
  setVoiceAlerts(!voice);
  if(voice){window.unlockMagnitudeAudio?.();speakAnnouncement('Earthquake voice alerts enabled.');}
};
