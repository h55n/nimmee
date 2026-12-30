import {mountProviderCandidateReview} from '/view.ts';
const container=document.getElementById('review');
if(!container)throw new Error('Missing review container.');
mountProviderCandidateReview(container,async()=>{const response=await fetch('/fixture/check',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}',cache:'no-store'});if(!response.ok)throw new Error('Inspection unavailable.');return response.json();});
