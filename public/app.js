"use strict";
{
const PRESETS=[["Entrées & nibbles",3],["Mains",3],["Sides & salads",3],["Desserts",2],["Drinks",3],["Bread & dips",1],["Plates, cups & ice",1]];
const COLS=["#e0812f","#b8402f","#5f9a3c","#c45a9a","#2f86b8","#c8a032","#7a6a9a","#3a9a8a","#9a6a3a"];
const TAGS=["Vegetarian","Vegan","Gluten-free","Dairy-free","Contains nuts"];
const TAGS_S={"Vegetarian":"V","Vegan":"VG","Gluten-free":"GF","Dairy-free":"DF","Contains nuts":"Nuts"};
const POLL_MS=15000;
const $=s=>document.querySelector(s);
const esc=v=>String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const rid=n=>{let s="";const a="abcdefghijkmnpqrstuvwxyz23456789";const r=crypto.getRandomValues(new Uint8Array(n));for(const x of r)s+=a[x%a.length];return s};
const ls={get(k,d){try{return JSON.parse(localStorage.getItem(k))??d}catch(e){return d}},set(k,v){try{localStorage.setItem(k,JSON.stringify(v))}catch(e){}}};

let E=null;            // the potluck on screen, as the server returned it
let route={};          // parsed hash
let taking=null,editing=null,seen=new Set(),first=true,config={createCode:false,publicUrl:""},pollT=null,loadSeq=0,dupeOk="";

/* ---------- identity: no login, just a name remembered on this device ---------- */
const me=id=>ls.get("potluck-me",{})[id]||null;
const setMe=(id,name)=>{const all=ls.get("potluck-me",{});all[id]={name,tok:all[id]?.tok||rid(24)};ls.set("potluck-me",all);return all[id]};
const hostKeys=()=>ls.get("potluck-hosts",{});
const setHostKey=(id,key)=>{const hk=hostKeys();if(key)hk[id]=key;else delete hk[id];ls.set("potluck-hosts",hk)};

/* ---------- server ---------- */
async function call(method,url,body,{key,id}={}){
  const h={"content-type":"application/json"};
  if(key)h["x-host-key"]=key;
  const m=id&&me(id);if(m)h["x-guest-token"]=m.tok;
  let r;
  try{r=await fetch(url,{method,headers:h,body:body?JSON.stringify(body):undefined})}catch(e){throw new Error("Can't reach the server. Check your connection.")}
  const j=await r.json().catch(()=>({}));
  if(!r.ok){const err=new Error(j.error||"Something went wrong");err.status=r.status;throw err}
  return j;
}
const evUrl=id=>"/api/events/"+encodeURIComponent(id);

/* ---------- helpers ---------- */
const items=()=>E?E.items.slice().sort((a,b)=>a.ts-b.ts):[];
const done=r=>r.item?E.items.find(i=>i.id===r.item)||null:null;
const reqs=()=>E.requests.slice().sort((a,b)=>(!!done(a))-(!!done(b))||b.votes-a.votes||a.ts-b.ts);
function cover(e){const its=e.items;let want=0,got=0;const per=e.cats.map((c,i)=>{const n=its.filter(x=>x.cat===c.id).sort((a,b)=>a.ts-b.ts);const t=+c.want||0;want+=t;got+=Math.min(n.length,t);return{c,n,t,col:COLS[i%COLS.length]}});return{per,want,got,pct:want?Math.round(got/want*100):0,count:its.length}}
function niceDate(d,t){if(!d)return"Date to be set";const[y,m,dd]=d.split("-").map(Number);const dt=new Date(y,m-1,dd);let s=dt.toLocaleDateString("en-AU",{weekday:"long"})+" "+dd+" "+dt.toLocaleDateString("en-AU",{month:"long"})+" "+y;if(t){const[h,mi]=t.split(":").map(Number);s+=", "+new Date(2000,0,1,h,mi).toLocaleTimeString("en-AU",{hour:"numeric",minute:"2-digit"}).toLowerCase()}return s}
const isPastDate=d=>{if(!d)return false;const t=new Date();t.setHours(0,0,0,0);const[y,m,dd]=d.split("-").map(Number);return new Date(y,m-1,dd)<t};
function until(d){if(!d)return"";const[y,m,dd]=d.split("-").map(Number);const t=new Date();t.setHours(0,0,0,0);const n=Math.round((new Date(y,m-1,dd)-t)/864e5);return n<0?"Already happened":n===0?"Today":n===1?"Tomorrow":"In "+n+" days"}
function link(h){let base=config.publicUrl?config.publicUrl+"/":location.origin+location.pathname;
  if(location.protocol==="https:"&&base.startsWith("http://"))base="https://"+base.slice(7);
  return base+"#"+h}
function toast(m,act){const t=$("#toast");t.textContent=m;
  if(act){const b=document.createElement("button");b.textContent=act.label;b.className="toastbtn";
    b.onclick=()=>{hideToast();act.fn()};t.append(" ",b)}
  t.classList.add("on");clearTimeout(t._t);t._t=setTimeout(hideToast,act?6000:2600)}
function hideToast(){const t=$("#toast");t.classList.remove("on");clearTimeout(t._t)}
async function copy(text,msg){try{await navigator.clipboard.writeText(text);toast(msg||"Copied")}catch(e){toast("Select the text and copy it")}}
const hostKey=()=>route.key||null; // only host routes (#e-, #edit-) carry the key, so "Preview as a guest" really is the guest view
const reqOpts=()=>({id:route.id,key:hostKey()});
function busy(f,on){const b=f&&f.querySelector("button.pri");if(b){b.disabled=on;b.classList.toggle("loading",on)}}

/* ---------- routing & loading ---------- */
function parse(){const h=location.hash.slice(1);let m;
  if(!h||h==="home")return{view:"home"};
  if(h==="new")return{view:"new"};
  if(m=h.match(/^edit-(\w+)-(\w+)$/))return{view:"edit",id:m[1],key:m[2]};
  if(m=h.match(/^e-(\w+)-(\w+)$/))return{view:"event",id:m[1],key:m[2]};
  if(m=h.match(/^g-(\w+)$/))return{view:"event",id:m[1]};
  return{view:"missing"}}

async function go(){route=parse();editing=null;taking=null;dupeOk="";hideToast();clearTimeout(pollT);const seq=++loadSeq;
  if(route.view==="home"){$("#app").innerHTML=homeShell();loadHome(seq);return}
  if(route.view==="new"){$("#app").innerHTML=form(null);return}
  if(route.view==="missing"){$("#app").innerHTML=missing();return}
  // Reload from scratch when switching potluck, or between host and guest view of
  // the same one, so the host panel (and private host link) never flashes in guest view.
  if(!E||E.id!==route.id||E.host!==!!route.key){E=null;first=true;seen=new Set();$("#app").innerHTML=`<div class="cloth band"><div class="wrap"><h1>Potluck organiser</h1><p class="meta">Loading the table…</p></div></div>`}
  try{const e=await call("GET",evUrl(route.id),null,reqOpts());if(seq!==loadSeq)return;E=e;
    if(E.host&&route.key)setHostKey(E.id,route.key);
    if(!E.host&&route.key&&hostKeys()[E.id]===route.key)setHostKey(E.id,null);
    render();schedule()}
  catch(err){if(seq!==loadSeq)return;$("#app").innerHTML=err.status===404?missing():`<div class="cloth band"><div class="wrap"><h1>Couldn't load this potluck</h1><p class="meta">${esc(err.message)} <a href="">Try again</a></p></div></div>`}}

function render(){if(!E)return;const app=$("#app");
  if(route.view==="edit")app.innerHTML=E.host?form(E):missing();
  else app.innerHTML=event(E,E.host);
  first=false}

// Keep the page fresh while it's open, without wiping a form someone is typing in
function schedule(){clearTimeout(pollT);if(route.view!=="event")return;pollT=setTimeout(poll,POLL_MS)}
async function poll(){const seq=loadSeq;
  if(document.visibilityState==="visible"){try{const e=await call("GET",evUrl(route.id),null,reqOpts());if(seq!==loadSeq)return;
    if(e.updated!==E.updated){if(typing())return schedule();E=e;render()}}catch(e){}}
  schedule()}
function typing(){const a=document.activeElement;if(editing||taking)return true;if(a&&a.closest&&a.closest("form"))return true;
  return[...document.querySelectorAll("#dishf input[type=text],#dishf input:not([type]),#namef input,#reqf input")].some(i=>i.value.trim()&&i.id!=="d-who")}
document.addEventListener("visibilitychange",()=>{if(document.visibilityState==="visible"&&route.view==="event"&&E){clearTimeout(pollT);poll()}});

/* ---------- views ---------- */
function missing(){return`<div class="cloth band"><div class="wrap"><h1>This potluck isn't here</h1><p class="meta">The link may be old, or the host deleted it. <a href="#home">Start your own</a></p></div></div>`}

function homeShell(){return`<div class="cloth band"><div class="wrap"><div class="top"><div><h1>Potluck organiser</h1><p class="meta">Set a date, pick the courses, share one link. Friends add what they're bringing, no login.</p></div><a class="btn pri" href="#new" style="background:#fff;color:#c8372d;border-color:#fff">New potluck</a></div></div></div>
  <div class="band"><div class="home" id="homelist"><h2>Your potlucks</h2><p class="note">Loading…</p></div></div>`}

async function loadHome(seq){const hk=hostKeys(),mine=ls.get("potluck-me",{});
  const ids=[...new Set([...Object.keys(hk),...Object.keys(mine)])];
  const got=await Promise.all(ids.map(id=>call("GET",evUrl(id),null,{id,key:hk[id]}).catch(err=>err.status===404?{gone:id}:null)));
  if(seq!==loadSeq)return;
  // Forget potlucks that were deleted
  for(const g of got)if(g&&g.gone){setHostKey(g.gone,null);const all=ls.get("potluck-me",{});delete all[g.gone];ls.set("potluck-me",all)}
  const list=got.filter(e=>e&&!e.gone).sort((a,b)=>(a.date||"").localeCompare(b.date||""));
  const card=e=>{const c=cover(e);const host=e.host;return`<div class="evcard"><div><h3>${esc(e.title)}</h3><div class="note">${esc(niceDate(e.date,e.time))} · ${c.count} dish${c.count===1?"":"es"}${host?"":" · you're a guest"}</div></div><div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap">${c.want===0?"":`<div class="bar" title="${c.pct}% covered"><i style="width:${c.pct}%"></i></div><b style="width:3em">${c.pct}%</b>`}<a class="btn sm" href="#${host?"e-"+esc(e.id)+"-"+esc(hk[e.id]):"g-"+esc(e.id)}">${host?"Manage":"Open"}</a></div></div>`};
  $("#homelist").innerHTML=`<h2>Your potlucks</h2>${list.length?list.map(card).join(""):`<p class="none">No potlucks yet. Start one and you'll get a link to share.</p>`}
  <p class="note" style="margin-top:20px">This list shows the potlucks you host or have joined on this device. Keep your host link somewhere safe to manage a potluck from another device.</p>`}

function form(e){const draft=e?null:ls.get("potluck-draft",null);
  const cats=e?e.cats.map(c=>({...c})):draft?.cats?.length?draft.cats:PRESETS.map((p,i)=>({id:"c"+i,name:p[0],want:p[1],on:i<6}));
  const rows=cats.map(c=>catRow(c,e?true:c.on!==false)).join("");
  return`<div class="cloth band"><div class="wrap"><div class="nav"><a href="${e?"#e-"+esc(e.id)+"-"+esc(hostKey()):"#home"}">← Back</a></div><h1>${e?"Edit potluck":"New potluck"}</h1></div></div>
  <div class="band"><form id="evf" class="home" autocomplete="off" novalidate>
  <label for="f-title">Name</label><input id="f-title" required maxlength="80" value="${esc(e?.title||draft?.title||"")}" placeholder="e.g. Christmas potluck">
  <div class="row"><div><label for="f-date">Date</label><input id="f-date" type="date" required value="${esc(e?.date||draft?.date||"")}"></div><div><label for="f-time">Time</label><input id="f-time" type="time" value="${esc(e?e.time:draft?.time||"12:00")}"></div></div>
  <label for="f-place">Where</label><input id="f-place" maxlength="120" value="${esc(e?.place||draft?.place||"")}" placeholder="Address or 'my place'">
  <label for="f-notes">Notes for guests</label><textarea id="f-notes" maxlength="500" placeholder="Parking, BYO, allergies to know about">${esc(e?.notes||draft?.notes||"")}</textarea>
  <h2 style="margin-top:28px">Courses</h2><p class="note" style="margin-top:-6px">Tick the ones you want and set how many dishes would cover each. Leave the number blank for a course with no target, and it just lists who's bringing what. You can change this any time.</p>
  <div class="checks" style="margin:0 0 12px"><label><input type="checkbox" id="f-gcats" ${(!e?(draft?draft.guestCats!==false:true):e.guestCats)?"checked":""}>Let guests add their own courses</label></div><div id="cats">${rows}</div>
  <div class="copy"><input id="f-newcat" maxlength="40" placeholder="Add your own, e.g. Cheese board"><button type="button" id="addcat">Add</button></div>
  ${!e&&config.createCode?`<label for="f-code">Create code</label><input id="f-code" required autocomplete="off" placeholder="Ask whoever runs this site"><p class="note" style="margin-top:4px">This server asks for a code before anyone can start a potluck.</p>`:""}
  ${draft?`<p class="note">We kept your draft from last time on this device.</p>`:""}
  <div class="acts"><button class="pri" type="submit">${e?"Save changes":"Create potluck"}</button>${e?`<button type="button" id="delev" class="link">Delete this potluck</button>`:""}</div>
  </form></div>`}
function catRow(c,on){return`<div class="catrow" data-id="${esc(c.id)}"><input type="checkbox" aria-label="Include" ${on?"checked":""}><input class="cn" aria-label="Course name" maxlength="40" value="${esc(c.name)}"><input class="cw" aria-label="Dishes needed" type="number" min="0" max="20" placeholder="Any" value="${c.want?esc(c.want):""}"><span class="note x">dishes</span></div>`}

function event(e,host){const c=cover(e);const counted=c.want>0;const who=me(e.id);const gaps=c.per.filter(p=>p.t&&p.n.length<p.t);const emptyOpen=c.per.filter(p=>!p.t&&!p.n.length);const past=isPastDate(e.date);
  const plates=c.per.map(p=>{const tot=p.t?Math.max(p.t,p.n.length):p.n.length+1;let s="";for(let i=0;i<tot;i++){const it=p.n[i];if(it){const nw=!seen.has(it.id)&&!first;seen.add(it.id);s+=`<div class="plate${p.t&&i>=p.t?" extra":""}${nw?" new":""}" style="--c:${p.col}" title="${esc(it.dish)} (${esc(it.who)})">${esc(it.dish.trim()[0]?.toUpperCase()||"")}</div>`}else s+=`<div class="plate empty" title="Still needed">+</div>`}
    const st=!p.t?"":p.n.length>=p.t?"full":"gap";return`<div class="course ${st}"><h3>${esc(p.c.name)}<small>${!p.t?p.n.length+" dish"+(p.n.length===1?"":"es"):p.n.length>=p.t?"Covered":p.t-p.n.length+" needed"}</small></h3><div class="plates">${s}</div></div>`}).join("");
  if(first)c.per.forEach(p=>p.n.forEach(it=>seen.add(it.id)));
  const need=gaps.slice().sort((a,b)=>(b.t-b.n.length)-(a.t-a.n.length));
  const list=c.per.map(p=>`<div class="cat"><h3><span class="dot" style="--c:${p.col}"></span>${esc(p.c.name)} <span class="note" style="font-weight:600">${p.t?p.n.length+" of "+p.t:p.n.length}${p.c.by?" · added by "+esc(p.c.by):""}</span></h3>${p.n.length?p.n.map(it=>{const mine=it.mine;return`<div class="item"><div class="d"><b>${esc(it.dish)}</b>${(it.tags||[]).map(t=>`<span class="tag">${esc(TAGS_S[t]||t)}</span>`).join("")}${mine?`<span class="tag mine">Yours</span>`:""}<div class="w">${esc(it.who)}${it.serves?" · serves "+esc(it.serves):""}${it.note?" · "+esc(it.note):""}</div></div>${mine||host?`<button class="sm" data-edit="${esc(it.id)}">Edit</button><button class="sm link" data-del="${esc(it.id)}">Remove</button>`:""}</div>`}).join(""):`<div class="none">Nothing yet</div>`}</div>`).join("");
  const rq=reqs();const can=!!(who||host);const nm=s=>String(s||"").trim().toLowerCase();const askedMe=who?rq.filter(r=>!done(r)&&r.ask&&nm(r.ask)===nm(who.name)):[];
  const reqPanel=`<div class="panel"><h2>Requests</h2><p class="note" style="margin-top:-6px">Know someone who makes an amazing dish? Ask for it here.</p>${rq.length?rq.map(r=>{const d=done(r);const v=r.votes;const cn=e.cats.find(x=>x.id===r.cat)?.name;return`<div class="req"><div class="d"><b>${esc(r.dish)}</b>${r.ask?` from <b>${esc(r.ask)}</b>`:""}<div class="w">Asked by ${esc(r.by)}${cn?" · "+esc(cn):""}${d?` · <span class="ok">${esc(d.who)} is bringing it</span>`:""}</div></div><div class="acts2">${can?`<button class="sm${r.voted?" voted":""}" data-vote="${esc(r.id)}" aria-pressed="${r.voted?"true":"false"}" title="Me too">+1${v?" · "+v:""}</button>`:v?`<span class="note">+${v}</span>`:""}${!d&&can?`<button class="sm pri" data-take="${esc(r.id)}">I'll bring it</button>`:""}${host||r.mine?`<button class="sm link" data-rdel="${esc(r.id)}">Remove</button>`:""}</div></div>`}).join(""):`<p class="none">No requests yet.</p>`}
   ${can?`<form id="reqf" autocomplete="off" novalidate><label for="r-dish">Request a dish</label><input id="r-dish" required maxlength="80" placeholder="e.g. Ben's tiramisu"><div class="row"><div><label for="r-ask">From someone? (optional)</label><input id="r-ask" maxlength="40" placeholder="Name"></div><div><label for="r-cat">Course</label><select id="r-cat"><option value="">Any</option>${e.cats.map(x=>`<option value="${esc(x.id)}">${esc(x.name)}</option>`).join("")}</select></div></div><div class="acts"><button class="sm">Add request</button></div></form>`:`<p class="note">Enter your name to make a request.</p>`}</div>`;
  const ed=editing?e.items.find(i=>i.id===editing):null;const tk=!ed&&taking?e.requests.find(r=>r.id===taking)||null:null;const defCat=ed?ed.cat:tk&&e.cats.some(x=>x.id===tk.cat)?tk.cat:(need[0]?.c.id||emptyOpen[0]?.c.id||e.cats[0]?.id);
  const dishForm=(past&&!host)?`<h2>Sign-ups are closed</h2><p class="note">This potluck has already happened. Thanks to everyone who brought something!</p>`
   :(!who&&!host)?`<form id="namef" novalidate><h2>Who are you?</h2><p class="note" style="margin-top:-6px">Just a first name so others know who's bringing what. No account needed.</p><label for="n-name">Your name</label><input id="n-name" required maxlength="40" placeholder="e.g. Mia"><div class="acts"><button class="pri">Continue</button></div></form>`
   :`<form id="dishf" autocomplete="off" novalidate><h2>${ed?"Edit dish":"What are you bringing?"}</h2>${ed?"":`<p class="note" style="margin:-6px 0 8px">Add your items one at a time. Fill this in, click <b>Add my dish</b>, then add the next one.</p>`}${tk?`<div class="asked"><span>Bringing a request: <b>${esc(tk.dish)}</b></span></div>`:""}${!ed&&!tk&&who?askedMe.map(r=>`<div class="asked"><span><b>${esc(r.by)}</b> asked you for <b>${esc(r.dish)}</b></span><button type="button" class="sm pri" data-take="${esc(r.id)}">I'll bring it</button></div>`).join(""):""}${who?`<p class="note" style="margin-top:-6px">As <b>${esc(who.name)}</b> <button type="button" class="link" id="notme">Not you?</button></p>`:""}
   <label for="d-cat">Course</label><select id="d-cat">${c.per.map(p=>`<option value="${esc(p.c.id)}" ${p.c.id===defCat?"selected":""}>${esc(p.c.name)}${!p.t?"":p.n.length<p.t?` (${p.t-p.n.length} needed)`:" (covered)"}</option>`).join("")}${host||e.guestCats?`<option value="__new">+ Add a new course…</option>`:""}</select>
   <div id="newcat" hidden><label for="d-newcat">New course name</label><input id="d-newcat" maxlength="40" placeholder="e.g. Cheese board"></div>
   <label for="d-dish">Dish</label><input id="d-dish" required maxlength="80" value="${esc(ed?.dish||tk?.dish||"")}" placeholder="e.g. Chocolate brownies"><div class="note" id="dishcount" style="text-align:right">${(ed?.dish||tk?.dish||"").length}/80</div><div id="dupe"></div>
   ${host&&!who&&!ed?`<label for="d-who">Brought by</label><input id="d-who" required maxlength="40" value="${esc(tk?.ask||"")}" placeholder="Name">`:host&&ed?`<label for="d-who">Brought by</label><input id="d-who" required maxlength="40" value="${esc(ed.who)}">`:""}
   <div class="row"><div><label for="d-serves">Serves about</label><input id="d-serves" type="number" min="1" max="200" value="${esc(ed?.serves||"")}"></div><div><label for="d-note">Note</label><input id="d-note" maxlength="80" value="${esc(ed?.note||"")}" placeholder="Needs oven, etc."></div></div>
   <label>Dietary</label><div class="checks">${TAGS.map(t=>`<label><input type="checkbox" value="${esc(t)}" ${ed?.tags?.includes(t)?"checked":""}>${esc(t)}</label>`).join("")}</div>
   <div class="acts"><button class="pri">${ed?"Save dish":"Add my dish"}</button>${ed||tk?`<button type="button" id="cancel">Cancel</button>`:""}</div></form>`;
  const hk=hostKey();
  const share=host?`<div class="panel"><h2>Share with friends</h2><label for="s-g">Guest link</label><div class="copy"><input id="s-g" readonly value="${esc(link("g-"+e.id))}"><button data-copy="s-g">Copy</button></div>
   <label for="s-h">Your host link (keep this one private)</label><div class="copy"><input id="s-h" readonly value="${esc(link("e-"+e.id+"-"+hk))}"><button data-copy="s-h">Copy</button></div>
   <div class="acts"><a class="btn sm" href="#g-${esc(e.id)}">Preview as a guest</a><a class="btn sm" href="#edit-${esc(e.id)}-${esc(hk)}">Edit details & courses</a><button class="sm" id="summary">Copy summary</button><button class="sm link" id="delev">Delete potluck</button></div></div>`:"";
  const backToHost=!host&&hostKeys()[e.id]?`<a href="#e-${esc(e.id)}-${esc(hostKeys()[e.id])}">Back to host view</a>`:"";
  return`<div class="cloth band"><div class="wrap"><div class="nav">${host?`<a href="#home">← All potlucks</a><span class="pill">You're the host</span>`:`<a href="#home">← Home</a><span class="pill">Potluck</span>${backToHost}`}<span class="status">Saved for everyone with the link</span></div>
  <div class="top"><div><h1>${esc(e.title)}</h1><p class="meta"><span>${esc(niceDate(e.date,e.time))}</span>${e.place?` · <span>${esc(e.place)}</span>`:""} · <span>${esc(until(e.date))}</span></p></div><div class="pct">${counted?`<b>${c.pct}%</b>covered · ${c.count} dish${c.count===1?"":"es"}`:`<b>${c.count}</b>dish${c.count===1?"":"es"} so far`}</div></div>
  <div class="table">${plates}</div></div></div>
  <main class="band wrap"><div><div class="panel" style="margin-bottom:24px">${dishForm}</div><h2>On the table</h2>${list}</div>
  <div class="side">${share}${reqPanel}${counted||e.notes?`<div class="panel">${counted?`<h2>${gaps.length?"Still needed":emptyOpen.length?"Targets covered":"All covered"}</h2>`+(gaps.length?`<ul class="gaps">${need.map(p=>`<li><b>${p.t-p.n.length}</b> × ${esc(p.c.name)}</li>`).join("")}</ul>${emptyOpen.length?`<p class="note">Nothing yet for ${emptyOpen.map(p=>esc(p.c.name)).join(", ")} (no target set).</p>`:""}`:emptyOpen.length?`<p>Every course with a target has enough, but nothing yet for ${emptyOpen.map(p=>esc(p.c.name)).join(", ")}.</p>`:`<p>Every course has enough. Extra dishes are still welcome.</p>`):""}${e.notes?`<h3 style="${counted?"margin-top:16px":""}">From the host</h3><p style="margin:6px 0 0;white-space:pre-line">${esc(e.notes)}</p>`:""}</div>`:""}</div></main>`}

/* ---------- events ---------- */
document.addEventListener("submit",async ev=>{ev.preventDefault();const f=ev.target;
  if(f.id==="evf"){const old=route.view==="edit"?E:null;
    const cats=[...document.querySelectorAll(".catrow")].filter(r=>r.querySelector("[type=checkbox]").checked).map(r=>({id:r.dataset.id,name:r.querySelector(".cn").value.trim()||"Course",want:Math.max(0,Math.min(20,Math.round(+r.querySelector(".cw").value)||0))}));
    if(!$("#f-title").value.trim()){toast("Give your potluck a name");$("#f-title").focus();return}
    if(!$("#f-date").value){toast("Pick a date");$("#f-date").focus();return}
    if(isPastDate($("#f-date").value)&&$("#f-date").value!==old?.date){toast("That date has already passed. Pick a future date.");$("#f-date").focus();return}
    if(!old&&config.createCode&&!$("#f-code").value.trim()){toast("Enter the create code");$("#f-code").focus();return}
    if(!cats.length){toast("Pick at least one course");return}
    const body={title:$("#f-title").value.trim(),date:$("#f-date").value,time:$("#f-time").value,place:$("#f-place").value.trim(),notes:$("#f-notes").value.trim(),guestCats:$("#f-gcats").checked,cats,createCode:$("#f-code")?.value};
    busy(f,true);
    try{if(old){E=await call("PUT",evUrl(old.id),body,reqOpts());location.hash="e-"+old.id+"-"+hostKey();toast("Saved")}
      else{const r=await call("POST","/api/events",body);ls.set("potluck-draft",null);setHostKey(r.id,r.key);location.hash="e-"+r.id+"-"+r.key;toast("Potluck created. Share the guest link!")}}
    catch(err){toast(err.message);busy(f,false)}return}
  if(!E)return;
  if(f.id==="namef"){if(!$("#n-name").value.trim()){toast("Tell us your name first");$("#n-name").focus();return}setMe(E.id,$("#n-name").value.trim());render();$("#d-dish")?.focus();return}
  if(f.id==="reqf"){if(!$("#r-dish").value.trim()){toast("Name the dish you're requesting");$("#r-dish").focus();return}const who=me(E.id);busy(f,true);
    try{E=await call("POST",evUrl(E.id)+"/requests",{dish:$("#r-dish").value.trim(),ask:$("#r-ask").value.trim(),cat:$("#r-cat").value,by:who?.name||"Host"},reqOpts());render();toast("Request added")}
    catch(err){toast(err.message);busy(f,false)}return}
  if(f.id==="dishf"){const who=me(E.id);const ed=editing?E.items.find(i=>i.id===editing):null;const whoIn=$("#d-who");const cat=$("#d-cat").value;
    if(cat==="__new"&&!$("#d-newcat").value.trim()){toast("Name the new course");$("#d-newcat").focus();return}
    if(!$("#d-dish").value.trim()){toast("What dish are you bringing?");$("#d-dish").focus();return}
    if(whoIn&&!whoIn.value.trim()){toast("Who is bringing it?");whoIn.focus();return}
    const dupe=dupeHit($("#d-dish").value);
    if(dupe&&dupeOk!==$("#d-dish").value.trim().toLowerCase()){dupeOk=$("#d-dish").value.trim().toLowerCase();
      $("#dupe").innerHTML=`<div class="warn">${esc(dupe.who)} is already bringing <b>${esc(dupe.dish)}</b>. Tap <b>${ed?"Save dish":"Add my dish"}</b> again to add it anyway.</div>`;
      toast("That dish is already on the table");return}
    const body={cat,newCat:$("#d-newcat").value.trim(),dish:$("#d-dish").value.trim(),who:whoIn?whoIn.value.trim():(ed?.who||who?.name||""),serves:+$("#d-serves").value||"",note:$("#d-note").value.trim(),tags:[...f.querySelectorAll(".checks input:checked")].map(x=>x.value),request:!ed&&taking||undefined};
    busy(f,true);
    try{E=await call(ed?"PUT":"POST",evUrl(E.id)+"/items"+(ed?"/"+encodeURIComponent(ed.id):""),body,reqOpts());editing=null;taking=null;render();toast(ed?"Dish updated":"Added. Thanks!")}
    catch(err){toast(err.message);busy(f,false)}}});

document.addEventListener("click",async ev=>{const b=ev.target.closest("button,a");if(!b)return;
  if(b.dataset.copy){copy($("#"+b.dataset.copy).value,"Link copied");return}
  if(b.dataset.edit){editing=b.dataset.edit;taking=null;render();$("#d-dish")?.focus();$("#dishf")?.scrollIntoView({behavior:"smooth",block:"start"});return}
  if(b.dataset.del){if(b.dataset.sure){const gone=E.items.find(i=>i.id===b.dataset.del);
      try{E=await call("DELETE",evUrl(E.id)+"/items/"+encodeURIComponent(b.dataset.del),null,reqOpts());if(editing===b.dataset.del)editing=null;render();
      toast("Removed",gone?{label:"Undo",fn:async()=>{try{E=await call("POST",evUrl(E.id)+"/items",{cat:gone.cat,dish:gone.dish,who:gone.who,serves:gone.serves||"",note:gone.note,tags:gone.tags},reqOpts());render();toast("Put back")}catch(err){toast(err.message)}}}:null)}
      catch(err){toast(err.message)}}else{b.dataset.sure=1;b.textContent="Sure?";setTimeout(()=>{if(b.isConnected){delete b.dataset.sure;b.textContent="Remove"}},3000)}return}
  if(b.id==="cancel"){editing=null;taking=null;render();return}
  if(b.dataset.take){taking=b.dataset.take;editing=null;render();$("#dishf")?.scrollIntoView({behavior:"smooth",block:"start"});$("#d-dish")?.focus({preventScroll:true});return}
  if(b.dataset.vote){try{E=await call("POST",evUrl(E.id)+"/requests/"+encodeURIComponent(b.dataset.vote)+"/vote",{},reqOpts());render()}catch(err){toast(err.message)}return}
  if(b.dataset.rdel){if(b.dataset.sure){try{E=await call("DELETE",evUrl(E.id)+"/requests/"+encodeURIComponent(b.dataset.rdel),null,reqOpts());render();toast("Request removed")}catch(err){toast(err.message)}}else{b.dataset.sure=1;b.textContent="Sure?";setTimeout(()=>{if(b.isConnected){delete b.dataset.sure;b.textContent="Remove"}},3000)}return}
  if(b.id==="notme"){const all=ls.get("potluck-me",{});delete all[E.id];ls.set("potluck-me",all);try{E=await call("GET",evUrl(E.id),null,reqOpts())}catch(e){}render();return}
  if(b.id==="addcat"){const v=$("#f-newcat").value.trim();if(!v)return;$("#cats").insertAdjacentHTML("beforeend",catRow({id:"c"+rid(6),name:v,want:1},true));$("#f-newcat").value="";saveDraft();return}
  if(b.id==="delev"){if(b.dataset.sure){try{await call("DELETE",evUrl(E.id),null,reqOpts());setHostKey(E.id,null);E=null;location.hash="home";toast("Potluck deleted")}catch(err){toast(err.message)}}else{b.dataset.sure=1;b.textContent="Tap again to delete it and all its dishes"}return}
  if(b.id==="summary"){const c=cover(E);const t=[E.title,niceDate(E.date,E.time)+(E.place?" at "+E.place:""),""].concat(c.per.map(p=>p.c.name+" ("+(p.t?p.n.length+"/"+p.t:p.n.length)+"): "+(p.n.map(i=>i.dish+" ("+i.who+")").join(", ")||"nothing yet"))).concat((x=>x.length?["","Requests: "+x.map(r=>r.dish+(r.ask?" from "+r.ask:"")).join(", ")]:[])(reqs().filter(r=>!done(r)))).concat(["","Add yours: "+link("g-"+E.id)]).join("\n");copy(t,"Summary copied");return}});
document.addEventListener("change",ev=>{if(ev.target.id==="d-cat"){const on=ev.target.value==="__new";$("#newcat").hidden=!on;$("#d-newcat").required=on;if(on)$("#d-newcat").focus()}});
function dupeHit(value){if(!E)return null;const v=String(value||"").trim().toLowerCase();
  // While editing, don't warn against your own other dishes.
  return v.length>2?items().find(i=>i.id!==editing&&!(editing&&i.mine)&&(i.dish.toLowerCase().includes(v)||v.includes(i.dish.toLowerCase())))||null:null}
function saveDraft(){if(route.view!=="new")return;
  ls.set("potluck-draft",{title:$("#f-title")?.value||"",date:$("#f-date")?.value||"",time:$("#f-time")?.value||"",
    place:$("#f-place")?.value||"",notes:$("#f-notes")?.value||"",guestCats:!!$("#f-gcats")?.checked,
    cats:[...document.querySelectorAll(".catrow")].map(r=>({id:r.dataset.id,name:r.querySelector(".cn").value,
      want:Math.max(0,Math.min(20,Math.round(+r.querySelector(".cw").value)||0)),on:r.querySelector("[type=checkbox]").checked}))})}
document.addEventListener("input",ev=>{
  if(ev.target.closest&&ev.target.closest("#evf"))saveDraft();
  if(ev.target.id!=="d-dish"||!E)return;
  dupeOk="";const dc=$("#dishcount");if(dc)dc.textContent=ev.target.value.length+"/80";
  const hit=dupeHit(ev.target.value);
  $("#dupe").innerHTML=hit?`<div class="warn">${esc(hit.who)} is already bringing <b>${esc(hit.dish)}</b>. Maybe pick something else?</div>`:""});
document.addEventListener("change",ev=>{if(ev.target.closest&&ev.target.closest("#evf"))saveDraft()});
addEventListener("hashchange",()=>{go();scrollTo(0,0)});

// Load site settings (share-link address, create code) before the first view
fetch("/api/config").then(r=>r.json()).then(c=>{config={...config,...c}}).catch(()=>{}).finally(go);
}
