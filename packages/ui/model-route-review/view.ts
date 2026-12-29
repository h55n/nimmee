import {decodeRouteReview,quotedUsd,type RouteReview,type UnavailableReason} from './model.ts';
const explanations:Record<UnavailableReason,string>={
  invalid:'The current route data is invalid.',stale:'The current route registry information is stale.',missing_route:'The required route is not in the approved set.',binding_changed:'The exact approved route binding has changed.',unavailable:'A required route is not currently available.',privacy:'The route does not meet the current privacy constraints.',location:'The route does not meet the approved host or location constraints.',features:'The route cannot meet the requested features, locale or effort.',quota:'The route lacks the required token capacity.',price:'The current exact quote is missing or expired.',cost:'The route does not meet the approved cost constraints.',measurement:'The current required measurements are missing or expired.',quality:'The measured quality does not meet the required floor.',latency:'The measured latency exceeds the required limit.',no_eligible_route:'No approved route meets all current requirements.','observation-changed':'The current route information changed during the check.','observation-unavailable':'Current route information is unavailable.'
};
export function mountModelRouteReview(container:HTMLElement,inspect:()=>Promise<unknown>){
  const doc=container.ownerDocument;
  function el<K extends keyof HTMLElementTagNameMap>(tag:K,content?:string){const e=doc.createElement(tag);if(content!==undefined)e.textContent=content;return e;}
  const panel=el('section');panel.className='route-review';panel.setAttribute('aria-label','Selected model route');
  const title=el('h2','Selected model route');
  const description=el('p','Review the already-approved request against current route information. This does not run a model, change selection policy, approve fallback or reserve spend.');
  const button=el('button','Check selected route');button.type='button';button.className='route-check';
  const status=el('p','No route check yet.');status.setAttribute('role','status');status.setAttribute('aria-live','polite');status.setAttribute('aria-atomic','true');
  const result=el('section');result.setAttribute('aria-label','Current model route decision');result.className='route-result';result.hidden=true;
  panel.append(title,description,button,status,result);container.append(panel);
  let active=true,busy=false;
  function clear(){result.replaceChildren();result.hidden=true;}
  function display(decision:RouteReview){
    if(decision.kind==='denied'){status.textContent='The selected route review is not currently authorized. No model choice is shown.';return;}
    if(decision.kind==='unavailable'){status.textContent=explanations[decision.reason]+' No route selected.';return;}
    const rationale=decision.reason==='primary'?(decision.pinned?'Pinned model retained':'Approved primary selected'):decision.reason==='explicit_fallback'?'Explicitly approved fallback selected':'Ranked among approved routes';
    const heading=el('h3',rationale);const list=el('dl');
    function item(label:string,value:string){const row=el('div');row.append(el('dt',label),el('dd',value));list.append(row);}
    item('Provider',decision.provider);item('Model',decision.model);item('Routing mode',decision.mode);item('Maximum quoted cost',quotedUsd(decision.maximumMicroUsd));item('Measured p95 latency',`${decision.p95Ms} ms`);item('Measured quality score',`${decision.quality} / 1000`);
    const note=el('p','The quoted maximum and measured scores are not actual spend, a reservation, live performance or permission to dispatch.');note.className='route-note';
    result.append(heading,list,note);result.hidden=false;status.textContent='Current route decision checked. No model was run.';
  }
  async function check(){
    if(!active||busy)return;busy=true;button.setAttribute('aria-disabled','true');panel.setAttribute('aria-busy','true');clear();status.textContent='Checking selected route…';
    try{const raw=await inspect();if(!active)return;const decision=decodeRouteReview(raw);if(active)display(decision??{kind:'unavailable',reason:'observation-unavailable'});}
    catch{if(active)display({kind:'unavailable',reason:'observation-unavailable'});}
    finally{if(active){busy=false;button.removeAttribute('aria-disabled');panel.removeAttribute('aria-busy');}}
  }
  const run=()=>{void check();};button.addEventListener('click',run);
  return {dispose(){if(!active)return;active=false;clear();button.removeEventListener('click',run);panel.remove();}};
}
