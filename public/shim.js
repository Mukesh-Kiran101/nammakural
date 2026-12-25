// Small client layer: lets the front end talk to the NammaKural server (REST + polling).
(()=>{
const j=async(u,o={})=>{const r=await fetch(u,{credentials:"same-origin",...o,headers:typeof o.body==="string"?{"Content-Type":"application/json"}:{}});
  const d=await r.json().catch(()=>({}));if(!r.ok)throw Object.assign(new Error(d.error||"Request failed"),{code:r.status});return d};
let me=null,cache=null,inflight=null;const subs=[];
const meP=j("/api/me").then(d=>{me=d.user}).catch(()=>{});
// Data is only requested for signed-in people. If the session has ended (401), go back to the welcome page.
const pull=()=>!me?Promise.resolve():inflight||(inflight=j("/api/state").then(d=>{cache=d;subs.forEach(s=>s.emit())}).catch(e=>{if(e&&e.code===401){me=null;location.reload();return}subs.forEach(s=>s.err&&s.err(e))}).finally(()=>{inflight=null}));
setInterval(()=>{if(!document.hidden)pull()},30000);document.addEventListener("visibilitychange",()=>{if(!document.hidden)pull()});
const wrap=rows=>({size:rows.length,docs:rows.map(r=>({id:String(r.id),exists:true,data:()=>{const{id,...x}=r;return x}}))});
const col=n=>({
  onSnapshot(next,err){const s={emit:()=>cache&&next(wrap(cache[n])),err};subs.push(s);cache?s.emit():pull();return()=>subs.splice(subs.indexOf(s),1)},
  async add(d){await j("/api/"+n,{method:"POST",body:JSON.stringify(d)});await pull()}
});
const doc=p=>{const[c,id]=p.split("/");return{
  async set(d){if(c==="supports")await j("/api/supports/me",{method:"PUT",body:JSON.stringify(d)});await pull()},
  async update(d){await j("/api/issues/"+id,{method:"PATCH",body:JSON.stringify(d)});await pull()},
  async delete(){await j("/api/issues/"+id,{method:"DELETE"});await pull()}}};
async function shrink(f){try{const b=await createImageBitmap(f),s=Math.min(1,1200/Math.max(b.width,b.height)),c=document.createElement("canvas");c.width=b.width*s;c.height=b.height*s;c.getContext("2d").drawImage(b,0,0,c.width,c.height);
  return await new Promise(r=>c.toBlob(x=>r(x||f),"image/jpeg",.8))}catch(e){return f}}
window.NK={user:()=>me,api:(m,u,b)=>j(u,{method:m,body:b?JSON.stringify(b):undefined}),stats:()=>cache&&cache.stats,auth:(k,b)=>j("/api/"+k,{method:"POST",body:JSON.stringify(b)}),logout:()=>j("/api/logout",{method:"POST",body:"{}"})};
window.claude={use:async n=>{await meP;
  if(n==="db")return{collection:col,doc};
  if(n==="user")return{id:async()=>me?String(me.id):null,canEdit:async()=>!!(me&&me.admin),profiles:async()=>({})};
  if(n==="assets")return me?{upload:async f=>{const fd=new FormData();fd.append("file",await shrink(f),"photo.jpg");return j("/api/upload",{method:"POST",body:fd})}}:null;
  return null}};
})();
