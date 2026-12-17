(() => {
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

})();
