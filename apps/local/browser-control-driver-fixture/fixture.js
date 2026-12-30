const entry=document.getElementById('entry'),saved=document.getElementById('saved'),scroll=document.getElementById('scroll');
const state={pointerUps:0,pointer:null,dragMoves:0,wheels:0,lastWheel:null,scrollEnds:0,scrollX:0,scrollY:0,keyDowns:0,key:'',modifiers:[],inputs:0,data:null};
const stored=localStorage.getItem('fixture-note');
entry.value=stored??'';saved.textContent=stored??'No stored note.';
function publish(){
  state.scrollX=scroll.scrollLeft;state.scrollY=scroll.scrollTop;
  document.getElementById('fixture-evidence').textContent=JSON.stringify(state);
}
document.addEventListener('pointerup',event=>{
  if(!event.isTrusted)return;
  state.pointerUps++;state.pointer={x:event.clientX,y:event.clientY,button:event.button};publish();
});
document.addEventListener('pointermove',event=>{if(event.isTrusted&&event.buttons){state.dragMoves++;publish();}});
document.addEventListener('wheel',event=>{if(!event.isTrusted)return;state.wheels++;state.lastWheel={dx:event.deltaX,dy:event.deltaY};publish();},{passive:true});
scroll.addEventListener('scroll',event=>{if(event.isTrusted)publish();},{passive:true});
scroll.addEventListener('scrollend',event=>{if(!event.isTrusted)return;state.scrollEnds++;publish();},{passive:true});
document.addEventListener('keydown',event=>{
  if(!event.isTrusted)return;
  state.keyDowns++;state.key=event.code;state.modifiers=[];
  for(const [name,active] of [['Alt',event.altKey],['Control',event.ctrlKey],['Meta',event.metaKey],['Shift',event.shiftKey]])if(active)state.modifiers.push(name);
  publish();
});
entry.addEventListener('input',event=>{if(!event.isTrusted)return;state.inputs++;state.data=event.data;publish();});
document.getElementById('save').addEventListener('click',event=>{if(!event.isTrusted)return;localStorage.setItem('fixture-note',entry.value);saved.textContent=entry.value;});
document.addEventListener('contextmenu',event=>event.preventDefault());
publish();
