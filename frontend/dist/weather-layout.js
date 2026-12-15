const enterTimers=new WeakMap();
const tabWipeTimers=new WeakMap();

function pgrEnter(target){
  if(!target)return;
  clearTimeout(enterTimers.get(target));
  target.classList.remove('pgr-enter');
  void target.offsetWidth;
  target.classList.add('pgr-enter');
  enterTimers.set(target,setTimeout(()=>target.classList.remove('pgr-enter'),380));
}
function pgrTabWipe(target){
  if(!target)return;
  clearTimeout(tabWipeTimers.get(target));
  target.classList.remove('pgr-tab-wipe');
  void target.offsetWidth;
  target.classList.add('pgr-tab-wipe');
  tabWipeTimers.set(target,setTimeout(()=>target.classList.remove('pgr-tab-wipe'),260));
}
window.pgrEnter=pgrEnter;
window.pgrTabWipe=pgrTabWipe;
// Keep the legacy entry point used by the menu, but route it to the new motion.
window.flashWilleTransition=pgrEnter;

const surfaceObserver=new MutationObserver(records=>{
  for(const record of records){
    const node=record.target;
    if(!(node instanceof Element))continue;
    if(record.attributeName==='data-open'&&node.matches('.cenc-eew-panel')&&node.dataset.open==='true'&&record.oldValue!=='true')pgrEnter(node);
    if(record.attributeName==='class'){
      const previous=new Set(String(record.oldValue||'').split(/\s+/));
      if(node.matches('.modal.open')&&!previous.has('open'))pgrEnter(node.querySelector('.modal-card'));
    }
  }
});
surfaceObserver.observe(document.querySelector('.app')||document.body,{subtree:true,attributes:true,attributeOldValue:true,attributeFilter:['class','data-open']});

const toolsToggle=document.querySelector('#tools-toggle');
const toolsPanel=document.querySelector('#tools-panel');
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
  if(open){toolsPanel.classList.add('open');pgrEnter(toolsPanel)}else closeToolsMenu();
  toolsToggle.setAttribute('aria-expanded',String(open));
});
toolsPanel.addEventListener('click',event=>event.stopPropagation());
document.addEventListener('click',closeToolsMenu);
document.addEventListener('keydown',event=>{if(event.key==='Escape')closeToolsMenu()});

document.querySelector('#voice').onclick=()=>{
  setVoiceAlerts(!voice);
  if(voice){window.unlockMagnitudeAudio?.();speakAnnouncement('Earthquake voice alerts enabled.');}
};
