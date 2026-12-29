import {mountConversationReadMarker} from '/view.ts';
const container=document.getElementById('review');if(!container)throw new Error('Missing read status container.');
async function request(path){const response=await fetch(path,{method:'POST',headers:{'Content-Type':'application/json'},body:'{}',cache:'no-store'});if(!response.ok)throw new Error('Read status unavailable.');return response.json();}
mountConversationReadMarker(container,{refresh:()=>request('/fixture/refresh'),mark:()=>request('/fixture/mark')});
