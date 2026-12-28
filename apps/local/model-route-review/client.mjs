import {mountModelRouteReview} from '/view.ts';
const container=document.getElementById('review');if(!container)throw new Error('Missing route review container.');
mountModelRouteReview(container,async()=>{const response=await fetch('/fixture/check',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}',cache:'no-store'});if(!response.ok)throw new Error('Review unavailable.');return response.json();});
