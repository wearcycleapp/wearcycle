/* Wearcycle app: UI, camera, Supabase storage and Claude calls. Pure scoring rules live in logic.js. */
'use strict';
const APP_VERSION='1.83.0';
const {PALETTES,paletteOf,CATS,CAT,ACCESSORY,GARMENT,OCCASIONS,OCC,COND,FORM,COLORS,colorName,DAY,
  daysSince,notPicked,isActive,primary,effectiveOccasions,eligible,coreOf,scoreOutfit,makeRng,suggest,swapCandidates,careFlags,gaps,versatility,
  warmthOf,rainReady,wxFeel,wxWet,needsLayer,needsBase,layeredOver,SEASONS,seasonPlan,seasonChecklist,seasonRotation,HOLIDAYS,upcomingHolidays,STYLES,STYLE_IDS,setDept,styleDesc,pieceStyles,learnStyles,essentials,canOpen,canUnder,needsBelt,beltPool,washEvery,NOWASH,repairOk,REPAIR_OCC,DRESS_CODES,setDressCode,workOk,formalOk,midLayer,coatOk}=WardrobeLogic;

/* ---------- small helpers ---------- */
const $=s=>document.querySelector(s);
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const LS={get(k){try{return JSON.parse(localStorage.getItem(k));}catch(e){return null;}},set(k,v){try{localStorage.setItem(k,JSON.stringify(v));return true;}catch(e){return false;}},del(k){try{localStorage.removeItem(k);}catch(e){}}};
const todayISO=()=>{const d=new Date();return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0');};
const tomorrowISO=()=>{const d=new Date();d.setDate(d.getDate()+1);return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0');};
const uuid=()=>(crypto.randomUUID?crypto.randomUUID():'id-'+Date.now().toString(36)+Math.random().toString(36).slice(2,10));
const isEx=it=>String(it.id).startsWith('ex-');
const CLOSE_ICON='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18"/></svg>';

/* ---------- configuration ---------- */
const CFG=(()=>{ const c=window.WARDROBE_CONFIG||{}; const saved=LS.get('wardrobe.server')||{};
  return {url:(c.supabaseUrl||saved.url||'').trim(),key:(c.supabaseKey||saved.key||'').trim()}; })();
let sb=null, UID=null, EMAIL='';

/* ---------- state ---------- */
const S={items:new Map(),examples:[],log:[],exLog:[],settings:{checkEvery:30,checkDays:365,unusedDays:730,wx:{on:false}},
  occ:'work',layerMode:'auto',sel:0,viewSet:(LS.get('wearcycle.outfitView')||''),fits:[],fitKey:'',seed:Date.now()%100000,cat:'all',tab:'outfits',
  loaded:false,online:navigator.onLine,fromCache:false,busy:false,installEvt:null};
function allItems(){ return [...S.items.values(),...S.examples]; }
function allLog(){ return S.log.concat(S.exLog); }
function byId(id){ return S.items.get(id)||S.examples.find(e=>e.id===id); }
function ctx(){ return {now:Date.now()+(S.when?864e5:0),log:allLog(),wx:wxForScore(),palette:S.settings.palette||'any',paletteColors:S.settings.paletteCustom||[],suits:S.settings.suits||null,style:styleTarget(S.occ),theme:themeNow()}; }
/* ---------- seasons and holidays ---------- */
// Country for country-specific holidays: the weather place's country, else the phone's time zone, else the language region.
const CA_TZ=/^America\/(Toronto|Montreal|Vancouver|Edmonton|Winnipeg|Regina|Halifax|St_Johns|Moncton|Glace_Bay|Goose_Bay|Whitehorse|Dawson|Dawson_Creek|Fort_Nelson|Creston|Iqaluit|Rankin_Inlet|Resolute|Cambridge_Bay|Inuvik|Yellowknife|Swift_Current|Atikokan|Blanc-Sablon|Nipigon|Thunder_Bay|Rainy_River|Pangnirtung)$/;
function region(){ const w=wxSet(); if(w.on&&w.cc) return String(w.cc).toUpperCase();
  let tz=''; try{ tz=Intl.DateTimeFormat().resolvedOptions().timeZone||''; }catch(e){}
  if(CA_TZ.test(tz)) return 'CA'; if(/^(America\/(New_York|Chicago|Denver|Phoenix|Los_Angeles|Anchorage|Detroit|Boise|Indiana|Kentucky)|Pacific\/Honolulu)/.test(tz)) return 'US';
  return (((navigator.language||'').split('-')[1])||'').toUpperCase(); }
function holidaysOff(){ return S.settings.holidaysOff||[]; }
function holidaysSoon(days){ return upcomingHolidays(Date.now(),days,region(),holidaysOff()); }
function themeNow(){ if(!S.theme) return null; const h=holidaysSoon(30).find(x=>x.id===S.theme); return h?{label:h.label,colors:h.colors,formality:h.formality}:null; }
function fmtDay(iso){ return new Date(iso+'T12:00').toLocaleDateString(I18N.locale,{month:'long',day:'numeric'}); }
function whenLabel(n){ return n===0?'Today':n===1?'Tomorrow':'In '+n+' days'; }
function miniBoard(o){ const cells=flCells(o).map(c=>`<span class="fl ${c.small?'small':''} ${c.it.cut?'iscut':''}" style="left:${c.x}%;top:${c.y}%;width:${c.w}%;height:${c.h}%">${flVisual(c.it)}</span>`).join('');
  return `<span class="flatlay mini">${cells}</span>`; }
/* ---------- styles ----------
   Picked styles (up to three, plus looks learned from photos) guide Work and Going out; Work can have its own.
   With nothing picked, the style is learned from what was worn (5+ logged outfits in 120 days), at half weight.
   Sport, home, chores and formal follow their own rules, so no style target applies there. */
const STYLE_OCC=['work','out'];
function styleSet(){ const st=S.settings.style||(S.settings.style={pick:[],work:[]}); st.pick=st.pick||[]; if(!Array.isArray(st.work)) st.work=st.work?[st.work]:[]; return st; }
function looks(){ return S.settings.looks||(S.settings.looks=[]); }
function styleName(k){ return STYLES[k]?STYLES[k].label:(looks().find(l=>l.id===k)||{}).label||''; }
function learned(){ return learnStyles(allItems().filter(isActive),allLog(),Date.now()); }
function targetOf(keys,weight,isLearned){ const ids=keys.filter(k=>STYLES[k]), lk=looks().filter(l=>keys.includes(l.id));
  if(!ids.length&&!lk.length) return null; return {ids,looks:lk,weight,learned:!!isLearned,label:styleName(keys[0])}; }
function styleTarget(occ){
  if(!STYLE_OCC.includes(occ)) return null;
  const today=dayStyles(occ);
  if(today.length>=2&&S.styleToday==='rotate'){ const k=rotateStyle(); if(k) return targetOf([k],2); }
  if(today.length>=2&&S.styleToday&&today.includes(S.styleToday)) return targetOf([S.styleToday],2);
  const st=styleSet(); const keys=occ==='work'&&st.work.length?st.work:st.pick;
  if(keys.length) return targetOf(keys,1);
  const l=learned(); return l.ids.length?targetOf(l.ids,0.5,true):null;
}
// Rotate: a different style each day. Candidates are your picked styles (2+), otherwise styles you own 3+ pieces of.
// Picks the one worn least in the last 6 days (by each logged outfit's main style); ties follow the date.
function dayStyles(occ){ const st=styleSet(); const list=(occ||S.occ)==='work'&&st.work.length?st.work:st.pick;
  return list.filter(k=>STYLES[k]||looks().some(l=>l.id===k)); }
function rotateCands(){ return dayStyles(); }
function rotateStyle(){
  const c=rotateCands(); if(!c.length) return null; const now=Date.now(), used={};
  for(const e of allLog()){ if(WardrobeLogic.daysSince(e.date,now)>6) continue; const cnt={};
    for(const id of e.items||[]){ const it=byId(id); if(!it||!['top','bottom','onepiece','outerwear','shoes'].includes(it.cat)) continue;
      for(const k of c) if(STYLES[k]?pieceStyles(it).includes(k):WardrobeLogic.lookMatch(it,looks().find(l=>l.id===k)||{})) cnt[k]=(cnt[k]||0)+1; }
    const top=Object.entries(cnt).sort((a,b)=>b[1]-a[1])[0]; if(top) used[top[0]]=(used[top[0]]||0)+1; }
  const day=Math.floor(now/864e5);
  return c.map((k,i)=>[k,used[k]||0,(i-day%c.length+c.length)%c.length]).sort((a,b)=>a[1]-b[1]||a[2]-b[2])[0][0];
}
function setStyleToday(k){ keepFits(); S.styleToday=k||undefined; LS.set('wearcycle.styleDay',{day:todayISO(),k:k||''}); refit(); }
/* Switching occasion or style (v1.75.0, owner 2026-11-29: "When switching styles in the main screen, the app has a long
   delay responding"). Going out on a cold day with 150 pieces took 3 to 4 s on a 4x slower CPU before anything moved.
   Now the choice shows at once with "Finding outfits…" and the outfits are worked out after that frame; the outfits of
   the last 8 occasion and style choices are kept, so going back to one is instant. They are reused only when nothing
   else changed: the same fitKeyNow, day, "New ideas" seed, outfit log and wear dates. */
const FITS_SEEN=new Map(); let REFIT=0;
function seenKey(){ let h=5381; const L=allLog(); const w=L.slice(0,30).map(e=>e.id+e.date+(e.items||[]).join(',')).join(';')+'|'+allItems().map(i=>i.id+(i.lastWorn||'')+(i.worn||0)).join(';');
  for(let k=0;k<w.length;k++) h=((h<<5)+h+w.charCodeAt(k))|0; return fitKeyNow()+'#'+S.seed+'#'+todayISO()+'#'+L.length+'#'+h; }
function keepFits(){ if(!S.fits||!S.fitKey||S.pin||S.fitKey!==fitKeyNow()) return; const k=seenKey(); FITS_SEEN.delete(k);
  FITS_SEEN.set(k,{fits:S.fits,missing:S.missing}); while(FITS_SEEN.size>8) FITS_SEEN.delete(FITS_SEEN.keys().next().value); }
function refit(){ const job=++REFIT, c=!S.pin&&FITS_SEEN.get(seenKey());
  if(c){ S.fits=c.fits; S.missing=c.missing; S.fitKey=fitKeyNow(); S.sel=0; renderOutfits(); return; }
  S.fitKey=''; const box=$('#fits'); if(!box||!box.getClientRects().length){ renderOutfits(); return; }
  document.querySelectorAll('#occChips .occ').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.occ===S.occ&&!S.theme))); renderStyleChips(); renderCtx(); const sh=$('#styleHint'); if(sh) sh.hidden=true; /* its note describes the outfits being replaced */
  box.setAttribute('aria-busy','true'); box.classList.add('busy'); if(!box.querySelector('.fitsbusy')) box.insertAdjacentHTML('afterbegin','<p class="fitsbusy" role="status">Finding outfits…</p>');
  requestAnimationFrame(()=>setTimeout(()=>{ if(job!==REFIT) return; box.removeAttribute('aria-busy'); box.classList.remove('busy'); renderOutfits(); },0)); }
function styleCur(){ const keys=STYLE_OCC.includes(S.occ)?dayStyles():[]; return keys.length>1&&(S.styleToday==='rotate'||keys.includes(S.styleToday))?S.styleToday:''; }
// The style choices live in the More sheet (v1.83.0). This keeps them in S.styleOpts, writes the note under the occasions,
// and, on wide screens, shows the chosen style after the occasion tabs (phones: in the day line, renderCtx).
function renderStyleChips(){
  const hint=$('#styleHint'), now=$('#styleNow'); if(!now) return;
  const keys=STYLE_OCC.includes(S.occ)?dayStyles():[];
  if(keys.length<2){ S.styleOpts=null; now.innerHTML=''; if(hint) hint.hidden=true; return; }
  const cur=styleCur();
  if(hint){ const r=cur==='rotate'?rotateStyle():(STYLES[cur]?cur:null);
    const top=S.fits&&S.fits[0]; const short=r&&STYLES[r]&&top&&top.style!==r;
    const msg=(cur==='rotate'&&r?'Rotating styles: today is '+styleName(r)+'.':'')+(short?(cur==='rotate'?' ':'')+'Not enough '+STYLES[r].label+' pieces for a full outfit, so these are the closest.':'');
    hint.hidden=!msg; hint.textContent=msg; }
  const all=[['','All my styles'],['rotate','Rotate']].concat(keys.map(k=>STYLES[k]?[k,STYLES[k].label]:[k,styleName(k),1]));
  const c=cur&&all.find(x=>x[0]===cur);
  now.innerHTML=c&&dirB()?`<button class="stylenow" data-act="adjust" aria-haspopup="dialog"><span>Style</span> <b${c[2]?' data-notr':''}>${esc(c[1])}</b></button>`:'';
  S.styleOpts={all,cur,msg:hint&&!hint.hidden?hint.textContent:''};
}
/* Phones (v1.83.0, UX plan phase 3, owner approved 2026-12-30): one button says what the outfits are for: the occasion
   (or the holiday), then the day, the weather and a chosen style. It opens "What are you dressing for?" with Today or
   Tomorrow, the six occasions and the weather. The app already opens on the occasion of the day (defaultOcc), so most
   mornings nobody taps it. The button element stays in the page (only its text changes), so focus returns to it. */
function wxText(d){ return tdeg(d.tempMin).replace(/[CF]$/,'')+'–'+tdeg(d.tempMax)+(d.snow?' · snow':d.rain?' · rain':''); }
function weekday(k){ const d=new Date(); if(k) d.setDate(d.getDate()+k); return d.toLocaleDateString(I18N.locale,{weekday:'long'}); }
function renderCtx(){ const b=$('#ctxBtn'); if(!b) return; if(dirB()){ b.innerHTML=''; return; }
  const th=themeNow(), d=wxOn()&&wxDay(), st=styleCur();
  b.innerHTML=`<span class="co"><span>${th?th.label:OCC[S.occ].label}</span>${CHEV_D}</span><span class="cs">${S.when?`<span>Tomorrow</span>`:''}<span data-notr>${esc(dayName())}</span>${d?`<span class="cw">${WX_ICON}<span>${wxText(d)}</span></span>`:''}${st?`<span${STYLES[st]||st==='rotate'?'':' data-notr'}>${esc(st==='rotate'?'Rotate':styleName(st))}</span>`:''}</span>`; }
function openCtx(){ const on=wxOn(), W=on?[WXC.data,WXC.tom]:[], d=on&&wxDay();
  openSheet(`<div class="ctxsheet">${sheetHead('What are you dressing for?')}
    <div class="field"><span class="lab">Day</span><div class="daypick" role="group" aria-label="Day">${['Today','Tomorrow'].map((l,k)=>`<button type="button" data-when="${k}" aria-pressed="${(S.when||0)===k}"><b>${l}</b><span class="d"><span data-notr>${esc(weekday(k))}</span>${W[k]?`<span>${wxText(W[k])}</span>`:''}</span></button>`).join('')}</div></div>
    <div class="field"><span class="lab">Occasion</span><div class="occpick" role="group" aria-label="Occasion">${OCCASIONS.map(o=>`<button type="button" data-occ="${o.id}" aria-pressed="${S.occ===o.id&&!S.theme}">${o.label}</button>`).join('')}</div></div>
    <div class="mlist"><button type="button" data-wx="edit">${WX_ICON}<span class="t">Weather</span><span class="v">${d?`${tdeg(d.tempMin).replace(/[CF]$/,'')}–${tdeg(d.tempMax)}, <span>${esc(d.sky)}</span>`:on?'…':'Off'}</span>${CHEV_R}</button></div></div>`); }
function styleKey(){ const t=styleTarget(S.occ); return t?(t.ids.join(',')+'/'+t.looks.map(l=>l.id).join(',')+'/'+t.weight):'-'; }
function canWrite(){ return S.online && !!sb; }
function cacheKey(){ return 'wardrobe.cache.'+UID; }
function saveCache(){ if(!UID) return; LS.set(cacheKey(),{items:[...S.items.values()].map(cleanBodyWithId),log:S.log.slice(0,200),settings:S.settings,at:Date.now()}); }
function cleanBody(it){ const b={}; for(const [k,v] of Object.entries(it)) if(k!=='id' && !k.startsWith('_') && v!==undefined) b[k]=v; return b; }
function cleanBodyWithId(it){ return Object.assign({id:it.id},cleanBody(it)); }

/* ---------- toast ---------- */
// ms 0 keeps the message until it is closed (used for failures the person should read).
// msg may be a list of sentences: each goes in its own text node, so each is translated by exact match.
let UNDO=null; // what the toast's Undo button does (v1.81.0)
function toast(msg,ms,undo){ UNDO=undo||null; const r=$('#toastRoot'); const txt=Array.isArray(msg)?msg.filter(Boolean).map(m=>`<span class="tp">${esc(m)}</span>`).join(' '):esc(msg);
  r.innerHTML=ms===0?`<div class="toast sticky"><span>${txt}</span><button type="button" class="toastx" data-toastx="1" aria-label="Close">${CLOSE_ICON}</button></div>`:`<div class="toast${undo?' act':''}">${undo?`<span>${txt}</span><button type="button" class="toastu" data-undo="1">Undo</button>`:txt}</div>`;
  const ct=document.querySelector('#camRoot .cam .top:not([hidden])'); if(ct&&r.firstElementChild) r.firstElementChild.style.top=Math.round(ct.getBoundingClientRect().bottom+8)+'px'; // in the camera: just under its top bar, whatever its height (Phase 13)
  clearTimeout(toast.t); if(ms!==0) toast.t=setTimeout(()=>{r.innerHTML='';},ms||2800); }

/* ---------- glyphs and visuals ---------- */
const GLYPH={
  top:'<path d="M17 7 8 12l3 8 4-2v22h18V18l4 2 3-8-9-5c-1 3-4 5-7 5s-6-2-7-5Z"/>',
  bottom:'<path d="M14 6h20l2 36h-9l-3-23-3 23h-9L14 6Z"/>',
  onepiece:'<path d="M19 6h10l-1 8 8 28H12l8-28-1-8Z"/>',
  outerwear:'<path d="M17 5 9 9 5 38h6l3-15v21h20V23l3 15h6l-4-29-8-4-7 10-7-10Z"/><path d="M17 5l3 12 4-2M31 5l-3 12-4-2M24 15v29" fill="none" stroke-width="1.4"/><circle cx="26.5" cy="26" r="1.3"/><circle cx="26.5" cy="33" r="1.3"/>',
  shoes:'<path d="M5 32c0-7 2-13 4-15h8c0 4 4 7 9 8l12 3c4 1 5 5 5 7H5v-3Z"/>',
  socks:'<path d="M16 4h13v20l9 8c3 3 1 10-5 10-2 0-4-1-5-2L15 31c-2-2-3-4-3-7V8c0-2 2-4 4-4Z"/>',
  watch:'<rect x="19" y="4" width="10" height="40" rx="3"/><circle cx="24" cy="24" r="10"/>',
  belt:'<rect x="3" y="19" width="42" height="10" rx="2"/><rect x="17" y="16" width="11" height="16" rx="2" fill="none" stroke-width="2.5"/>',
  hat:'<path d="M9 31c0-10 7-17 15-17s15 7 15 17Z"/><rect x="3" y="30" width="42" height="5" rx="2"/>',
  bag:'<path d="M9 18h30l-3 24H12L9 18Z"/><path d="M18 18v-4a6 6 0 0 1 12 0v4" fill="none" stroke-width="2.5"/>',
  other:'<circle cx="24" cy="24" r="13"/>'};
// A piece can keep its own shade of a named color (items.body.shades {color: "#rrggbb"}, v1.74.0, owner approved
// 2026-11-26): it is drawn everywhere the piece is drawn; outfit rules keep using the named color (the nearest of the 19).
function shadeOf(it,k){ const h=it&&it.shades&&it.shades[k]; return /^#[0-9a-f]{6}$/i.test(h||'')?h:(COLORS[k]?COLORS[k].hex:'#9aa3ad'); }
function hexLab(h){ return rgb2lab(parseInt(h.slice(1,3),16),parseInt(h.slice(3,5),16),parseInt(h.slice(5,7),16)); }
function glyph(it){ const c=COLORS[primary(it)]?shadeOf(it,primary(it)):'#9aa3ad'; return `<svg class="glyph" viewBox="0 0 48 48" aria-hidden="true" fill="${c}" stroke="rgba(120,130,140,.55)" stroke-width="1.2" stroke-linejoin="round">${GLYPH[it.cat]||GLYPH.other}</svg>`; }
function thumbSrc(it){ return it.thumb||it._localUrl||''; }
function visual(it){ const src=thumbSrc(it); return src?`<img src="${esc(src)}" alt="${esc(it.name)}" loading="lazy" class="${it.box?'fitted':'cover'}"${enhanceOn()&&it.thumb&&!it.adjusted?` data-enh="${esc(it.id)}"`:''}>`:glyph(it); }
/* Photo enhancement, on screen only (stored photos are never changed; Claude and color detection see the originals).
   Cut-outs: exposure is corrected toward the brightness of the piece's own main color (a black tee stays black,
   a white shirt becomes white instead of grey), gain limited to 0.85x to 1.6x, then a gentle S-curve for contrast and
   +8% saturation. Photos with a background (thumbnails): levels stretched from the 1st to 99th percentile, with the
   black point capped at 25 and the white point at 215 so nothing is pushed hard, then the same contrast curve. */
function enhanceOn(){ return S.settings.enhance!==false; }
const ENH=new Map();
function colorLum(name){ const c=COLORS[name]; if(!c) return null; const h=c.hex, v=[1,3,5].map(i=>parseInt(h.slice(i,i+2),16)); return (0.2126*v[0]+0.7152*v[1]+0.0722*v[2])/255; }
function enhanceData(d,opts){
  const lum=i=>0.2126*d[i]+0.7152*d[i+1]+0.0722*d[i+2]; const hist=new Uint32Array(256); let n=0;
  for(let i=0;i<d.length;i+=4){ if(opts.mask&&d[i+3]<128) continue; hist[Math.round(lum(i))]++; n++; }
  if(n<50) return false;
  const pct=q=>{ let acc=0; for(let v=0;v<256;v++){ acc+=hist[v]; if(acc>=n*q) return v; } return 255; };
  const lut=new Float32Array(256);
  if(opts.mask){ const med=pct(0.5)/255, target=opts.target;
    const gain=target!=null&&med>0.02?Math.min(1.6,Math.max(0.85,target/med)):(med<0.3?Math.min(1.3,0.38/Math.max(med,0.05)):1);
    for(let v=0;v<256;v++) lut[v]=Math.min(1,v/255*gain); }
  else { const lo=Math.min(25,pct(0.01)), hi=Math.max(215,pct(0.99)); for(let v=0;v<256;v++) lut[v]=Math.min(1,Math.max(0,(v-lo)/(hi-lo))); }
  for(let v=0;v<256;v++){ const x=lut[v]; lut[v]=255*(x+0.12*(x-0.5)*(1-Math.abs(2*x-1))); } // gentle S-curve: midtone contrast +12%, black and white points unchanged
  for(let i=0;i<d.length;i+=4){ if(opts.mask&&d[i+3]===0) continue;
    let r=lut[d[i]],g=lut[d[i+1]],b=lut[d[i+2]]; const y=0.2126*r+0.7152*g+0.0722*b;
    d[i]=y+(r-y)*1.08; d[i+1]=y+(g-y)*1.08; d[i+2]=y+(b-y)*1.08; }
  return true;
}
async function enhanceBlob(blob,opts){
  const src=await decode(blob); const c=document.createElement('canvas'); c.width=src.width; c.height=src.height; const x=c.getContext('2d',{willReadFrequently:true});
  x.drawImage(src,0,0); if(src.close) src.close(); const im=x.getImageData(0,0,c.width,c.height);
  if(!enhanceData(im.data,opts)) return blob; x.putImageData(im,0,0);
  return await new Promise(r=>c.toBlob(b=>r(b||blob),opts.mask?'image/webp':'image/jpeg',0.9));
}
async function enhanceImg(img){
  const it=byId(img.dataset.enh); if(!it||!it.thumb||img.dataset.enhDone) return; img.dataset.enhDone='1';
  const key=it.id+'|'+it.thumb.length+'|'+it.thumb.slice(-24);
  let u=ENH.get(key); if(!u){ try{ const b=await (await fetch(it.thumb)).blob(); u=URL.createObjectURL(await enhanceBlob(b,{mask:false})); ENH.set(key,u); }catch(e){ return; } }
  if(img.isConnected&&!img.classList.contains('cut')&&!img.dataset.sharp) img.src=u;
}
new MutationObserver(()=>{ if(!enhanceOn()) return; document.querySelectorAll('img[data-enh]:not([data-enh-done])').forEach(enhanceImg); }).observe(document.documentElement,{childList:true,subtree:true});

/* ---------- images ---------- */
async function decode(blob){
  try{ return await createImageBitmap(blob,{imageOrientation:'from-image'}); }
  catch(e){ return await new Promise((res,rej)=>{ const im=new Image(); im.onload=()=>res(im); im.onerror=rej; im.src=URL.createObjectURL(blob); }); }
}
function drawScaled(src,max){ const w=src.width||src.videoWidth,h=src.height||src.videoHeight,k=Math.min(1,max/Math.max(w,h));
  const cv=document.createElement('canvas'); cv.width=Math.round(w*k); cv.height=Math.round(h*k); cv.getContext('2d').drawImage(src,0,0,cv.width,cv.height); return cv; }
async function prepare(blob){ // -> {full: Blob (<=2048px, enough detail to zoom), med: Blob (1024px copy, null when the photo is no larger), thumb: dataURL (<=256px)}
  const src=await decode(blob);
  const full=await new Promise(r=>drawScaled(src,2048).toBlob(r,'image/jpeg',0.85));
  const med=Math.max(src.width||0,src.height||0)>1024?await new Promise(r=>drawScaled(src,1024).toBlob(r,'image/jpeg',0.82)):null;
  const thumb=drawScaled(src,256).toDataURL('image/jpeg',0.72);
  if(src.close) src.close();
  return {full,med,thumb};
}
// Crops a photo to Claude's box around the garment, padded and squared so the whole piece fills a tile.
function validBox(b){ return Array.isArray(b)&&b.length===4&&b.every(v=>typeof v==='number'&&v>=0&&v<=1)&&b[2]-b[0]>0.05&&b[3]-b[1]>0.05; }
async function cropThumb(blob,box,max,info){
  const src=await decode(blob); const W=src.width,H=src.height;
  let x0=box[0]*W,y0=box[1]*H,x1=box[2]*W,y1=box[3]*H; const pad=0.06*Math.max(x1-x0,y1-y0);
  x0-=pad; y0-=pad; x1+=pad; y1+=pad;
  const side=Math.min(Math.max(x1-x0,y1-y0),W,H), cx=(x0+x1)/2, cy=(y0+y1)/2;
  const sx=Math.max(0,Math.min(W-side,cx-side/2)), sy=Math.max(0,Math.min(H-side,cy-side/2));
  const out=Math.min(max||320,Math.round(side)); if(info) info.px=out; const cv=document.createElement('canvas'); cv.width=cv.height=out;
  cv.getContext('2d').drawImage(src,sx,sy,side,side,0,0,out,out); if(src.close) src.close();
  return cv.toDataURL('image/jpeg',0.8);
}
async function shrink(blob,max){ const src=await decode(blob); const b=await new Promise(r=>drawScaled(src,max).toBlob(r,'image/jpeg',0.82)); if(src.close) src.close(); return b; }
function blobToBase64(blob){ return new Promise((res,rej)=>{ const r=new FileReader(); r.onload=()=>res(String(r.result).split(',')[1]); r.onerror=rej; r.readAsDataURL(blob); }); }
const signed=new Map();
async function fullPhotoUrl(path){
  const c=signed.get(path); if(c && c.exp>Date.now()) return c.url;
  const {data,error}=await sb.storage.from('photos').createSignedUrl(path,3600);
  if(error||!data) return '';
  signed.set(path,{url:data.signedUrl,exp:Date.now()+3500e3}); return data.signedUrl;
}
async function uploadPhoto(blob,path=UID+'/'+uuid()+'.jpg'){
  const {error}=await sb.storage.from('photos').upload(path,blob,{contentType:'image/jpeg',upsert:false});
  if(error){ toast('Photo upload failed ('+(error.message||'unknown error')+'). The item was saved without the full photo.',4500); return null; }
  return path;
}
function removePhoto(path){ if(path&&sb) sb.storage.from('photos').remove([path]).catch(()=>{}); }
// The 1024px copy stored next to each photo (v1.62.1, owner 2026-11-01): items.body.med, "<photo name>-1024.jpg", or the
// photo itself when it is no larger than 1024px. Devices read it instead of the full photo when a picture needs more
// than the thumbnail (medUrl); the zoom viewer and cut-outs keep using the full photo. Removing a photo removes its copy.
const medPath=photo=>String(photo).replace(/\.[a-z0-9]+$/i,'')+'-1024.jpg';
async function uploadMed(photo,blob){ if(!photo) return null; if(!blob) return photo;
  const path=medPath(photo); const {error}=await sb.storage.from('photos').upload(path,blob,{contentType:'image/jpeg',upsert:false});
  return !error||error.status===409||error.statusCode==='409'||/exist|duplicate/i.test(error.message||'')?path:null; }
// A photo and its 1024px copy upload side by side (v1.69.2): the copy's name comes from the photo's, so neither waits for
// the other. If the photo fails, its copy is removed again.
async function uploadPhotoMed(blob,med){ const path=UID+'/'+uuid()+'.jpg';
  const [ph,m]=await Promise.all([uploadPhoto(blob,path),uploadMed(path,med)]);
  if(!ph){ if(m&&m!==path) removePhoto(m); return {path:null,med:null}; } return {path:ph,med:m}; }
function removePhotoFiles(photo){ if(photo&&sb) sb.storage.from('photos').remove([photo,medPath(photo)]).catch(()=>{}); }

/* ---------- Claude (through the Supabase Edge Function) ---------- */
const PRIVACY_V='2026-10-07'; // bump when the privacy notice changes in a way people should see again
function claudeOn(){ return S.settings.claude!==false; }
async function callClaude(task,payload){
  if(!claudeOn()) throw {friendly:'AI features are off. Turn them on in Settings, under Privacy and your data.'};
  if(!canWrite()) throw {friendly:'You are offline. This needs a connection.'};
  const {data,error}=await sb.functions.invoke('claude',{body:Object.assign({task,lang:I18N.lang},payload)});
  if(error){
    let status=error.context&&error.context.status, detail='';
    try{ const j=await error.context.json(); detail=j&&j.error||''; }catch(e){}
    if(status===404) throw {friendly:'Photo reading is not set up yet. Deploy the "claude" function (setup guide, step 5).'};
    if(status===401) throw {friendly:'Your sign-in expired. Sign out and back in.'};
    if(detail==='unknown_task') throw {friendly:'Update the "claude" function in Supabase to the latest index.ts first.'};
    if(detail==='missing_api_key') throw {friendly:'The Anthropic API key is not set on the server (setup guide, step 5).'};
    if(detail==='daily_limit') throw {friendly:'You have reached today\u2019s limit for this feature. It resets tomorrow.'};
    if(status===429||detail==='rate_limited') throw {friendly:'Too many requests right now. Try again in a minute.'};
    throw {friendly:'Could not get an answer'+(detail?' ('+detail+')':'')+'. Try again.'};
  }
  if(!data||data.error) throw {friendly:'Could not read that'+(data&&data.error?' ('+data.error+')':'')+'.'};
  return data.result;
}
const aiMsg=e=>(e&&e.friendly)||(netErr(e)?'The connection dropped. Try again when you are back online.':'Could not get an answer right now. Try again.');
function netErr(e){ const m=String(e&&(e.message||e)||''); return (typeof navigator!=='undefined'&&navigator.onLine===false)||/fetch|network|load failed|timed? ?out|abort/i.test(m); }
// Claude gets a 1024 px copy: enough to read the piece, and it keeps requests small (photos are stored at up to 2048 px).
async function aiTag(blob){ return callClaude('tag',{image:await blobToBase64(await shrink(blob,1024))}); }
async function aiCheck(blob,it){ return callClaude('check',{image:await blobToBase64(await shrink(blob,1024)),name:it.name,category:CAT[it.cat].label}); }
function applyAi(it,res){
  if(res.name) it.name=String(res.name).slice(0,60);
  if(CAT[res.category]) it.cat=res.category;
  if(/\bsocks?\b/i.test(String(res.name||''))) it.cat='socks'; // works even before the server function knows the Socks category
  const cs=(res.colors||[]).filter(c=>COLORS[c]).slice(0,3); if(cs.length) it.colors=cs;
  if(res.formality>=1&&res.formality<=5) it.formality=Math.round(res.formality);
  const oc=(res.occasions||[]).filter(o=>OCC[o]); if(oc.length) it.occ=oc;
  if(res.condition>=1&&res.condition<=5) it.cond=Math.round(res.condition);
  if(res.warmth>=1&&res.warmth<=3) it.warmth=Math.round(res.warmth);
  if(typeof res.graphic==='boolean') it.graphic=res.graphic;
  if(typeof res.waterproof==='boolean') it.rain=res.waterproof;
  applyStyleFields(it,res);
}
async function applyBox(it,blob,box){ if(!validBox(box)) return false; try{ it.thumb=await cropThumb(blob,box); it.box=box.map(v=>Math.round(v*1000)/1000); return true; }catch(e){ return false; } }

/* ---------- weather (Open-Meteo, no key; postal codes via Zippopotam) ---------- */
// Only rounded coordinates (about 1 km) are stored, in your own settings row.
const WXC={data:null,tom:null,busy:false,err:''};
function wxDay(){ return S.when?WXC.tom:WXC.data; } // the forecast for the day on screen (Today or Tomorrow, v1.70.0)
const COUNTRIES=[['CA','Canada'],['US','United States'],['MX','Mexico'],['GB','United Kingdom'],['FR','France'],['DE','Germany'],['ES','Spain'],['IT','Italy'],['PT','Portugal'],['NL','Netherlands'],['BE','Belgium'],['CH','Switzerland'],['AU','Australia'],['NZ','New Zealand'],['BR','Brazil'],['IN','India'],['JP','Japan']];
function wxSet(){ return S.settings.wx||(S.settings.wx={on:false}); }
function wxOn(){ const w=wxSet(); return !!(w.on&&isFinite(w.lat)&&isFinite(w.lon)); }
function wxForScore(){ const d=wxDay(); if(!wxOn()||!d) return null; return {feelMin:d.feelMin,feelMax:d.feelMax,rain:d.rain,snow:d.snow,off:wxSet().off||0}; }
function unitsF(){ const u=wxSet().units; return u?u==='F':/-US$/i.test(navigator.language||''); }
function tdeg(c){ return unitsF()?Math.round(c*9/5+32)+'°F':Math.round(c)+'°C'; }
function hourLabel(h){ return unitsF()?((h%12)||12)+(h<12?' am':' pm'):String(h).padStart(2,'0')+':00'; }
const r2=v=>Math.round(v*100)/100;
function wmo(c){ return c===0||c===1?'Clear':c===2?'Partly cloudy':c===3?'Cloudy':c===45||c===48?'Fog':(c>=51&&c<=57)?'Drizzle':(c>=61&&c<=67)||(c>=80&&c<=82)?'Rain':(c>=71&&c<=77)||c===85||c===86?'Snow':c>=95?'Thunderstorms':'Mixed'; }
async function geocode(q,cc){
  const raw=q.trim(); if(!raw) return null;
  let pc=raw.toUpperCase().replace(/\s+/g,' ');
  if(cc==='CA') pc=pc.replace(/\s/g,'').slice(0,3); else if(cc==='GB') pc=pc.split(' ')[0];
  if(/\d/.test(pc)){ try{ const r=await fetch('https://api.zippopotam.us/'+cc.toLowerCase()+'/'+encodeURIComponent(pc));
    if(r.ok){ const j=await r.json(); const p=j.places&&j.places[0];
      if(p) return {lat:+p.latitude,lon:+p.longitude,label:pc+' · '+String(p['place name']).replace(/\s*\(.*$/,'')+(p['state abbreviation']?', '+p['state abbreviation']:'')}; } }catch(e){} }
  try{ const r=await fetch('https://geocoding-api.open-meteo.com/v1/search?count=1&language=en&format=json&name='+encodeURIComponent(raw)+'&countryCode='+cc);
    if(r.ok){ const j=await r.json(); const p=j.results&&j.results[0]; if(p) return {lat:p.latitude,lon:p.longitude,label:p.name+(p.admin1?', '+p.admin1:'')}; } }catch(e){}
  return null;
}
// Today: from now to 9 pm. Tomorrow (next=true, v1.70.0): 7 am to 9 pm of the next day, from the same 2-day download.
function summarize(j,next){
  const H=j.hourly; const nowLocal=new Date(Date.now()+j.utc_offset_seconds*1000).toISOString().slice(0,13);
  let i0=H.time.findIndex(t=>t.slice(0,13)>=nowLocal); if(i0<0) i0=0;
  if(next){ const d=new Date(H.time[i0].slice(0,10)+'T12:00Z'); d.setUTCDate(d.getUTCDate()+1); const t=d.toISOString().slice(0,10);
    const a=H.time.findIndex(x=>x>=t+'T07'); if(a<0) return null; i0=a; }
  const day=H.time[i0].slice(0,10); let i1=H.time.findIndex(t=>t>=day+'T21'); if(i1<0) i1=H.time.length-1; if(i1<=i0+2) i1=i0+3; i1=Math.min(i1,H.time.length-1);
  const idx=[]; for(let i=i0;i<=i1;i++) idx.push(i);
  const pick=k=>idx.map(i=>H[k][i]).filter(v=>v!=null);
  const feel=pick('apparent_temperature'), temp=pick('temperature_2m'), pp=pick('precipitation_probability'), mm=pick('precipitation'), codes=pick('weather_code'), wind=pick('wind_speed_10m');
  const snow=codes.some(c=>(c>=71&&c<=77)||c===85||c===86);
  const rainProb=pp.length?Math.max(...pp):0, rainMm=mm.reduce((a,b)=>a+b,0);
  const wetFrom=idx.find(i=>(H.precipitation_probability[i]||0)>=50);
  const main=codes.slice().sort((a,b)=>codes.filter(x=>x===b).length-codes.filter(x=>x===a).length)[0];
  return {feelMin:Math.min(...feel),feelMax:Math.max(...feel),tempMin:Math.min(...temp),tempMax:Math.max(...temp),rainProb,rainMm,
    rain:!snow&&(rainProb>=50||rainMm>=1),snow:snow&&(rainProb>=40||rainMm>=0.5),wind:wind.length?Math.max(...wind):0,
    wetFrom:wetFrom!=null?+H.time[wetFrom].slice(11,13):null,from:+H.time[i0].slice(11,13),to:+H.time[i1].slice(11,13),sky:wmo(main),at:Date.now()};
}
async function loadWeather(force){
  const w=wxSet(); if(!wxOn()){ WXC.data=null; return; }
  const key=r2(w.lat)+','+r2(w.lon)+','+todayISO();
  const c=LS.get('wearcycle.wx');
  if(!force&&c&&c.key===key&&c.tom!==undefined&&Date.now()-c.data.at<3600e3){ WXC.data=c.data; WXC.tom=c.tom; return; }
  if(!S.online){ if(c&&c.key===key){ WXC.data=c.data; WXC.tom=c.tom||null; } return; }
  WXC.busy=true; WXC.err=''; if($('#wx')) renderWx();
  try{
    const r=await fetch('https://api.open-meteo.com/v1/forecast?latitude='+r2(w.lat)+'&longitude='+r2(w.lon)+
      '&hourly=temperature_2m,apparent_temperature,precipitation_probability,precipitation,weather_code,wind_speed_10m&timezone=auto&forecast_days=2');
    if(!r.ok) throw new Error('HTTP '+r.status);
    const j=await r.json(); WXC.data=summarize(j); WXC.tom=summarize(j,true); LS.set('wearcycle.wx',{key,data:WXC.data,tom:WXC.tom});
  }catch(e){ WXC.err='Could not get the forecast right now.'; if(c&&c.key===key){ WXC.data=c.data; WXC.tom=c.tom||null; } }
  WXC.busy=false; S.fitKey=''; renderOutfits();
}
function getPosition(){
  return new Promise((res,rej)=>{ if(!navigator.geolocation){ rej({friendly:'This browser cannot share a location. Enter a postal code instead.'}); return; }
    navigator.geolocation.getCurrentPosition(p=>res({lat:r2(p.coords.latitude),lon:r2(p.coords.longitude)}),
      e=>rej({friendly:e.code===1?'Location is blocked for this site. Allow it in Chrome (icon left of the address, then Permissions), or enter a postal code.':'Your location could not be found. Try again or enter a postal code.'}),
      {enableHighAccuracy:false,timeout:12000,maximumAge:1800e3}); });
}
async function refreshGps(){ // keeps "my location" current when permission is already granted; never prompts on its own
  const w=wxSet(); if(!w.on||w.mode!=='gps'||!navigator.permissions) return;
  try{ const st=await navigator.permissions.query({name:'geolocation'}); if(st.state!=='granted') return;
    const p=await getPosition(); if(Math.abs(p.lat-w.lat)>0.05||Math.abs(p.lon-w.lon)>0.05){ Object.assign(w,p); queueSettingsSave(); loadWeather(true); } }catch(e){}
}
function saveWx(patch){ Object.assign(wxSet(),patch); saveCache(); queueSettingsSave(); S.fitKey=''; }

/* ---------- flat-lay cut-outs (background removed on the phone, in a background worker) ---------- */
const CUT={worker:null,n:0,pend:{},urls:new Map(),busy:false,failed:{},missing:new Set()};
function bgWorker(){
  if(CUT.worker) return CUT.worker;
  CUT.worker=new Worker('vendor/bgworker.mjs',{type:'module'});
  CUT.worker.onmessage=e=>{ const d=e.data, p=CUT.pend[d.id]; if(!p) return;
    if(d.progress){ if(p.onp) p.onp(d.progress); return; }
    delete CUT.pend[d.id]; if(d.error) p.rej(new Error(d.error)); else p.res(d.blob); };
  CUT.worker.onerror=e=>{ for(const k in CUT.pend){ CUT.pend[k].rej(new Error(e.message||'worker failed')); delete CUT.pend[k]; } CUT.worker=null; };
  return CUT.worker;
}
function removeBg(blob,onp){ return new Promise((res,rej)=>{ const id=++CUT.n; CUT.pend[id]={res,rej,onp};
  bgWorker().postMessage({id,blob,publicPath:new URL('vendor/bgr-data/',location.href).href}); }); }
// Cleans and frames a cut-out: keeps the main piece (and parts at least 8% of its size, like the second shoe of a pair),
// drops faint haze and stray specks left by background removal, trims to the piece, caps at 640 px, saves WebP (PNG fallback).
async function trimAlpha(png){
  const src=await decode(png); const W=src.width,H=src.height;
  const cv=document.createElement('canvas'); cv.width=W; cv.height=H; const g=cv.getContext('2d'); g.drawImage(src,0,0); if(src.close) src.close();
  const img=g.getImageData(0,0,W,H), a=img.data;
  const cs=Math.max(1,Math.ceil(Math.max(W,H)/200)), gw=Math.ceil(W/cs), gh=Math.ceil(H/cs), on=new Uint8Array(gw*gh);
  for(let y=0;y<H;y+=1) for(let x=0;x<W;x+=1){ if(a[(y*W+x)*4+3]>140) on[((y/cs)|0)*gw+((x/cs)|0)]=1; }
  const lab=new Int32Array(gw*gh), sizes=[0]; let n=0;
  for(let i=0;i<on.length;i++){ if(!on[i]||lab[i]) continue; n++; let cnt=0; const st=[i]; lab[i]=n;
    while(st.length){ const j=st.pop(); cnt++; const jx=j%gw, jy=(j/gw)|0;
      for(let dy=-1;dy<=1;dy++) for(let dx=-1;dx<=1;dx++){ const X=jx+dx,Y=jy+dy; if(X<0||Y<0||X>=gw||Y>=gh) continue; const k=Y*gw+X; if(on[k]&&!lab[k]){ lab[k]=n; st.push(k); } } }
    sizes.push(cnt); }
  if(!n) throw new Error('Nothing was found in the photo');
  const big=Math.max(...sizes), keep=sizes.map(c=>c>=big*0.08);
  let x0=W,y0=H,x1=-1,y1=-1;
  for(let y=0;y<H;y++) for(let x=0;x<W;x++){ const p=(y*W+x)*4; if(!a[p+3]) continue; const l=lab[((y/cs)|0)*gw+((x/cs)|0)];
    // pixels outside kept parts (or faint haze) become transparent; nearby edge pixels of kept parts stay
    let k=l&&keep[l]; if(!k&&a[p+3]>40){ const cx=(x/cs)|0, cy=(y/cs)|0; for(let dy=-1;dy<=1&&!k;dy++) for(let dx=-1;dx<=1&&!k;dx++){ const X=cx+dx,Y=cy+dy; if(X>=0&&Y>=0&&X<gw&&Y<gh){ const m=lab[Y*gw+X]; if(m&&keep[m]) k=true; } } }
    if(!k||a[p+3]<=24){ a[p+3]=0; continue; }
    if(x<x0)x0=x; if(x>x1)x1=x; if(y<y0)y0=y; if(y>y1)y1=y; }
  if(x1<0) throw new Error('Nothing was found in the photo');
  g.putImageData(img,0,0);
  const pad=Math.round(0.02*Math.max(x1-x0,y1-y0)); x0=Math.max(0,x0-pad); y0=Math.max(0,y0-pad); x1=Math.min(W-1,x1+pad); y1=Math.min(H-1,y1+pad);
  const w=x1-x0+1,h=y1-y0+1,k=Math.min(1,1024/Math.max(w,h));
  const out=document.createElement('canvas'); out.width=Math.round(w*k); out.height=Math.round(h*k);
  out.getContext('2d').drawImage(cv,x0,y0,w,h,0,0,out.width,out.height);
  let b=await new Promise(r=>out.toBlob(r,'image/webp',0.86)); if(!b||b.type!=='image/webp') b=await new Promise(r=>out.toBlob(r,'image/png'));
  return b;
}
const cutKey=path=>new URL('cutouts/'+path,location.href).href;
// One download per cut-out: every render of the screen asks again, so a request already on its way is shared
// (before v1.53, opening Outfits fetched the same file up to 20 times).
const cutPending=new Map(), cutGone=new Set(); // cutGone: files the server did not return while online (not asked again)
function cutUrl(it){
  if(!it||!it.cut||cutGone.has(it.cut)) return Promise.resolve('');
  if(CUT.urls.has(it.cut)) return Promise.resolve(CUT.urls.get(it.cut));
  if(!cutPending.has(it.cut)){ const key=it.cut; cutPending.set(key,cutLoad(it).finally(()=>cutPending.delete(key))); }
  return cutPending.get(it.cut);
}
async function cutLoad(it){
  let blob=null;
  try{ const c=await caches.open('wearcycle-cutouts'); const hit=await c.match(cutKey(it.cut)); let clean=false;
    if(hit){ blob=await hit.blob(); clean=hit.headers.get('X-Clean')==='2'; }
    if(!blob&&sb&&S.online){ const {data}=await sb.storage.from('photos').download(it.cut); if(data) blob=data; else cutGone.add(it.cut); }
    if(blob&&!clean){ try{ blob=await trimAlpha(blob); }catch(e){} c.put(cutKey(it.cut),new Response(blob,{headers:{'Content-Type':blob.type||'image/webp','X-Clean':'2'}})); } }catch(e){}
  if(!blob) return '';
  if(enhanceOn()&&!it.adjusted){ try{ blob=await enhanceBlob(blob,{mask:true,target:colorLum((it.colors||[])[0])}); }catch(e){} } // v1.80.2: a photo the person adjusted shows as they set it
  const u=URL.createObjectURL(blob); CUT.urls.set(it.cut,u); return u;
}
async function makeCut(it,onp){
  const src=it.photo?await photoBlob(it.photo):await (await fetch(it.thumb)).blob();
  const png=await removeBg(await shrink(src,1600),onp);
  const out=await trimAlpha(png);
  const ext=out.type==='image/webp'?'webp':'png';
  const path=UID+'/'+it.id+'-cut-'+Date.now().toString(36)+'.'+ext;
  const {error}=await sb.storage.from('photos').upload(path,out,{contentType:out.type,upsert:false});
  if(error) throw new Error(error.message||'upload failed');
  try{ const c=await caches.open('wearcycle-cutouts'); await c.put(cutKey(path),new Response(out,{headers:{'Content-Type':out.type,'X-Clean':'2'}})); }catch(e){}
  const old=it.cut; if(await patchItem(it.id,{cut:path})){ if(old) removePhoto(old); return true; }
  return false;
}
// A saved cut-out whose file cannot be loaded counts as missing, so it can be made again.
// Pieces whose full photo never uploaded still have the small preview, so the cut-out falls back to that.
function needsCut(it){ return it&&!isEx(it)&&(it.photo||/^data:image/.test(it.thumb||''))&&(!it.cut||CUT.missing.has(it.id))&&isActive(it); }
/* Background job bar (above the tab bar): shows long-running work without blocking the screen. */
function job(text,pct){ const r=$('#jobRoot'); if(!r) return; document.body.classList.toggle('hasjob',!!text); if(!text){ r.innerHTML=''; return; }
  r.innerHTML=`<div class="jobbar"><span class="spin" aria-hidden="true"></span><span class="jt">${esc(text)}</span>${pct!=null?`<span class="jp" aria-hidden="true"><i style="width:${Math.max(4,Math.min(100,pct))}%"></i></span>`:''}</div>`; }
// Cut-outs run one at a time from a queue, so adding more photos while it works simply extends the queue.
CUT.queue=[];
function makeCuts(list,opts){
  opts=opts||{};
  const add=list.filter(needsCut).filter(it=>!CUT.queue.includes(it.id)); 
  if(!add.length){ if(!opts.auto&&!CUT.busy) toast('All these pieces already have cut-outs.'); return; }
  if(!canWrite()){ if(!opts.auto) toast('You are offline. Cut-outs need a connection the first time.'); return; }
  CUT.queue.push(...add.map(it=>it.id)); if(!opts.auto) closeSheet();
  if(!CUT.busy) runCuts();
}
async function runCuts(){
  CUT.busy=true; let n=0, fail=0, lastErr=''; renderOutfits();
  while(CUT.queue.length){
    const id=CUT.queue[0], it=byId(id); const total=n+fail+CUT.queue.length;
    if(it&&needsCut(it)){
      const label='Cut-out '+(n+fail+1)+' of '+total;
      job(label+' · '+it.name,(n+fail)/total*100);
      try{ await makeCut(it,p=>{ if(p&&/fetch/.test(p.k)&&p.tot) job('One-time download of the cut-out tool',100*p.cur/p.tot); else if(p&&/compute|inference/.test(p.k)) job(label+' · '+it.name,(n+fail+0.5)/total*100); }); n++; delete CUT.failed[id]; CUT.missing.delete(id); try{ caches.open('wearcycle-bgr-1').then(c=>c.keys()).then(k=>{ if(k.length) LS.set('wearcycle.bgrFiles',k.length); }); }catch(e){} renderOutfits(); renderCloset(); }
      catch(e){ fail++; lastErr=String(e&&e.message||e); CUT.failed[id]=lastErr; }
    }
    CUT.queue.shift();
  }
  CUT.busy=false; job(''); renderAll();
  if(n||fail) toast(['Made '+n+' cut-out'+(n===1?'':'s')+'.'].concat(fail?[fail+' failed.',cutWhy(lastErr)]:[]),fail?0:5000);
}
function cutWhy(m){
  if(netErr(m)) return 'The connection dropped while getting the cut-out tool (about 100 MB, once). Try again on Wi-Fi.';
  if(/memory|allocat|out of range/i.test(m)) return 'Your phone ran out of memory. Close other apps and try again.';
  if(/upload|storage|bucket/i.test(m)) return 'The cut-out could not be saved. Check your connection and try again.';
  return 'Open the piece and tap Make cut-out to try again.'; }
function autoCuts(list){ if(S.settings.autoCut===false) return; makeCuts(list,{auto:true}); }
// Pieces still marked Review whose automatic cut-out did not happen (a dropped connection, or the app closed while
// the queue waited) are tried again when the app opens: once per piece per session. If the cut-out tool is not on
// the phone yet, this waits for Wi-Fi (or a connection of unknown type) rather than use mobile data for the download.
CUT.retried=new Set();
async function bgrReady(){ try{ const n=+(LS.get('wearcycle.bgrFiles')||0); if(!n) return false; return (await (await caches.open('wearcycle-bgr-1')).keys()).length>=n; }catch(e){ return false; } }
async function retryCuts(){
  if(S.settings.autoCut===false||!canWrite()||CUT.busy) return;
  const list=allItems().filter(it=>it.review&&needsCut(it)&&!CUT.retried.has(it.id)); if(!list.length) return;
  const c=navigator.connection, mobile=c&&(c.type==='cellular'||c.saveData);
  if(mobile&&!(await bgrReady())) return;
  list.forEach(it=>CUT.retried.add(it.id)); makeCuts(list,{auto:true});
}

/* ---------- persistence ---------- */
async function writeItem(it,quiet){
  if(isEx(it)){ const i=S.examples.findIndex(e=>e.id===it.id); if(i>=0) S.examples[i]=it; if(!quiet) renderAll(); return true; }
  if(!canWrite()){ toast('You are offline. Changes need a connection.'); return false; }
  const prev=S.items.get(it.id); S.items.set(it.id,it); if(!quiet) renderAll();
  // A piece already in the closet is updated, never re-created: if it was deleted meanwhile (on another phone, tab or
  // by an earlier tap) the update matches no row, and it stays deleted instead of coming back.
  let error=null;
  if(prev){ const r=await sb.from('items').update({body:cleanBody(it),updated_at:new Date().toISOString()}).eq('id',it.id).select('id'); error=r.error;
    if(!error&&Array.isArray(r.data)&&!r.data.length){ S.items.delete(it.id); saveCache(); renderAll(); toast('This piece was deleted on another phone or tab, so the change was not saved.',5000); return false; } }
  else ({error}=await sb.from('items').upsert({id:it.id,body:cleanBody(it),updated_at:new Date().toISOString()}));
  if(error){ if(prev) S.items.set(it.id,prev); else S.items.delete(it.id); renderAll(); toast('Could not save: '+(error.message||'unknown error'),4500); return false; }
  saveCache(); return true;
}
async function patchItem(id,patch,quiet){ const it=byId(id); if(!it) return false; return writeItem(Object.assign({},it,patch),quiet); }
async function loadRemote(){
  const [it,we,se]=await Promise.all([
    sb.from('items').select('id,body'),
    sb.from('wears').select('id,date,occ,items').order('date',{ascending:false}).limit(400),
    sb.from('settings').select('body').maybeSingle()]);
  const err=it.error||we.error||se.error;
  if(err){ S.fromCache=true; renderAll(); if(S.online) toast('Could not load from the server: '+(err.message||'unknown error'),5000); return; }
  S.items=new Map(it.data.map(r=>[r.id,Object.assign({},r.body,{id:r.id})]));
  S.log=we.data||[]; if(se.data&&se.data.body){ if(!('plan' in se.data.body)) delete S.settings.plan; Object.assign(S.settings,se.data.body); } settingsLoaded();
  { const pl=planGet(), ch=LS.get('wearcycle.occ'); if(pl&&pl.day===todayISO()&&OCC[pl.occ]&&!S.when&&!(ch&&ch.day===todayISO())&&S.occ!==pl.occ){ S.occ=pl.occ; S.fitKey=''; } }
  S.fromCache=false; S.loaded=true; S.loadedAt=Date.now(); saveCache(); renderAll(); loadWeather(); refreshGps(); autoWash(); privacyCheck(); setTimeout(retryCuts,4000);
}
function loadCache(){ const c=LS.get(cacheKey()); if(!c) return false;
  S.items=new Map((c.items||[]).map(r=>[r.id,r])); S.log=c.log||[]; if(c.settings) Object.assign(S.settings,c.settings); settingsLoaded();
  S.loaded=true; S.fromCache=true; return true; }

/* ---------- camera ---------- */
const CAM={stream:null,mode:'single',shots:[],resolve:null,facing:'environment',busy:false};
let guarded=false;
function guard(){ if(!guarded){ try{ history.pushState({wearcycle:1},''); guarded=true; }catch(e){} } }
function inDepth(){ return VW.open || !!CAM.resolve || !!$('#sheetRoot').innerHTML || S.sel!==0 || S.tab!=='outfits'; }
window.addEventListener('popstate',()=>{
  guarded=false;
  if(VW.open){ closeViewer(); if(inDepth()) guard(); return; }
  if(CAM.resolve) closeCamera(CAM.mode==='batch'?CAM.shots:[]);
  else if($('#sheetRoot').innerHTML) closeSheet();
  else if(S.sel!==0){ S.sel=0; renderOutfits(); window.scrollTo(0,0); }
  else if(S.tab==='shop'&&S.shopSec&&!shopWide()){ const from=S.shopSec; S.shopSec=null; renderShop(); const f=document.querySelector(`[data-shopsec="${from}"]`); if(f){ f.focus({preventScroll:true}); f.scrollIntoView({block:'center'}); } }
  else if(S.tab!=='outfits') goTab('outfits');
  else { history.back(); return; } // nothing left to close: let back leave the app
  if(inDepth()) guard();
});
/* Full-size viewer with zoom: pinch, double-tap, mouse wheel or the + and - buttons (1x to 6x); drag to move when
   zoomed. Shows the full photo when there is one (signed URL), with a switch to the cut-out. */
const ZOOM_ICON='<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="M21 21l-4.5-4.5M11 8v6M8 11h6"/></svg>';
const VW={open:false,s:1,x:0,y:0,pts:new Map(),pinch:null,lastTap:0,mode:'photo',it:null};
// A full-screen layer (camera, zoom viewer) over the app and any open sheet: everything behind it is inert while it is
// open, and closing it gives the previous state back (a sheet keeps the app inert). Phase 13, as Phase 12 did for sheets.
function layerOpen(){ const s={}; for(const id of ['appRoot','sheetRoot']){ const el=document.getElementById(id); if(el){ s[id]=el.inert; el.inert=true; } } return s; }
function layerClose(s){ for(const [id,v] of Object.entries(s||{})){ const el=document.getElementById(id); if(el) el.inert=v; } }
const ICON_MINUS='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 12h12"/></svg>';
const ICON_PLUS='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 6v12M6 12h12"/></svg>';
async function openViewer(id){
  const it=byId(id)||(ED&&ED.it); if(!it||!(it.photo||it.cut||thumbSrc(it)||(ED&&ED.preview))) return;
  const again=VW.open; VW.open=true; VW.it=it; if(!again){ VW.opener=document.activeElement; VW.inert=layerOpen(); } VW.mode=it.photo||!it.cut||(ED&&ED.preview&&!id)?'photo':'cut'; guard();
  $('#viewRoot').innerHTML=`<div class="viewer" role="dialog" aria-modal="true" aria-label="${esc(it.name||'')}"><div class="vtop"><b data-notr>${esc(it.name||'')}</b>${it.cut&&(it.photo||it.thumb)?`<div class="vseg"><button data-vmode="photo" aria-pressed="${VW.mode==='photo'}">Photo</button><button data-vmode="cut" aria-pressed="${VW.mode==='cut'}">Cut-out</button></div>`:''}<button class="iconbtn" data-vclose aria-label="Close">${CLOSE_ICON}</button></div>
    <div class="vstage" id="vStage"><img id="vImg" alt="${esc(it.name||'')}" draggable="false"><span class="hint" id="vLoad">Loading…</span></div>
    <div class="vbar"><button class="iconbtn" data-vzoom="-1" aria-label="Zoom out">${ICON_MINUS}</button><input type="range" id="vRange" min="100" max="600" step="10" value="100" aria-label="Zoom"><button class="iconbtn" data-vzoom="1" aria-label="Zoom in">${ICON_PLUS}</button><button class="btn ghost vfit" data-vzoom="0">Fit</button></div><p class="vnote" id="vNote" hidden>This photo has little detail of the piece. For a sharper view, retake it close up so the piece fills the frame (new photos are saved at higher resolution).</p></div>`;
  document.body.style.overflow='hidden'; try{ $('#viewRoot [data-vclose]').focus({preventScroll:true}); }catch(e){} await viewerLoad(); bindViewer();
}
async function viewerLoad(){
  const it=VW.it, img=$('#vImg'); if(!img) return; let u=''; VW.full=false;
  if(VW.mode==='cut'&&it.cut) u=await cutUrl(it);
  else if(ED&&ED.it===it&&ED.preview) u=ED.preview;
  else if(it.photo&&!isEx(it)&&sb){ u=await fullPhotoUrl(it.photo).catch(()=>''); VW.full=!!u; }
  if(!u) u=thumbSrc(it); if(!$('#vImg')) return;
  img.classList.toggle('cut',VW.mode==='cut'); img.onload=()=>{ const l=$('#vLoad'); if(l) l.remove(); viewerFrame(img); }; img.onerror=()=>{ const l=$('#vLoad'); if(l) l.textContent='The photo could not be loaded.'; img.hidden=true; }; img.src=u; viewerSet(1,0,0);
}
// Photos open framed on the piece (Claude's box around it), so a small item in a big photo fills the screen;
// Fit shows the whole photo. A note appears when the photo holds little detail of the piece.
function viewerFrame(img){
  const it=VW.it, st=$('#vStage'), b=VW.full&&validBox(it.box)?it.box:null; const note=$('#vNote'); // only full photos: the thumbnail is already cropped to the box
  const px=Math.round(img.naturalWidth*(b?b[2]-b[0]:1)), py=Math.round(img.naturalHeight*(b?b[3]-b[1]:1));
  if(note) note.hidden=Math.max(px,py)>=700||VW.mode!=='photo';
  if(!b||!st) return viewerSet(1,0,0);
  const W=st.clientWidth,H=st.clientHeight, k=Math.min(W/img.naturalWidth,H/img.naturalHeight), dw=img.naturalWidth*k, dh=img.naturalHeight*k;
  const bw=(b[2]-b[0])*dw, bh=(b[3]-b[1])*dh, sc=Math.min(6,Math.max(1,Math.min(W/(bw*1.15),H/(bh*1.15))));
  viewerSet(sc,-((b[0]+b[2])/2-0.5)*dw*sc,-((b[1]+b[3])/2-0.5)*dh*sc);
}
function viewerSet(s,x,y){ const st=$('#vStage'), img=$('#vImg'); if(!st||!img) return;
  s=Math.min(6,Math.max(1,s)); const W=st.clientWidth, H=st.clientHeight, mx=W*(s-1)/2, my=H*(s-1)/2;
  VW.s=s; VW.x=s===1?0:Math.min(mx,Math.max(-mx,x)); VW.y=s===1?0:Math.min(my,Math.max(-my,y));
  img.style.transform=`translate(${VW.x}px,${VW.y}px) scale(${VW.s})`; const r=$('#vRange'); if(r) r.value=Math.round(VW.s*100); }
// zoom toward a point (px,py relative to the stage centre) so that point stays under the finger
function zoomAt(ns,px,py){ ns=Math.min(6,Math.max(1,ns)); const k=ns/VW.s; viewerSet(ns,px-(px-VW.x)*k,py-(py-VW.y)*k); }
function bindViewer(){
  const st=$('#vStage'); if(!st) return; const rel=e=>{ const r=st.getBoundingClientRect(); return [e.clientX-r.left-r.width/2,e.clientY-r.top-r.height/2]; };
  st.addEventListener("pointerdown",e=>{ try{ st.setPointerCapture(e.pointerId); }catch(err){} VW.pts.set(e.pointerId,rel(e));
    if(VW.pts.size===2){ const [a,b]=[...VW.pts.values()]; VW.pinch={d:Math.hypot(a[0]-b[0],a[1]-b[1]),s:VW.s}; VW.down=null; VW.lastTap=0; }
    else VW.down={t:Date.now(),p:rel(e)}; });
  st.addEventListener('pointermove',e=>{ if(!VW.pts.has(e.pointerId)) return; const prev=VW.pts.get(e.pointerId), cur=rel(e); VW.pts.set(e.pointerId,cur);
    if(VW.pts.size===2&&VW.pinch){ const [a,b]=[...VW.pts.values()]; const d=Math.hypot(a[0]-b[0],a[1]-b[1]); zoomAt(VW.pinch.s*d/Math.max(1,VW.pinch.d),(a[0]+b[0])/2,(a[1]+b[1])/2); }
    else if(VW.pts.size===1&&VW.s>1) viewerSet(VW.s,VW.x+cur[0]-prev[0],VW.y+cur[1]-prev[1]); });
  // double-tap: two quick taps (under 250 ms, moving under 10 px) within 300 ms toggle between fit and 2.5x
  const up=e=>{ const d=VW.down, p=rel(e); VW.pts.delete(e.pointerId); if(VW.pts.size<2) VW.pinch=null;
    if(d&&e.type==='pointerup'&&Date.now()-d.t<250&&Math.hypot(p[0]-d.p[0],p[1]-d.p[1])<10){ const now=Date.now();
      if(now-VW.lastTap<300&&VW.tapAt&&Math.hypot(p[0]-VW.tapAt[0],p[1]-VW.tapAt[1])<30){ zoomAt(VW.s>1.5?1:2.5,p[0],p[1]); VW.lastTap=0; } else { VW.lastTap=now; VW.tapAt=p; } }
    VW.down=null; };
  st.addEventListener('pointerup',up); st.addEventListener('pointercancel',up);
  st.addEventListener('wheel',e=>{ e.preventDefault(); const [px,py]=rel(e); zoomAt(VW.s*(e.deltaY<0?1.15:1/1.15),px,py); },{passive:false});
  const r=$('#vRange'); if(r) r.oninput=()=>zoomAt(r.value/100,0,0);
}
function closeViewer(){ VW.open=false; VW.pts.clear(); VW.pinch=null; $('#viewRoot').innerHTML=''; if(!$('#sheetRoot').innerHTML) document.body.style.overflow=''; layerClose(VW.inert); VW.inert=null;
  const o=VW.opener; VW.opener=null; if(o&&o.isConnected&&o.focus) o.focus({preventScroll:true}); } // back to the picture that opened it (Phase 10: keyboard)
function openCamera(mode){
  guard();
  return new Promise(resolve=>{
    CAM.mode=mode; CAM.shots=[]; CAM.resolve=resolve; CAM.darkTold=false; CAM.ask=false;
    CAM.opener=document.activeElement; CAM.inert=layerOpen();
    // Photo tips (v1.58.2, owner 2026-10-28): shown before the first batch on each device, and from Tips on the camera.
    CAM.tips=mode==='batch'&&!LS.get('wearcycle.camTips');
    drawCamera(); if(!CAM.tips) startStream();
  });
}
const CAM_CHECK='<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5 10 17 19 7"/></svg>';
const TIP_ICON={ // drawn like the app's other icons (24px, 1.8 stroke)
  light:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M5.6 18.4 7 17M17 7l1.4-1.4"/></svg>',
  plain:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><rect x="4" y="5" width="16" height="14" rx="2"/></svg>',
  whole:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg>',
  one:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M10 8l3-2v12"/></svg>'};
function camTipsHtml(){
  const tip=(ic,b,t)=>`<li><span class="ic" aria-hidden="true">${TIP_ICON[ic]}</span><span><b>${b}</b><span>${t}</span></span></li>`;
  return `<div class="camtips"><h2>Before you start</h2><ul>
    ${tip('light','Good light','Near a window in daytime, or under a bright lamp. If your phone has a light, the light button helps.')}
    ${tip('plain','Plain background','A bed, floor or wall in one color, different from the piece.')}
    ${tip('whole','The whole piece','Laid flat and spread out, filling most of the frame, so it is easy to recognize.')}
    ${tip('one','One piece per photo','Take the next piece in a new photo, then tap Done.')}</ul>
    <button class="btn primary camgo" data-cam="tipsok">Start taking photos</button></div>`; }
function camDoneInner(){ const n=CAM.shots.length; return (n?`<img src="${CAM.lastUrl}" alt="">`:'')+CAM_CHECK+`<span>${n?I18N.tr(`Done (${n})`):I18N.tr('Done')}</span>`; }
function drawCamera(msg){
  const last=CAM.shots[CAM.shots.length-1], n=CAM.shots.length;
  if(CAM.tips) msg=camTipsHtml();
  const had=document.activeElement&&document.activeElement.closest&&document.activeElement.closest('#camRoot')?document.activeElement.dataset.cam:null;
  $('#camRoot').innerHTML=`<div class="cam${CAM.ask?' asking':''}" role="dialog" aria-modal="true" aria-label="Camera">
    ${msg?`<div class="msg">${msg}</div>`:`<video id="camVideo" playsinline muted autoplay></video><div class="guide" aria-hidden="true"></div><div class="flash" id="camFlash"></div>`}
    <div class="top"${CAM.tips?' hidden':''}><span>${CAM.mode==='batch'?'Good light · plain background · whole piece':CAM.mode==='look'?'Fit the whole outfit in the frame':'Fill the frame with the item'}</span>
      <span class="camtools">${CAM.mode==='batch'&&!CAM.tips?'<button class="side camtipbtn" data-cam="tips">Tips</button>':''}<button class="side ib" data-cam="torch" id="camTorch" ${CAM.torchOk||CAM.torchMaybe?'':'hidden'} aria-pressed="${!!CAM.torchOn}" aria-label="Flashlight" title="Flashlight"><svg width="20" height="20" viewBox="0 0 24 24" fill="${CAM.torchOn?'currentColor':'none'}" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M13 2 4 14h7l-1 8 9-12h-7z"/></svg></button>
      <button class="side ib" data-cam="flip" aria-label="Switch camera"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 9h13l-4-4M20 15H7l4 4"/></svg></button></span></div>
    ${CAM.mode==='batch'&&!msg?`<div class="camhint" id="camHint" role="status" aria-live="polite">${CAM.ask?'':n?`Photo ${n} saved. Next piece, or tap Done to add them.`:''}</div>`:''}
    ${CAM.ask?`<div class="camask" role="alertdialog" aria-labelledby="camAskT"><p id="camAskT">${n===1?'Delete 1 photo?':`Delete ${n} photos?`}</p><div class="row"><button class="btn danger" data-cam="discard">Delete</button><button class="btn" data-cam="keep">Keep</button></div></div>`:''}
    <div class="bar">
      <button class="side" data-cam="cancel">Cancel</button>
      ${msg?'<span></span>':'<button class="shutter" data-cam="shoot" aria-label="Take photo"></button>'}
      ${CAM.mode==='batch'&&CAM.tips?'<span class="side" style="border:0"></span>':CAM.mode==='batch'?`<button class="side camdone${n?' ready':''}" data-cam="done" ${n&&!CAM.tips?'':'disabled'}>${camDoneInner()}</button>`:'<span class="side" style="border:0"></span>'}
    </div></div>`;
  if(!msg && CAM.stream){ const v=$('#camVideo'); v.srcObject=CAM.stream; v.play().catch(()=>{}); }
  // focus: the confirmation's Keep, the tips' Start, else the control that had it, else the shutter
  const f=CAM.ask?$('#camRoot [data-cam="keep"]'):CAM.tips?$('#camRoot [data-cam="tipsok"]'):(had&&$(`#camRoot [data-cam="${had}"]`))||$('#camRoot [data-cam="shoot"]')||$('#camRoot [data-cam="gallery"]')||$('#camRoot [data-cam="cancel"]');
  if(f) try{ f.focus({preventScroll:true}); }catch(e){}
}
async function startStream(){
  stopStream();
  if(!navigator.mediaDevices||!navigator.mediaDevices.getUserMedia){ cameraFallback('This browser cannot show the camera inside the app.'); return; }
  try{
    let saved=null; try{ saved=localStorage.getItem('wearcycle.camId'); }catch(e){}
    const vid={width:{ideal:1920},height:{ideal:1440}};
    if(saved&&CAM.facing==='environment'){ try{ CAM.stream=await navigator.mediaDevices.getUserMedia({audio:false,video:Object.assign({deviceId:{exact:saved}},vid)}); }catch(e){ CAM.stream=null; } }
    if(!CAM.stream) CAM.stream=await navigator.mediaDevices.getUserMedia({audio:false,video:Object.assign({facingMode:{ideal:CAM.facing}},vid)});
    if(!CAM.resolve){ stopStream(); return; }
    const v=$('#camVideo'); if(v){ v.srcObject=CAM.stream; v.play().catch(()=>{}); } else drawCamera();
    setupTorch();
  }catch(e){
    const name=e&&e.name;
    cameraFallback(name==='NotAllowedError'?'Camera access is blocked. Allow it in Chrome: tap the icon left of the address, then Permissions, then Camera.'
      :name==='NotFoundError'?'No camera was found on this device.':'The camera could not start ('+esc(name||'unknown')+').');
  }
}
/* Light: the phone's flashlight, kept on while the camera is open (MediaStreamTrack "torch" constraint).
   Shown only when the camera reports it can do it (Chrome on Android with the back camera, usually);
   the last choice is remembered on this device. */
// Phones with several back cameras often give the light to only one of them, so when the chosen camera has none,
// the button still shows on the back camera and tapping it looks for the back camera that has the light.
async function trackHasTorch(t){
  if(!t||!t.getCapabilities) return false;
  try{ if(window.ImageCapture) await new ImageCapture(t).getPhotoCapabilities(); }catch(e){} // some Android builds report torch only after this
  for(let k=0;k<3;k++){ let c={}; try{ c=t.getCapabilities()||{}; }catch(e){} if(c.torch) return true; await new Promise(r=>setTimeout(r,350)); }
  return false;
}
async function setupTorch(){
  CAM.torchOk=false; CAM.torchMaybe=false; CAM.torchOn=false; const t=CAM.stream&&CAM.stream.getVideoTracks()[0]; if(!t) return;
  const has=await trackHasTorch(t); if(!CAM.stream) return;
  if(!has){ CAM.torchMaybe=CAM.facing==='environment'&&!CAM.noTorch; paintTorch(); return; }
  CAM.torchOk=true;
  let want=false; try{ want=localStorage.getItem('wearcycle.torch')==='1'; }catch(e){}
  if(want) await setTorch(true); else paintTorch();
}
async function findTorchCamera(){
  let devs=[]; try{ devs=(await navigator.mediaDevices.enumerateDevices()).filter(d=>d.kind==='videoinput'); }catch(e){}
  const cur=CAM.stream&&CAM.stream.getVideoTracks()[0]&&CAM.stream.getVideoTracks()[0].getSettings().deviceId;
  const back=devs.filter(d=>d.deviceId!==cur&&!/front|user|facetime/i.test(d.label||'')).sort((a,b)=>(/\b0\b/.test(b.label)?1:0)-(/\b0\b/.test(a.label)?1:0));
  stopStream();
  for(const d of back){
    let st=null; try{ st=await navigator.mediaDevices.getUserMedia({audio:false,video:{deviceId:{exact:d.deviceId},width:{ideal:1920},height:{ideal:1440}}}); }catch(e){ continue; }
    if(!CAM.resolve){ st.getTracks().forEach(x=>x.stop()); return false; }
    if(await trackHasTorch(st.getVideoTracks()[0])){ CAM.stream=st; try{ localStorage.setItem('wearcycle.camId',d.deviceId); }catch(e){}
      const v=$('#camVideo'); if(v){ v.srcObject=st; v.play().catch(()=>{}); } return true; }
    st.getTracks().forEach(x=>x.stop());
  }
  CAM.noTorch=true; await startStream(); return false;
}
async function setTorch(on){
  if(on&&!CAM.torchOk&&CAM.torchMaybe){ toast('Looking for the camera with the light…',3000);
    if(await findTorchCamera()){ CAM.torchOk=true; CAM.torchMaybe=false; }
    else { CAM.noTorch=true; CAM.torchMaybe=false; paintTorch(); toast('This phone does not let web apps use its light. Use a lamp or window light; dark photos are brightened automatically.',7000); return; } }
  const t=CAM.stream&&CAM.stream.getVideoTracks()[0]; if(!t) return;
  try{ await t.applyConstraints({advanced:[{torch:on}]}); CAM.torchOn=on; try{ localStorage.setItem('wearcycle.torch',on?'1':'0'); }catch(e){} }
  catch(e){ CAM.torchOn=false; toast('The light could not be turned on with this camera.'); }
  paintTorch();
}
function paintTorch(){ const b=$('#camTorch'); if(!b) return; b.hidden=!(CAM.torchOk||CAM.torchMaybe); b.setAttribute('aria-pressed',String(!!CAM.torchOn)); const p=b.querySelector('svg'); if(p) p.setAttribute('fill',CAM.torchOn?'currentColor':'none'); }
// Dark photos: lift the brightness with a gamma curve on each channel (keeps the hue) so the average reaches about 45%.
function brighten(c){
  const x=c.getContext('2d',{willReadFrequently:true}), im=x.getImageData(0,0,c.width,c.height), d=im.data; let sum=0,n=0;
  for(let i=0;i<d.length;i+=16){ sum+=0.2126*d[i]+0.7152*d[i+1]+0.0722*d[i+2]; n++; }
  const mean=sum/n/255; if(mean>=0.33||mean<0.02) return {mean,lifted:false};
  const g=Math.max(0.45,Math.log(0.45)/Math.log(mean)); const lut=new Uint8ClampedArray(256); for(let v=0;v<256;v++) lut[v]=Math.round(255*Math.pow(v/255,g));
  for(let i=0;i<d.length;i+=4){ d[i]=lut[d[i]]; d[i+1]=lut[d[i+1]]; d[i+2]=lut[d[i+2]]; }
  x.putImageData(im,0,0); return {mean,lifted:true};
}
function cameraFallback(text){
  drawCamera(`<p>${text}</p><button class="btn primary" data-cam="gallery">Choose photos instead</button>`);
}
function stopStream(){ if(CAM.stream){ CAM.stream.getTracks().forEach(t=>t.stop()); CAM.stream=null; } }
function closeCamera(result){ stopStream(); $('#camRoot').innerHTML=''; CAM.ask=false; layerClose(CAM.inert); CAM.inert=null; const o=CAM.opener; CAM.opener=null;
  if(o&&o.isConnected&&!o.closest('[inert]')) try{ o.focus({preventScroll:true}); }catch(e){}
  const r=CAM.resolve; CAM.resolve=null; if(r) r(result||[]); }
// Cancel (or Escape) with photos taken asks first (Phase 13; before, it kept them as Done does). Leaving the app still keeps them.
function camCancel(){ if(CAM.mode==='batch'&&CAM.shots.length&&!CAM.ask){ CAM.ask=true; drawCamera(); return; } closeCamera([]); }
async function shoot(){
  const v=$('#camVideo'); if(!v||!v.videoWidth||CAM.busy) return; CAM.busy=true;
  const cv=drawScaled(v,2560); const br=brighten(cv);
  const blob=await new Promise(r=>cv.toBlob(r,'image/jpeg',0.86));
  CAM.busy=false; if(!blob) return;
  if(br.lifted&&!CAM.darkTold){ CAM.darkTold=true; toast(CAM.torchOk&&!CAM.torchOn?'That photo was dark, so it was brightened. Tap the light button at the top for truer colors.':'That photo was dark, so it was brightened. More light (a window or a lamp) gives truer colors.',6000); }
  if(CAM.mode!=='batch'){ closeCamera([blob]); return; }
  CAM.shots.push(blob); if(CAM.lastUrl) URL.revokeObjectURL(CAM.lastUrl); CAM.lastUrl=URL.createObjectURL(blob);
  const f=$('#camFlash'); if(f){ f.classList.remove('on'); void f.offsetWidth; f.classList.add('on'); }
  const done=document.querySelector('[data-cam="done"]'); if(done){ done.disabled=false; done.classList.add('ready'); done.innerHTML=camDoneInner(); }
  const h=$('#camHint'); if(h) h.textContent=I18N.tr(`Photo ${CAM.shots.length} saved. Next piece, or tap Done to add them.`);
}
document.addEventListener('visibilitychange',()=>{ if(document.hidden && CAM.resolve) closeCamera(CAM.shots);
  // Back in the app after a minute or more: reload the closet, so pieces deleted or changed on another phone or tab
  // show their current state (skipped while a sheet is open or a job is running, so nothing in progress is replaced).
  if(!document.hidden && UID && S.loadedAt && Date.now()-S.loadedAt>60000 && !S.busy && !$('#sheetRoot').innerHTML && canWrite()) loadRemote(); });

function pickFiles(multiple){
  return new Promise(res=>{ const inp=multiple?$('#bulkIn'):$('#galIn'); inp.value='';
    inp.onchange=()=>res([...(inp.files||[])]); inp.click(); });
}

/* ---------- add many photos ---------- */
async function addPhotos(blobs){
  if(!blobs.length) return;
  if(!canWrite()){ toast('You are offline. Adding clothes needs a connection.'); return; }
  S.busy=true; let done=0, aiFail=0, aiWhy='', aiStop=claudeOn()?'':'off'; const added=[];
  const list=blobs.slice(0,40), saves=[];
  // v1.69.2: each photo uploads (with its 1024px copy) while Claude or the color guess reads it, and the next photo
  // starts without waiting for the piece's save; before, upload, copy, reading and save ran one after another.
  for(const [k,b] of list.entries()){
    job('Adding '+(k+1)+' of '+list.length+(aiStop?'':' · Reading the photo'),done/list.length*100);
    let p; try{ p=await prepare(b); }catch(e){ continue; }
    const now=todayISO();
    const it={id:uuid(),name:'New item '+(k+1),cat:'top',colors:[],formality:2,occ:[],cond:4,notes:'',created:now,lastCheck:now,status:'active',worn:0,wearsSinceCheck:0,review:true,thumb:p.thumb};
    const up=uploadPhotoMed(p.full,p.med);
    if(!claudeOn()){ try{ const g=await guessColors(p.full); if(g.length){ it.colors=[g[0]]; it.colorGuess=g; } }catch(e){} }
    if(!aiStop){ try{ const r=await aiTag(p.full); if(r&&!r.error){ applyAi(it,r); await applyBox(it,p.full,r.box); } else { aiFail++; aiWhy=aiWhy||'Could not get an answer right now. Try again.'; } }catch(e){ aiFail++; aiWhy=aiWhy||aiMsg(e); if(/not set up|API key|sign-in/.test(aiMsg(e))) aiStop=aiMsg(e); } }
    const u=await up; if(u.path){ it.photo=u.path; if(u.med) it.med=u.med; }
    saves.push(writeItem(it).then(ok=>ok?it:null));
  }
  for(const it of await Promise.all(saves)) if(it){ done++; added.push(it); }
  S.busy=false; job(''); renderAll();
  let dupMsg=[]; try{ const dp=await dupPairs(new Set(added.map(i=>i.id))); const nd=new Set(dp.flatMap(x=>[x.a.id,x.b.id]).filter(id=>added.some(a=>a.id===id))).size;
    if(nd) dupMsg=['Possible duplicates: '+nd+'. Review them in Closet.']; }catch(e){}
  if(claudeOn()) toast(['Added '+done+' item'+(done===1?'':'s')+'. Open each one marked Review to confirm the details.'].concat(dupMsg).concat(aiStop?[aiStop]:aiFail?['Photos not read: '+aiFail+'.',aiWhy,'Open the piece and tap Fill in automatically to try again.']:[]),aiFail||aiStop?0:7000);
  else toast(['Added '+done+' item'+(done===1?'':'s')+'.'].concat(dupMsg),dupMsg.length?0:2500);
  goTab('closet');
  autoCuts(added.map(it=>byId(it.id)).filter(Boolean));
  if(!claudeOn()&&added.length) openQuick(added.map(it=>it.id));
}

/* ---------- rendering ---------- */
/* Holiday look: from a few days before each holiday you keep on (Settings > Holidays) until the day itself, a
   small badge on the logo and a greeting bar show that holiday; the app's coral stays (on Outfits the reminders line
   stands in for the bar). Off with "Holiday look". */
const HOLI_LOOK={
  halloween:{before:7,accent:'#f07f1a',hello:'Happy Halloween',icon:'<path d="M12 6c-5 0-8 3-8 7.5S7 21 12 21s8-3 8-7.5S17 6 12 6z"/><path d="M12 6V3" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>'},
  thanksgiving_ca:{before:4,accent:'#b5651d',hello:'Happy Thanksgiving',icon:'<path d="M12 2c3 3 7 5 7 10a7 7 0 0 1-14 0c0-5 4-7 7-10z"/><path d="M12 9v13" stroke="#fff" stroke-width="1.6"/>'},
  thanksgiving_us:{before:4,accent:'#b5651d',hello:'Happy Thanksgiving',icon:'<path d="M12 2c3 3 7 5 7 10a7 7 0 0 1-14 0c0-5 4-7 7-10z"/><path d="M12 9v13" stroke="#fff" stroke-width="1.6"/>'},
  diwali:{before:4,accent:'#e0a000',hello:'Happy Diwali',icon:'<path d="M3 14h18c0 4-4 7-9 7s-9-3-9-7z"/><path d="M12 3c2 3 3 5 3 7a3 3 0 0 1-6 0c0-2 1-4 3-7z"/>'},
  christmas:{before:14,accent:'#c62828',hello:'Merry Christmas',icon:'<path d="M12 2l5 7h-3l5 7h-4l3 4H6l3-4H5l5-7H7z"/>'},
  nye:{before:3,accent:'#b8952b',hello:'Happy New Year',icon:'<path d="M12 2l2.4 7.4H22l-6.2 4.5 2.4 7.4L12 16.8l-6.2 4.5 2.4-7.4L2 9.4h7.6z"/>'},
  lunar:{before:4,accent:'#d32f2f',hello:'Happy Lunar New Year',icon:'<rect x="6" y="5" width="12" height="14" rx="5"/><path d="M12 1v4M12 19v4" stroke="currentColor" stroke-width="2"/>'},
  valentines:{before:4,accent:'#e0457b',hello:'Happy Valentine’s Day',icon:'<path d="M12 21s-8-5-8-11a4.5 4.5 0 0 1 8-3 4.5 4.5 0 0 1 8 3c0 6-8 11-8 11z"/>'},
  stpatricks:{before:3,accent:'#2e8b57',hello:'Happy St. Patrick’s Day',icon:'<circle cx="12" cy="7" r="4"/><circle cx="7.5" cy="13" r="4"/><circle cx="16.5" cy="13" r="4"/><path d="M12 14v8" stroke="currentColor" stroke-width="2"/>'},
  easter:{before:4,accent:'#8e6cc7',hello:'Happy Easter',icon:'<path d="M12 2c4 0 7 7 7 12a7 7 0 0 1-14 0c0-5 3-12 7-12z"/>'},
  canada_day:{before:3,accent:'#d52b1e',hello:'Happy Canada Day',icon:'<path d="M12 2l2 4 3-1-1 5 4-1-2 4 3 2-6 1v6h-2v-6l-6-1 3-2-2-4 4 1-1-5 3 1z"/>'},
  july4:{before:3,accent:'#b22234',hello:'Happy Fourth of July',icon:'<path d="M12 2l2.4 7.4H22l-6.2 4.5 2.4 7.4L12 16.8l-6.2 4.5 2.4-7.4L2 9.4h7.6z"/>'}};
function holidayNow(){ if(S.settings.holidayLook===false) return null;
  const h=holidaysSoon(14).find(x=>HOLI_LOOK[x.id]&&x.inDays<=HOLI_LOOK[x.id].before); return h?Object.assign({},h,HOLI_LOOK[h.id]):null; }
function applyHolidayLook(){
  const h=holidayNow(), root=document.documentElement, key=h?h.id+'|'+h.inDays:'';
  if(root.dataset.holiKey===key) return; root.dataset.holiKey=key;
  if(h) root.dataset.holiday=h.id; else delete root.dataset.holiday; // buttons stay coral (v1.81.0, owner 2026-12-29)
  const top=document.querySelector('header.top'); if(!top||!top.querySelector('.logo')) return;
  let badge=top.querySelector('.holibadge'); if(badge) badge.remove();
  let bar=document.getElementById('holiBar'); if(bar) bar.remove();
  if(!h) return;
  const lg=top.querySelector('.logo'); lg.insertAdjacentHTML('afterend',`<span class="holibadge" aria-hidden="true" style="color:${h.accent}"><svg viewBox="0 0 24 24" fill="currentColor">${h.icon}</svg></span>`);
  top.insertAdjacentHTML('afterend',`<div id="holiBar" class="holibar" style="--hb:${h.accent}"><span class="hbicon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="currentColor">${h.icon}</svg></span><span class="hbtxt"><b>${h.inDays===0?h.hello:h.label}</b>${h.inDays===0?'':`<span>${whenLabel(h.inDays)}</span>`}</span><button class="btn sm" data-theme-go="${h.id}">Themed outfits</button></div>`);
}
// Care and Shop each cost hundreds of ms (they rank outfits for "Not getting picked" and the season preview), so
// while hidden they are only marked stale and drawn when opened (v1.66.1: Wear this froze the phone for seconds).
const STALE=new Set(), LAZYTAB={care:()=>renderCare(),shop:()=>renderShop()};
function renderAll(){ applyHolidayLook(); renderStatus(); renderOutfits(); renderCloset();
  for(const [t,f] of Object.entries(LAZYTAB)){ if(S.tab===t){ STALE.delete(t); f(); } else STALE.add(t); } const v=$('#appVersion'); if(v) v.innerHTML=`<span data-notr>Wearcycle v${APP_VERSION}</span> · <a href="${pageUrl('whats-new.html')}" target="_blank" rel="noopener" data-wn>What's new</a>`; }
// Language (v1.57.0, owner 2026-10-27): a globe button in the header and the rail with the current language's own
// name, a sheet listing the seven languages each in its own name, the first row of Settings, and a one-time
// suggestion when the phone's language is one Wearcycle has but the app shows another (never switched silently).
const LANG_ASK={es:['Wearcycle también está en español.','Usar español'],fr:['Wearcycle est aussi offert en français.','Utiliser le français'],
  tl:['Mayroon ding Wearcycle sa Tagalog.','Gamitin ang Tagalog'],hi:['Wearcycle हिन्दी में भी उपलब्ध है।','हिन्दी इस्तेमाल करें'],
  ja:['Wearcycleは日本語でも使えます。','日本語にする'],ko:['Wearcycle은 한국어로도 쓸 수 있어요.','한국어로 보기'],en:['Wearcycle is also in English.','Use English']};
const GLOBE_ICON='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3Z"/></svg>';
function langName(c){ return (I18N.langs.find(l=>l[0]===c)||[c,c])[1]; }
function phoneLang(){ const codes=I18N.langs.map(l=>l[0]); for(const n of (navigator.languages||[navigator.language||''])){ let c=String(n||'').toLowerCase().split('-')[0]; if(c==='fil') c='tl'; if(codes.includes(c)) return c; } return null; }
function langSuggest(){ let chosen=null; try{ chosen=localStorage.getItem('wearcycle.lang'); }catch(e){}
  if(chosen||LS.get('wearcycle.langAsked')) return ''; const p=phoneLang(); if(!p||p===I18N.lang||!LANG_ASK[p]) return '';
  return `<div class="banner langask" lang="${p}"><div class="lt" data-notr><b>${GLOBE_ICON}${esc(LANG_ASK[p][0])}</b></div><button class="btn sm primary" data-lang-use="${p}" data-notr>${esc(LANG_ASK[p][1])}</button><button class="btn sm ghost" data-act="langKeep"><span>Keep</span> <span data-notr>${esc(langName(I18N.lang))}</span></button></div>`; }
function openLangs(){ openSheet(sheetHead('Language')+`<p class="hint">Item names you typed stay as they are.</p>
   <div class="langlist" role="group" aria-label="Language">${I18N.langs.map(([c,n])=>`<button type="button" class="langopt" data-lang-use="${c}" aria-pressed="${c===I18N.lang}" lang="${c}" data-notr>${esc(n)}${c===I18N.lang?'<span class="mark" aria-hidden="true">✓</span>':''}</button>`).join('')}</div>`); }
// Standalone pages (What's new, privacy) open in the app's language (v1.58.5).
function pageUrl(f){ return f+'?lang='+encodeURIComponent(I18N.lang); }
// After an update, people who already used the app see a one-time notice; new users do not (v1.58.5).
function whatsNewBanner(){ if(S.demo) return ''; let seen=null; try{ seen=localStorage.getItem('wearcycle.seenVersion'); }catch(e){}
  if(seen===APP_VERSION) return '';
  if(S.tab==='outfits') return ''; // never above the outfit: Wear this must stay in the first screen
  if(!seen&&!allItems().length){ if(S.loaded) try{ localStorage.setItem('wearcycle.seenVersion',APP_VERSION); }catch(e){} return ''; }
  return `<div class="banner wnbanner"><div style="flex:1"><b>Wearcycle was updated.</b> <a href="${pageUrl('whats-new.html')}" target="_blank" rel="noopener" data-wn>See what's new</a></div><button class="btn sm ghost" data-act="wnDismiss" aria-label="Dismiss">✕</button></div>`; }
function renderStatus(){
  ['#langBtn','#railLang'].forEach(q=>{ const e=$(q); if(e) e.hidden=!S.demo; }); // with an account, Language is in Settings (v1.83.0)
  document.querySelectorAll('#langBtn .ln,#railLang .ln').forEach(e=>{ e.textContent=langName(I18N.lang); });
  const st=$('#status'); let b='';
  if(!S.online){ st.textContent='Offline'; st.className='status warn'; b='<div class="banner"><div><b>You are offline.</b> Showing the last saved copy. Changes and automatic features need a connection.</div></div>'; }
  else if(S.fromCache){ st.textContent='Syncing'; st.className='status'; }
  else { st.textContent=''; st.className='status ok hidden'; }
  b=demoBar()+b; b+=langSuggest(); b+=whatsNewBanner();
  // never above the outfit, where it pushed Wear this under the tab bar (Phase 15); Settings has Install too
  if(S.online && S.installEvt && S.tab!=='outfits' && !LS.get('wardrobe.installDismissed')) b+='<div class="banner" style="background:var(--accent-soft)"><div style="flex:1"><b style="color:var(--accent)">Install Wearcycle</b> to open it from your home screen like any app.</div><button class="btn sm primary" data-act="install">Install</button><button class="btn sm ghost" data-act="installNo">Later</button></div>';
  $('#banner').innerHTML=b;
  $('#addBtn').hidden=S.tab!=='closet';
  const n=allItems().filter(it=>(isActive(it)&&it.repair)||careFlags(it,Date.now(),S.settings).some(f=>f.kind==='retire'||f.kind==='check'||f.kind==='downgraded')).length;
  const bd=$('#careBadge'); bd.hidden=!n; bd.textContent=n;
}
function emptyCloset(){
  return `<div class="empty"><h3>Your closet is empty</h3>
    <ol><li>Tap <b>Take photos</b> and photograph your clothes one piece at a time, on a bed or floor with good light.</li>
    <li>Tap Done when you are finished. The app fills in category, colors and condition for each one.</li>
    <li>Open items marked <b>Review</b> in Closet to confirm. A top, a bottom and a pair of shoes are enough for a first outfit.</li></ol>
    <div class="row"><button class="btn primary" data-act="camBatch">Take photos</button><button class="btn" data-act="bulk">Choose from gallery</button>${S.examples.length?'':'<button class="btn ghost" data-act="examples">Example closet</button>'}</div>
    <p class="hint">The example closet only shows on this screen and is never saved.</p></div>`;
}
function layerOn(){ return S.layerMode==='on'||(S.layerMode==='auto'&&(needsLayer(wxForScore())||S.occ==='formal'||(S.occ==='work'&&(S.settings.work||{}).code==='suits'))); }
function fitKeyNow(){ const w=wxForScore(); return (S.when?'T|':'')+planKey()+'|'+(S.pin||'')+'|'+S.occ+'|'+(S.theme||'')+'|'+styleKey()+'|'+(S.settings.palette||'any')+':'+(S.settings.paletteCustom||[]).join(',')+'/'+(S.settings.suits||[]).join(',')+'|'+layerOn()+'|'+(w?[Math.round(w.feelMin),Math.round(w.feelMax),w.rain,w.snow,w.off].join(','):'nowx')+'|'+allItems().filter(isActive).map(i=>i.id+':'+(i.cond??4)+':'+(i.occ||[]).join(',')+':'+(i.colors||[]).join(',')+':'+(i.formality??3)+':'+warmthOf(i)+':'+rainReady(i)+':'+canOpen(i)+canUnder(i)+needsBelt(i)+(i.dirty?'D':'')+(i.styles||[]).join('')+(i.kind||'')+(i.repair?(i.repairOk?'r':'R'):'')+':'+(i.workOverride||'')+(i.formalOverride||'')+(i.graphic?'G':'')+(i.material||'')+':'+(i.name||'')+':'+(i.thumb||'').length).sort().join(';'); }
function idsOf(o){ return {top:o.top?.id,under:o.under?.id,bottom:o.bottom?.id,onepiece:o.onepiece?.id,outer:o.outer?.id,coat:o.coat?.id,shoes:o.shoes?.id,acc:(o.acc||[]).map(a=>a.id)}; }
function hydrate(ids){ const o={}; for(const k of ['top','under','bottom','onepiece','outer','coat','shoes']) if(ids[k]&&byId(ids[k])) o[k]=byId(ids[k]); o.acc=(ids.acc||[]).map(byId).filter(Boolean); return o; }
/* "See outfits with this": the Outfits screen builds every outfit around one piece, and says why that piece
   is not in the usual picks (wash, repair, condition, occasions, dress code, or simply other pieces score higher). */
function pinWhy(it){
  if(!isActive(it)) return 'It is marked as donated or retired, so it is never suggested.';
  if(it.dirty) return 'It is in the wash, so it is left out of suggestions until you mark it clean.';
  if((it.cond??4)<=1) return 'Condition 1 puts it on the donate list, so it is left out.';
  const occs=effectiveOccasions(it);
  if(it.repair&&!repairOk(it,S.occ)) return 'It is marked as needing repair, so it is only suggested for sport, home and chores.';
  if(!occs.length) return 'It has no occasions set, so it is never suggested. Add some in its details.';
  if(!occs.includes(S.occ)) return 'It is not set for '+OCC[S.occ].label.toLowerCase()+' (it is for '+occs.map(o=>OCC[o].label.toLowerCase()).join(', ')+').';
  const pc=S.settings.palette==='custom'&&palNow().colors;
  if(pc&&!pc.includes(primary(it))&&allItems().some(x=>x.id!==it.id&&x.cat===it.cat&&isActive(x)&&!x.dirty&&pc.includes(primary(x))&&effectiveOccasions(x).includes(S.occ))) return 'Its color is outside your custom palette, so other pieces are picked while that palette is on.';
  const r=suggest(allItems(),S.occ,ctx(),{n:4,layer:layerOn()}); const inTop=r.outfits.some(f=>coreOf(f.o).concat(f.o.acc||[]).some(x=>x.id===it.id));
  return inTop?'It is also in today\u2019s picks for '+OCC[S.occ].label.toLowerCase()+'.':'It fits '+OCC[S.occ].label.toLowerCase()+', but other pieces score higher today. Open Why this outfit? to see what holds it back.';
}
// Care: pieces that never make the suggestions, with the most likely reason and a way to see outfits with them.
// Working them out ranks outfits for every occasion (about 2 s on a slow phone, which froze the page in Phase 14), so
// a background worker (npworker.js, the same logic.js) does it and Care fills in when the answers come. Without a
// worker (none, or it failed) the page does it as in v1.66.1: Care first, then the list (Phase 15).
let NP={key:'',list:[]};
function ctxFor(o){ return Object.assign(ctx(),{style:styleTarget(o),theme:null}); }
const npKeyNow=()=>fitKeyNow()+'|'+allLog().length, npK=(it,occs)=>NP.key+'|'+it.id+'|'+occs.join(',');
function notPickedReason(it,occs){ const k=npK(it,occs); if(NP.why&&NP.why.has(k)) return NP.why.get(k); const r=npWhy(it,occs); (NP.why||(NP.why=new Map())).set(k,r); return r; }
// Each reason ranks outfits with the piece pinned, so it is kept until the list itself is worked out again (v1.66.1).
function npQuick(it,occs){
  if(it.dirty) return 'In the wash: it returns to suggestions when you mark it clean.';
  if(it.repair&&!occs.some(o=>repairOk(it,o))) return 'Marked as needing repair.';
  if(!occs.length) return 'No occasions set, so it is never suggested. Open it and pick where you would wear it.';
  if(!(it.colors||[]).length) return 'No color set, so it cannot be matched. Open it and pick its color.';
  return ''; }
function npText(occs,has,neg){
  if(!has) return 'Set for '+occs.map(x=>OCC[x].label.toLowerCase()).join(', ')+', but nothing to pair it with there yet.';
  return 'Set for '+occs.map(x=>OCC[x].label.toLowerCase()).join(', ')+'; other pieces score higher'+(neg?'. Best outfit with it: '+neg.charAt(0).toLowerCase()+neg.slice(1):'')+'.'; }
function npWhy(it,occs){ const q=npQuick(it,occs); if(q) return q;
  const o=occs[0]; const f=suggest(allItems(),o,ctxFor(o),{n:1,layer:layerOn(),pin:it}).outfits[0];
  return npText(occs,!!f,f?(f.reasons||[]).filter(x=>x.neg).map(x=>x.t)[0]:''); }
// The worker gets what the ranking reads: the pieces without their pictures, one context per occasion (with the page's
// clock), the dress code and the department; it answers with ids. A worker error turns it off for the session.
const NPW={w:null,seq:0,wait:new Map(),off:typeof Worker==='undefined'};
function npLite(it){ const o=Object.assign({},it); delete o.thumb; delete o.cut; delete o.photo; delete o.med; return o; }
function npAsk(msg){ return new Promise((res,rej)=>{ try{
  if(NPW.off) throw new Error('no worker');
  if(!NPW.w){ NPW.w=new Worker('npworker.js');
    NPW.w.onmessage=e=>{ const p=NPW.wait.get(e.data.id); if(p){ NPW.wait.delete(e.data.id); p.res(e.data); } };
    NPW.w.onerror=()=>{ NPW.off=true; try{ NPW.w.terminate(); }catch(x){} NPW.w=null; const w=[...NPW.wait.values()]; NPW.wait.clear(); w.forEach(p=>p.rej(new Error('worker failed'))); }; }
  const id=++NPW.seq; NPW.wait.set(id,{res,rej});
  NPW.w.postMessage(Object.assign({id,work:S.settings.work,dept:S.settings.dept,items:allItems().map(npLite),ctxs:Object.fromEntries(OCCASIONS.map(o=>[o.id,ctxFor(o.id)]))},msg));
  }catch(x){ NPW.off=true; rej(x); } }); }
// Draw Care again with the answers (keeping the focused control), or later when Care is not the open tab.
function npDraw(){ if(S.tab!=='care'){ STALE.add('care'); return; } const box=$('#careBody'), a=document.activeElement;
  const at=a&&a!==document.body&&box.contains(a)?[...a.attributes].find(x=>x.name.startsWith('data-')):null;
  const sel=at?`[${at.name}="${CSS.escape(at.value)}"]`:'', k=sel?[...box.querySelectorAll(sel)].indexOf(a):-1; // a piece can be in two groups
  renderCare(); if(sel){ const n=box.querySelectorAll(sel)[k]; if(n) n.focus({preventScroll:true}); } }
// The list for this closet, then the reasons: the 3 rows on show first, the others behind Show all next.
function npStart(key){ if(NP.pend===key) return; NP.pend=key;
  npAsk({kind:'list',n:8}).then(r=>{ if(NP.pend!==key) return; NP.pend='';
    if(npKeyNow()!==key){ npDraw(); return; } // the closet changed meanwhile: ask again
    NP={key,list:r.list.map(x=>({item:byId(x.id),occs:x.occs})).filter(x=>x.item),why:new Map()};
    const rows=npRows(allItems()).filter(x=>!npQuick(x.item,x.occs)), ask=(part,draw)=>{ if(!part.length) return;
      npAsk({kind:'why',layer:layerOn(),pins:part.map(x=>({id:x.item.id,occ:x.occs[0]}))}).then(a=>{ if(NP.key!==key) return;
        for(const w of a.why){ const x=part.find(p=>p.item.id===w.id); if(x) NP.why.set(npK(x.item,x.occs),npText(x.occs,w.has,w.neg)); }
        if(draw()) npDraw(); }).catch(()=>npDraw()); };
    const first=new Set(npRows(allItems()).slice(0,3).map(x=>x.item.id));
    ask(rows.filter(x=>first.has(x.item.id)),()=>true); ask(rows.filter(x=>!first.has(x.item.id)),()=>S.careOpen.has('notpicked'));
    npDraw(); })
  .catch(()=>{ if(NP.pend!==key) return; NP.pend=''; npDraw(); }); }
// A row's reason: worked out already, quick, from the worker (Checking… until it answers) or, without one, on the page.
function npReason(it,occs){ const q=npQuick(it,occs); if(q) return q; const k=npK(it,occs);
  return NP.why&&NP.why.has(k)?NP.why.get(k):NPW.off?notPickedReason(it,occs):null; }
function pinCard(){ const it=S.pin&&byId(S.pin); if(!it) return '';
  return `<div class="pincard"><span class="pv${it.cut||!thumbSrc(it)?' studio':''}">${smallPic(it)}</span><div class="txt"><b>Outfits with <span data-notr>${esc(it.name)}</span></b><span>${esc(pinWhy(it))}</span></div><button class="iconbtn" data-unpin aria-label="Show all outfits">✕</button></div>`; }
function pinSee(id){ const it=byId(id); if(!it) return; S.pin=id; const occs=effectiveOccasions(it);
  if(occs.length&&!occs.includes(S.occ)){ S.occ=occs[0]; S.theme=undefined; } S.sel=0; S.seed=0; S.fitKey=''; closeSheet(); goTab('outfits'); renderOutfits(); window.scrollTo(0,0); }
/* New ideas (v1.76.0, owner 2026-12-03): each tap avoids the pieces the earlier taps showed (logic.js rotateBatch) for
   the same occasion, style, day, Today or Tomorrow and pinned piece; changing any of them starts the rotation over. */
function ideasKey(){ return [S.occ,S.theme||'',S.styleToday||'',S.when||'',S.pin||'',todayISO()].join('|'); }
function newIdeas(){ const k=ideasKey(); if(!S.ideas||S.ideas.key!==k) S.ideas={key:k,seen:new Set()};
  for(const f of S.fits||[]) for(const id of idsList(f.ids)) S.ideas.seen.add(id);
  S.seed=(Date.now()%100000)+1; S.ideas.seed=S.seed; S.ideas.cycled=false; S.fitKey=''; renderOutfits();
  toast(S.ideas.cycled?'You have seen every option for this occasion. Starting over.':'Different pieces from the last ideas, ranked best first.');
  const t=$('#toastRoot .toast'); if(t) t.classList.add('hi'); } // phones: under the header, clear of the row the next tap goes to (v1.83.0)
function regenerate(){
  const pin=S.pin&&byId(S.pin); if(S.pin&&!pin) S.pin=null;
  const rot=!!S.seed&&S.ideas&&S.ideas.seed===S.seed&&S.ideas.key===ideasKey();
  const r=suggest(allItems(),S.occ,ctx(),{n:4,jitter:S.seed?1.2:0,rng:makeRng(S.seed),layer:layerOn(),pin:pin||undefined,rotate:rot,avoid:rot?S.ideas.seen:undefined});
  if(rot&&r.cycled){ S.ideas.seen=new Set(); S.ideas.cycled=true; } // every option was shown: the rotation starts over from this batch
  S.fits=r.outfits.map(f=>({ids:idsOf(f.o),score:f.score,reasons:f.reasons,style:f.style})).sort((a,b)=>b.score-a.score);
  const pl=!S.when&&!S.pin&&planToday(); if(pl){ S.fits=S.fits.filter(f=>idsKey(f.ids)!==idsKey(pl.f.ids)); S.fits.unshift(pl.f); S.fits=S.fits.slice(0,4); }
  S.fits.forEach((f,k)=>{f.rank=k+1;}); S.missing=r.missing; S.fitKey=fitKeyNow(); S.sel=0;
}
/* Tomorrow (v1.70.0, owner 2026-11-21: "Add the option to see tomorrow's weather to prepare the outfit").
   Today | Tomorrow switch by the day heading; Tomorrow ranks with tomorrow's forecast (7 am to 9 pm) and counts rest
   from tomorrow. "Plan for tomorrow" is saved in settings.plan {day,occ,ids} (owner approved 2026-11-21) so every
   device of the account has it; the next day it opens first as "Planned last night" with Wear this, while all its pieces are still active and not in the
   wash. The app always opens on Today (owner's choice). */
function idsKey(ids){ return ['top','under','bottom','onepiece','outer','coat','shoes'].map(k=>ids[k]||'').concat(ids.acc||[]).join(','); }
function idsList(ids){ return ['top','under','bottom','onepiece','outer','coat','shoes'].map(k=>ids[k]).filter(Boolean).concat(ids.acc||[]); }
function planGet(){ const p=S.settings.plan; if(!p||!p.day||!p.ids||typeof p.ids!=='object') return null;
  if(p.day<todayISO()){ delete S.settings.plan; return null; } // a past day's plan; the next settings save drops it
  return p; }
function planSet(p){ if(!S.demo&&!canWrite()){ toast('You are offline. Changes need a connection.'); return false; } if(p) S.settings.plan=p; else delete S.settings.plan; saveCache(); queueSettingsSave(); S.fitKey=''; renderOutfits(); }
function planKey(){ const p=planGet(); return p?p.day+idsKey(p.ids):''; }
function planHas(f){ const p=planGet(); return !!(p&&p.day===tomorrowISO()&&idsKey(p.ids)===idsKey(f.ids)); }
function planToday(){ const p=planGet(); if(!p||p.day!==todayISO()||p.occ!==S.occ) return null;
  const its=idsList(p.ids).map(byId); if(!its.length||its.some(it=>!it||!isActive(it)||it.dirty)) return null;
  const sc=scoreOutfit(hydrate(p.ids),S.occ,ctx()); return {f:{ids:JSON.parse(JSON.stringify(p.ids)),score:sc.score,reasons:sc.reasons,style:sc.style,planned:true}}; }
function occForDay(d){ const wd=d.getDay(); return wd===0||wd===6?'out':'work'; }
function setWhen(k){ if((S.when||0)===k) return;
  if(k){ S.occToday=S.occ; const d=new Date(); d.setDate(d.getDate()+1); S.occ=occForDay(d); } else if(S.occToday&&OCC[S.occToday]) S.occ=S.occToday;
  S.when=k; S.theme=undefined; S.pin=null; S.seed=0; S.fitKey=''; renderOutfits(); }
// Match label from the score (see "How Wearcycle decides"); bars give a quick visual of the same thing.
const MATCH=[[4,'Excellent match',5],[3,'Great match',4],[2,'Good match',3],[0.5,'Fair match',2],[-Infinity,'Weak match',1]];
// Each warning (red dot) lowers the label one step, so a high score can't hide a real problem.
function match(f){ const lv=Math.max(1,MATCH.find(x=>f.score>=x[0])[2]-(f.reasons||[]).filter(r=>r.neg).length); const m=MATCH.find(x=>x[2]===lv); return {label:m[1],bars:lv}; }
function bars(n){ return `<span class="bars" aria-hidden="true">${[1,2,3,4,5].map(k=>`<i class="${k<=n?'on':''}"></i>`).join('')}</span>`; }
const WX_ICON='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M7 18a4 4 0 1 1 .8-7.9A5.5 5.5 0 0 1 18.5 12 3 3 0 0 1 18 18H7Z"/></svg>';
function renderWx(){
  const add=$('#wxAdd'), A=!dirB(); add.innerHTML=''; // phones: the forecast is in the day button; only the offer to turn it on needs its own
  const box=A?add:$('#wx'); const w=wxSet(); if(A&&wxOn()) return;
  if(!wxOn()){ box.innerHTML=w.dismissed?'':`<button class="wxpill add" data-wx="edit">${WX_ICON}<span>Weather</span></button>`; return; }
  const d=wxDay();
  if(!d){ box.innerHTML=`<button class="wxpill" data-wx="edit">${WX_ICON}<span>${WXC.busy?'…':'Weather'}</span></button>`; return; }
  const wet=d.snow?' · snow':d.rain?' · rain':'';
  box.innerHTML=`<button class="wxpill" data-wx="edit" aria-label="Weather: ${tdeg(d.tempMin)} to ${tdeg(d.tempMax)}, ${esc(d.sky)}. Change">${WX_ICON}<span>${tdeg(d.tempMin).replace(/[CF]$/,'')}–${tdeg(d.tempMax)}${wet}</span></button>`;
}
function dayName(){ return weekday(S.when?1:0); }
function helloWord(){ const h=new Date().getHours(); return h<12?'Good morning':h<18?'Good afternoon':'Good evening'; }
function adviceText(){
  const w=wxForScore(), d=wxDay(); if(!w||!d) return '';
  const {lo,hi}=wxFeel(w); const out=[];
  const band=lo<0?'Freezing':lo<5?'Cold':lo<12?'Cool':lo<18?'Mild':hi>=25?'Hot':'Warm';
  out.push(band+(d.snow?' with snow':d.rain?' and wet':'')+' for '+OCC[S.occ].label.toLowerCase()+'.');
  const hasOuter=eligible(allItems(),S.occ).some(i=>i.cat==='outerwear');
  if(S.layerMode==='auto'){
    if(needsLayer(w)) out.push(hasOuter?'I added an outer layer.':'An outer layer would help, but none is tagged for '+OCC[S.occ].label.toLowerCase()+' yet.');
    else if(hi>=24) out.push('Light, breathable pieces ranked first.');
  }
  if(wxWet(w)){ const top=S.fits[0]&&hydrate(S.fits[0].ids); if(!(top&&((top.outer&&rainReady(top.outer))||(top.coat&&rainReady(top.coat))))) out.push(d.snow?'Wear boots if you have them.':'Take an umbrella.'); }
  return out.join(' ');
}
/* Laundry reminder. The app cannot see the washing machine, so after the set days (default 7, a weekly wash)
   it asks on the Outfits screen; automatic return is opt-in because a wrong guess would suggest dirty clothes. */
function washDays(){ return S.settings.washDays||7; }
function washSince(it){ return it.dirtyOn||it.lastWorn||null; }
function washAge(it){ const d=washSince(it); if(!d) return Infinity; return Math.floor((new Date(todayISO()+'T12:00')-new Date(d+'T12:00'))/864e5); }
function washDue(){ return allItems().filter(i=>isActive(i)&&i.dirty&&!isEx(i)&&washAge(i)>=washDays()); }
function sinceLabel(d){ if(!d) return 'a while'; const dt=new Date(d+'T12:00'); const age=Math.floor((new Date(todayISO()+'T12:00')-dt)/864e5);
  return age<7?dt.toLocaleDateString(I18N.locale,{weekday:'long'}):dt.toLocaleDateString(I18N.locale,{month:'short',day:'numeric'}); }
function washCard(){
  if(!laundryOn()||S.settings.washAuto) return ''; const due=washDue(); if(!due.length) return '';
  let snooze=''; try{ snooze=localStorage.getItem('wearcycle.washSnooze')||''; }catch(e){}
  if(snooze===todayISO()) return '';
  const oldest=due.map(washSince).filter(Boolean).sort()[0]; const n=allItems().filter(i=>isActive(i)&&i.dirty).length;
  return `<div class="askcard washcard"><b>${n} piece${n===1?'':'s'} in the wash since ${esc(sinceLabel(oldest))}. Washed already?</b><span>They stay out of your outfits until you mark them clean.</span>
    <div class="row" style="gap:8px;flex-wrap:wrap"><button class="btn sm primary" data-act="allClean">All clean</button><button class="btn sm" data-laundry-go="1">Choose</button><button class="btn sm ghost" data-act="washSnooze">Not yet</button></div></div>`;
}
async function autoWash(){
  if(!laundryOn()||!S.settings.washAuto||!canWrite()) return; const due=washDue(); if(!due.length) return;
  await markClean(due,()=>toast(due.length+' piece'+(due.length===1?'':'s')+' back from the wash after '+washDays()+' days.',5000));
}
/* Several pieces back from the wash (v1.69.1): every piece changes on screen at once, with one render and the message
   right away; the saves then run side by side. Before, each piece rendered the whole app and waited for its own save
   in turn, so the list emptied piece by piece over several seconds. A save that fails puts that piece back and says so
   (writeItem). */
async function markClean(list,done){
  if(list.some(it=>!isEx(it))&&!canWrite()){ toast('You are offline. Changes need a connection.'); return []; }
  const jobs=list.map(it=>patchItem(it.id,{dirty:false,wearsSinceWash:0,dirtyOn:undefined},true));
  renderAll(); if(done) done();
  return Promise.all(jobs);
}
/* ---------- Outfits (Phase 8) ----------
   Direction A, "Kit", below 700px wide or 600px tall: the occasions as a 3 by 2 grid, the kit (every piece named),
   Wear this, the first reason, then the other options as a numbered index. Direction B, "Lookbook", from 700x600:
   occasions as text tabs, square flat-lay pages you turn, Why this outfit below; from 1100px every look side by side.
   Both draw the same outfits and keep every action; renderOutfits picks the markup and redraws when the window
   crosses a switch (docs/design/SCREENS.md, Outfits). */
const MQ_B=matchMedia('(min-width:700px) and (min-height:600px)'), MQ_W=matchMedia('(min-width:1100px) and (min-height:600px)');
const dirB=()=>MQ_B.matches;
const MQ_AUP=matchMedia('(max-width:699.98px)'); // A upright: the reminders line goes above the outfit; wider, in the day row
// "Show outfits as" (Adjust): with no stored choice, phones show the kit and wider screens the flat-lay board.
const viewNow=()=>S.viewSet||(dirB()?'board':'pieces');
LS.del('wearcycle.view'); // the choice stored before v1.53 is cleared once (owner, 2026-10-26); new choices use wearcycle.outfitView
[MQ_B,MQ_W,MQ_AUP].forEach(q=>{ const f=()=>{ if(S.loaded) renderOutfits(); }; if(q.addEventListener) q.addEventListener('change',f); else if(q.addListener) q.addListener(f); });
const pad2=n=>String(n).padStart(2,'0');
const reduceMotion=()=>matchMedia('(prefers-reduced-motion: reduce)').matches;
function renderOutfits(){
  renderWx(); renderCtx(); const g=$('#greet'); if(g) g.textContent=dayName(); const hl=$('#hello'); if(hl) hl.textContent=S.when?'':helloWord();
  const ws=$('#whenSel'); if(ws) ws.innerHTML=['Today','Tomorrow'].map((l,k)=>`<button type="button" data-when="${k}" aria-pressed="${(S.when||0)===k}">${l}</button>`).join('');
  const hol=holidaysSoon(14); if(S.theme&&!themeNow()) S.theme=undefined;
  // Holidays are chosen from the reminders line (Reminders sheet), not from the occasions: as tabs they wrapped the
  // tab row with a mouse in Japanese and Tagalog and pushed Wear this out of a 1366x630 window (v1.53.1).
  const B=dirB(), inDay=!MQ_AUP.matches;
  $('#occChips').innerHTML=!B?'':OCCASIONS.map(o=>`<button class="occ" data-occ="${o.id}" aria-pressed="${S.occ===o.id&&!S.theme}">${o.label}</button>`).join('');
  const th=$('#themeHint'); if(th){ const h=B&&S.theme&&hol.concat(holidaysSoon(30)).find(x=>x.id===S.theme); th.hidden=!h; th.textContent=h?h.label+': '+whenLabel(h.inDays).toLowerCase()+'. '+h.tip:''; }
  const box=$('#fits'), slot=$('#remSlot'), rem=remLine();
  if(slot) slot.innerHTML=inDay?rem:'';
  if(!S.loaded){ box.innerHTML='<p class="hint">Loading your closet…</p>'; return; }
  if(!allItems().length){ box.innerHTML=emptyCloset(); return; }
  const remA=inDay?'':rem;
  if(S.fitKey!==fitKeyNow()) regenerate();
  renderStyleChips();
  if(!S.fits.length){
    const names={top:'tops',bottom:'bottoms',shoes:'shoes'}; const occ=OCC[S.occ];
    const own=(S.missing||[]).find(m=>allItems().some(i=>isActive(i)&&i.cat===m)); // clothes first, buying last (v1.81.0)
    box.innerHTML=remA+`<div class="empty"><h3>Not enough for ${esc(occ.label.toLowerCase())} yet</h3>
      <p class="hint">Missing: ${(S.missing||[]).map(m=>names[m]).join(', ')} tagged for ${esc(occ.label.toLowerCase())} in condition ${occ.min}/5 or better. Tag existing items for this occasion in Closet, or see the Shop tab.</p>
      ${!washCard()&&allItems().some(i=>isActive(i)&&i.dirty)?`<p class="hint"><b>${(n=>n+(n===1?' piece is':' pieces are'))(allItems().filter(i=>isActive(i)&&i.dirty).length)} in the wash.</b> Mark them clean in Closet when they are ready.</p><div class="row"><button class="btn" data-laundry-go="1">Open laundry</button></div>`:''}
      <div class="row">${own?`<button class="btn primary" data-owncat="${own}">Use clothes I own</button>`:'<button class="btn primary" data-act="addmenu">Add clothes</button>'}<button class="btn ghost" data-tab-go="shop">Open shopping list</button></div></div>`; return;
  }
  if(S.sel>=S.fits.length) S.sel=0;
  setTimeout(hydrateCuts,0);
  const ask=S.occ==='work'&&!S.settings.work&&!S.examples.length?`<div class="askcard"><b>What is the dress code at your work?</b><span>Wearcycle sorts your clothes for Work from it. Change it any time in Settings.</span>
    <div class="chips" style="flex-wrap:wrap">${Object.entries(DRESS_CODES).map(([k,d])=>`<button class="chip" data-wcode="${k}">${esc(d.label)}</button>`).join('')}</div></div>`:'';
  const top=remA+ask+pinCard();
  if(B){ box.innerHTML=top+lookbook()+todayLine()+whySection(); fitLooks(); const tr=pagerTrack(); if(tr) tr.addEventListener('wheel',pagerWheel,{passive:false}); }
  else { box.innerHTML=top+heroCard(S.fits[S.sel],S.sel)+todayLine()+optionIndex(); fitKit(); }
  // once more on the next frame: in other languages the text is translated after this render (i18n.js) and can wrap
  cancelAnimationFrame(fitRaf); fitRaf=requestAnimationFrame(()=>{ fitLooks(); fitKit(); });
  setTimeout(hydratePhotos,0);
  if(S.refocus){ const e=$(S.refocus); S.refocus=null; if(e&&document.activeElement===document.body) e.focus({preventScroll:true}); }
}
/* The day's notes on one line (v1.53.1): holidays in the next two weeks (the chosen one as an ink pill) and the
   laundry question. Upright phones: above the outfit. From 700px wide (B, and A on a phone turned sideways): in the
   day row, where it costs no height. It opens Reminders, which holds every action these notes had: Themed outfits
   per holiday; All clean, Choose, Not yet. While it shows on Outfits, the holiday bar under the header is hidden
   there (styles.css); Closet, Care and Shop keep the bar. */
const WASH_ICON='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="3" width="16" height="18" rx="2.5"/><circle cx="12" cy="13" r="4.5"/><path d="M8 6.5h.01M11 6.5h.01"/></svg>';
const holIcon=(h,cls)=>{ const L=HOLI_LOOK[h.id]; return L?`<svg class="${cls}" style="--hc:${L.accent}" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">${L.icon}</svg>`:`<i class="rdot" aria-hidden="true"></i>`; };
const holName=h=>h.inDays===0&&HOLI_LOOK[h.id]?HOLI_LOOK[h.id].hello:h.label;
const inWash=()=>allItems().filter(i=>isActive(i)&&i.dirty).length;
function remLine(){
  if(!S.loaded||!allItems().length||S.demo) return ''; // the example closet has no reminders to act on (v1.81.0)
  const hol=holidaysSoon(14), wash=washCard()?inWash():0; if(!hol.length&&!wash) return '';
  const items=hol.map(h=>`<span class="ri${S.theme===h.id?' on':''}">${holIcon(h,'rico')}<span>${holName(h)}</span></span>`);
  if(wash) items.push(`<span class="ri">${WASH_ICON}<span>In the wash</span><em class="rn">${wash}</em></span>`);
  return `<button class="remline" data-act="reminders" aria-haspopup="dialog">${items.join('')}${CHEV_R}</button>`;
}
function openReminders(){
  const hol=holidaysSoon(14), wc=washCard();
  openSheet(`<div class="remsheet">${sheetHead('Reminders')}
    ${hol.length?`<div class="field"><span class="lab">Holidays</span><ul class="remlist">${hol.map(h=>`<li class="remrow"><span class="remic">${holIcon(h,'')}</span>
      <span class="remtx"><b>${holName(h)}</b><span>${whenLabel(h.inDays)}</span></span>
      <button class="chip" data-theme-occ="${h.id}" aria-pressed="${S.theme===h.id}">Themed outfits</button>${h.tip?`<span class="remtip">${esc(h.tip)}</span>`:''}</li>`).join('')}</ul></div>`:''}
    ${wc?`<div class="field"><span class="lab">Laundry</span>${wc}</div>`:''}</div>`);
  const sh=$('#sheetRoot .sheet'), h=sh&&sh.querySelector('.sheet-h h3'); if(h){ h.id='remH'; sh.setAttribute('aria-labelledby','remH'); } // the dialog's name
}
/* Direction A, upright: when notes above the outfit (the reminders line, the offline banner, a question card) push
   Wear this under the tab bar, the kit's main pictures (or the board) give way, down to 100px (200px for the board),
   so Wear this stays in the first screen. Without such notes nothing changes. */
function fitKit(){
  const hero=document.querySelector('#fits .fit.hero.kitv'); if(!hero||!hero.getClientRects().length) return;
  hero.style.removeProperty('--kmax'); hero.style.removeProperty('--fmax');
  const cta=hero.querySelector('.ctarow'); if(!cta||!MQ_AUP.matches) return;
  const nav=document.querySelector('nav.tabs'), nr=nav&&nav.getClientRects().length?nav.getBoundingClientRect():null;
  const limit=(nr&&nr.top>innerHeight/2?nr.top:innerHeight)-8;
  const wl=hero.querySelector('.washline'), row=hero.querySelector('.actrow'), bot=e=>Math.ceil(e.getBoundingClientRect().bottom+window.scrollY-limit);
  const over=bot(wl||cta), over2=row?bot(row):0; if(over<=0&&over2<=0) return;
  const pic=hero.querySelector('.kit .kpic'), fl=hero.querySelector('.herokit .flatlay'), box=pic||fl; if(!box) return;
  // Wear this (and the laundry line) first, down to 100px; ‹ 1 of 4 ›, New ideas and More too, as long as the pictures keep 150px
  const h=box.getBoundingClientRect().height, a=pic?100:200, b=pic?150:260;
  hero.style.setProperty(pic?'--kmax':'--fmax',Math.floor(Math.min(h,Math.max(a,h-Math.max(0,over)),Math.max(b,h-Math.max(0,over2))))+'px');
}
const CHEV_L='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6"/></svg>';
const CHEV_R='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>';
const SWAP_ICON='<span class="swap" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M4 9h13l-4-4M20 15H7l4 4"/></svg></span>';
const PENCIL_ICON='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16v4Z"/><path d="m13 7 4 4"/></svg>';
const DOTS_ICON='<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.9"/><circle cx="12" cy="12" r="1.9"/><circle cx="19" cy="12" r="1.9"/></svg>';
const NEW_ICON='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 11a8 8 0 0 0-14.3-4L4 9M4 4v5h5M4 13a8 8 0 0 0 14.3 4L20 15M20 20v-5h-5"/></svg>';
const UNDO_ICON='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/></svg>';
const SHARE_ICON='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 15V3M7 8l5-5 5 5"/><path d="M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7"/></svg>';
const CHEV_D='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
// Header of the selected outfit on one line: title, style, match label (v1.83.0; the rank tile and Adjust are gone from it).
const CHECK_BIG='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>';
function fitHead(f,i){ const m=match(f);
  if(f.worn&&!S.when) return `<header class="fit-h set"><span class="setok">${CHECK_BIG}</span><span class="rk-l"><b class="setT">You’re set for today</b>${f.fact?`<span class="fact" data-notr>${f.fact.h}</span>`:''}</span></header>`;
  const title=f.edited?'Your version':i===0?(f.planned?'Planned last night':S.when?'Tomorrow’s pick':'Today’s pick'):'Option '+f.rank;
  return `<header class="fit-h slim"><b>${title}</b>${f.style&&STYLES[f.style]?`<em class="stylepill">${STYLES[f.style].label}</em>`:''}<span class="mt">${m.label}${bars(m.bars)}</span></header>`; }
function tapBar(f,i){ if(f.worn&&!S.when) return f.wash&&f.wash.length?`<p class="washline">${WASH_ICON}<span data-notr>${esc(I18N.t('To the wash after today: {A}',{A:f.wash.join(', ')}))}</span></p>`:'';
  return f.edited&&f.orig?`<div class="editbar"><span>You changed this outfit.</span><button class="btn sm" data-revert="${i}">${UNDO_ICON}Back to suggestion</button></div>`
  :`<p class="taphint">${SWAP_ICON}<span>Tap a piece to see it or swap it</span></p>`; }
function ctaRow(f,i){ return `<div class="ctarow">${S.when?(planHas(f)?'<button class="worn-ok linkish" data-act="unplan">✓ Planned for tomorrow · Undo</button>':`<button class="btn cta grow" data-plan="${i}">Plan for tomorrow</button>`):f.worn?'<button class="worn-ok linkish" data-act="todaylog">Wearing today · Edit</button>':`<button class="btn cta grow" data-wear="${i}">Wear this</button>`}</div>`; }
/* Under Wear this (v1.83.0): ‹ 1 of 4 › steps through the outfits (off at each end; a swipe does the same), New ideas, and
   More (three dots): share, log something else, style, outer layer, view and palette. */
function actRow(i){ const n=S.fits.length;
  return `<div class="actrow">${n>1?`<div class="stepper"><button type="button" data-step-opt="-1" aria-label="Previous option"${i?'':' disabled'}>${CHEV_L}</button><span class="cnt">${i+1} of ${n}</span><button type="button" data-step-opt="1" aria-label="Next option"${i<n-1?'':' disabled'}>${CHEV_R}</button></div>`:''}<button type="button" class="btn" id="shuffleBtn">${NEW_ICON}<span>New ideas</span></button><button type="button" class="btn dotsbtn" data-act="adjust" aria-label="More" aria-haspopup="dialog">${DOTS_ICON}</button></div>`; }
function focusStep(d){ const b=document.querySelector(`#fits [data-step-opt="${d}"]:not(:disabled)`)||document.querySelector('#fits [data-step-opt]:not(:disabled)'); if(b) b.focus({preventScroll:true}); }
function addRow(f,i,o){
  const canAddUnder=o.top&&!o.under&&layeredOver(o.top)&&swapCandidates(o,'under',allItems(),S.occ,ctx()).length;
  const canAddBelt=!f.worn&&o.bottom&&!(o.acc||[]).some(a=>a.cat==='belt')&&beltOpts(o).length>0;
  return canAddUnder||canAddBelt?`<div class="addrow">${canAddUnder?`<button class="btn sm ghost addunder" data-addunder="${i}">+ Wear a t-shirt underneath</button>`:''}${canAddBelt?`<button class="btn sm ghost addunder" data-addbelt="${i}">+ Wear a belt</button>`:''}</div>`:'';
}
// Reasons without the color-harmony line (the palette strip shows that one).
function reasonsOf(f,o){ const hw=WardrobeLogic.harmony(coreOf(o).map(primary).filter(c=>COLORS[c])).why; return f.reasons.filter(r=>r.t!==hw); }
const whyLi=r=>`<li class="${r.neg?'neg':''}">${esc(r.t)}</li>`;
const notesPill=n=>n?` <span class="warnn">${n} note${n>1?'s':''}</span>`:'';
function rankNote(){ return `<p class="hint">Ranked by color harmony, dress level, how long pieces have rested${wxForScore()?(S.when?', tomorrow’s weather':', today’s weather'):''}${S.settings.palette&&S.settings.palette!=='any'?' and your palette':''}. Tap any piece to swap it.</p>`; }
// Two reasons in view (a note, if there is one, comes first), the others and the ranking rule folded.
function whyTwo(f,o){ const rs=reasonsOf(f,o), two=rs.filter(r=>r.neg).concat(rs.filter(r=>!r.neg)).slice(0,2), rest=rs.filter(r=>!two.includes(r));
  return `${two.length?`<ul class="why why1">${two.map(whyLi).join('')}</ul>`:''}
      <details class="whybox"><summary>${rest.length?(rest.length===1?'1 more reason':rest.length+' more reasons'):'Why this outfit?'}${notesPill(rest.filter(r=>r.neg).length)}${CHEV_D}</summary>${rest.length?`<ul class="why">${rest.map(whyLi).join('')}</ul>`:''}${rankNote()}</details>`; }
// Direction A: the selected outfit as a kit (or the flat-lay board when chosen in Adjust), Wear this right under it,
// then ‹ 1 of 4 ›, New ideas and More, the tap hint (or Back to suggestion), two reasons and "N more reasons".
function heroCard(f,i){ const o=hydrate(f.ids), done=f.worn&&!S.when;
  return `<article class="fit hero kitv">${fitHead(f,i)}
    <div class="herokit" data-swipe="1">${viewNow()==='board'?flatlay(o,i,true):kitHtml(o,i)}</div>
    <div class="herometa">${ctaRow(f,i)}${done?tapBar(f,i):''}${actRow(i)}${done?'':tapBar(f,i)}${addRow(f,i,o)}
      ${whyTwo(f,o)}
      ${paletteStrip(o)}${cutNote(o)}</div></article>${monthNote()}${ydayNote()}`;
}
/* Yesterday not logged (v1.78.0, owner 2026-12-05: "I forgot to log it and for today it is recommending several clothes
   that I wore yesterday"). Under today's pick, while the person logs outfits (one in the last 14 days) and nothing is
   logged for yesterday; ✕ hides it until the next day. It opens What I wore on Yesterday with nothing selected. */
/* The month before is ready to look back on (v1.82.0): in the first 7 days of a month, until it is opened or dismissed. */
const prevMonth=()=>{ const d=new Date(); return new Date(d.getFullYear(),d.getMonth()-1,1); };
function monthNote(){ if(S.when||new Date().getDate()>7) return ''; const p=prevMonth(), y=p.getFullYear(), m=p.getMonth(); let off=null; try{ off=localStorage.getItem('wearcycle.monthOff'); }catch(e){}
  if(off===monthKey(y,m)||!recapReady(y,m)) return '';
  return `<div class="ydaynote month" role="note"><span class="t" data-notr>${esc(I18N.t('Your {A} is ready',{A:monthName(y,m)}))}</span><button type="button" class="btn sm" data-recap="${y}-${m}">See it</button><button type="button" class="iconbtn" data-act="monthOff" aria-label="Dismiss">✕</button></div>`; }
function ydayNote(){ if(S.when||(S.fits[S.sel]&&S.fits[S.sel].worn)) return ''; const y=yesterdayISO(), L=allLog(); let off=null; try{ off=localStorage.getItem('wearcycle.ydayOff'); }catch(e){}
  if(off===y||L.some(e=>e.date===y)) return '';
  const from=new Date(Date.now()-14*DAY).toISOString().slice(0,10); if(!L.some(e=>e.date>=from)) return '';
  return `<div class="ydaynote" role="note"><span class="t">Nothing logged for yesterday</span><button type="button" class="btn sm" data-act="logYesterday">Log yesterday</button><button type="button" class="iconbtn" data-act="ydayOff" aria-label="Dismiss">✕</button></div>`; }
// Direction A: the other options as an index, one row each: number, small pictures, piece names and match.
function optionIndex(){
  const n=S.fits.length;
  return `<section class="alts" aria-labelledby="altsH"><div class="alts-h"><h3 id="altsH">${n>1?'More options':'Only one outfit fits'}</h3></div>
    ${n>1?`<ol class="optlist">${S.fits.map((f,i)=>i===S.sel?'':optRow(f,i)).join('')}</ol>`:`<p class="hint">Add or tag more pieces for ${esc(OCC[S.occ].label.toLowerCase())} to get more options.</p>`}</section>`;
}
function optRow(f,i){ const o=hydrate(f.ids), m=match(f), names=coreOf(o).map(x=>x.name).join(', ');
  const pics=[o.onepiece||o.top,!o.onepiece&&o.bottom,o.shoes].filter(Boolean);
  return `<li><button class="orow" data-sel="${i}" aria-label="Option ${f.rank}, ${m.label}: ${esc(names)}"><span class="onum" aria-hidden="true">${pad2(f.rank)}</span>
    <span class="ominis" aria-hidden="true">${pics.map(it=>`<span class="om">${smallPic(it)}</span>`).join('')}</span>
    <span class="otx" aria-hidden="true"><b data-notr>${esc(names)}</b><span>${m.label}${bars(m.bars)}</span></span></button></li>`; }
// Direction B: the looks as pages. Below 1100px one look per page, the full width of the column, in a row (.lb-track)
// that follows the finger and turns at most one page per swipe (pagerDrag, v1.53.4: the browser's own scroll snap
// let a mid-size swipe on the owner's tablet run on to the last look); the arrows, the arrow keys and a
// touchpad's sideways swipe turn it too. The page turned to becomes the selected one (pagerPick). Pages other
// than the selected one are inert, so Tab and screen readers see one outfit. From 1100px: splitBook.
function lookbook(){ return MQ_W.matches?splitBook():pagerBook(); }
const oneNote=()=>`<p class="hint lbone"><b>Only one outfit fits</b> Add or tag more pieces for ${esc(OCC[S.occ].label.toLowerCase())} to get more options.</p>`;
const stage=(f,o,i)=>`<div class="stage">${viewNow()==='board'?flatlay(o,i,true):kitHtml(o,i)}</div>`;
// From 1100px (v1.83.0): the selected outfit on the left, as large as the window allows; Wear this, the reasons and the
// other outfits in a column on the right, where three small boards used to leave the space under them empty.
function splitBook(){
  const i=S.sel, f=S.fits[i], n=S.fits.length, o=hydrate(f.ids), done=f.worn&&!S.when;
  return `<section class="lb split" aria-label="Outfits"><article class="look cur fit hero" data-k="${i}">${stage(f,o,i)}
    <div class="panelr">${fitHead(f,i)}${ctaRow(f,i)}${done?tapBar(f,i):''}${actRow(i)}${done?'':tapBar(f,i)}${addRow(f,i,o)}<div class="why2">${whyTwo(f,o)}</div>
    ${n>1?`<div class="alts3"><h3>More options</h3><div class="a3">${S.fits.map((x,k)=>k===i?'':lookAlt(x,k)).join('')}</div></div>`:oneNote()}</div></article></section>`;
}
function pagerBook(){
  const n=S.fits.length, sel=S.sel;
  return `<section class="lb pager n${n}" aria-label="Outfits"><div class="lb-view"><div class="lb-track" style="--k:${sel}">${S.fits.map((f,k)=>lookCur(f,k,k===sel)).join('')}</div></div>
    <div class="lbnav">${actRow(sel)}${n<2?oneNote():''}</div></section>`;
}
// Move the row to page k: --k picks the page (a share of the row's width, so a resize needs nothing); while a finger
// drags it, an inline transform in pixels holds it instead (one element restyled per move, not a custom property that
// every page would recompute: review-animations). glide: slide there (only without reduced motion, styles.css).
const pagerTrack=()=>document.querySelector('#fits .lb.pager .lb-track');
function pagerSet(k,glide){ const tr=pagerTrack(); if(!tr) return; tr.classList.toggle('glide',!!glide); tr.style.setProperty('--k',k); tr.style.transform=''; }
// The page the pager settled on becomes the selected outfit: the pages, the count and Why this outfit follow, without
// redrawing the pages (a redraw would interrupt the swipe and reload pictures).
function pagerPick(k){ const lb=document.querySelector('#fits .lb.pager'); if(!lb||!S.fits[k]) return;
  S.sel=k; if(k) guard();
  lb.querySelectorAll('.lb-track>.look').forEach(p=>{ const on=+p.dataset.k===k; p.classList.toggle('cur',on); p.classList.toggle('fit',on); p.classList.toggle('hero',on); p.inert=!on; });
  pagerMark(k);
  const ws=document.querySelector('#fits .whysec'); if(ws) ws.outerHTML=whySection(); sideNav();
  setTimeout(hydratePhotos,0); }
// "2 of 4" and the arrows follow the page the finger is about to turn to; the rest waits for the release.
function pagerMark(k){ const nav=document.querySelector('#fits .lb.pager .lbnav .stepper'); if(!nav) return; const n=S.fits.length;
  nav.querySelector('[data-step-opt="-1"]').disabled=k<=0; nav.querySelector('[data-step-opt="1"]').disabled=k>=n-1;
  const pc=nav.querySelector('.cnt'); if(pc.dataset.k!==String(k)){ pc.dataset.k=k; pc.textContent=(k+1)+' of '+n; } }
// Arrows and arrow keys in the pager: select the page and slide to it on a tap or click, at once from the
// keyboard (review-animations: keyboard-initiated actions get no animation) or when motion is reduced.
function pagerGo(k,kb){ const tr=pagerTrack(); if(!tr||!dirB()||MQ_W.matches) return false;
  const n=S.fits.length; k=(k+n)%n; if(!S.fits[k]) return false;
  pagerPick(k); pagerSet(k,!kb&&!reduceMotion()); return true; }
// A finger (or pen) on the row: it follows the finger sideways (vertical moves stay with the page, touch-action pan-y),
// and on release turns one page when the drag passed a fifth of the width or ended in a flick that way, never more;
// otherwise it goes back. Past the first or last look it moves at a third of the finger's speed and goes back.
const PGD={id:null};
document.addEventListener('pointerdown',e=>{ if(e.pointerType==='mouse'||!e.isPrimary||S.fits.length<2) return;
  const tr=e.target.closest&&e.target.closest('#fits .lb.pager .lb-track'); if(!tr) return;
  PGD.id=e.pointerId; PGD.x0=e.clientX; PGD.y0=e.clientY; PGD.on=false; PGD.d=0; PGD.w=tr.clientWidth||1; PGD.pts=[[e.timeStamp,e.clientX]]; },{passive:true});
document.addEventListener('pointermove',e=>{ if(e.pointerId!==PGD.id) return; const tr=pagerTrack(); if(!tr){ PGD.id=null; return; }
  const dx=e.clientX-PGD.x0, dy=e.clientY-PGD.y0;
  if(!PGD.on){ if(Math.abs(dx)<8&&Math.abs(dy)<8) return; if(Math.abs(dy)>Math.abs(dx)){ PGD.id=null; return; }
    // caught mid-slide: start from where the row is drawn now, not from where it was going
    const m=new DOMMatrixReadOnly(getComputedStyle(tr).transform), gap=parseFloat(getComputedStyle(tr).columnGap)||0;
    PGD.base=-S.sel*(PGD.w+gap); PGD.from=m.m41-PGD.base; PGD.on=true; tr.classList.remove('glide'); try{ tr.setPointerCapture(e.pointerId); }catch(err){} }
  const n=S.fits.length; let d=PGD.from+dx; if((S.sel===0&&d>0)||(S.sel===n-1&&d<0)) d/=3; d=Math.max(-PGD.w,Math.min(PGD.w,d));
  PGD.d=d; PGD.pts.push([e.timeStamp,e.clientX]); if(PGD.pts.length>6) PGD.pts.shift();
  tr.style.transform='translateX('+(PGD.base+d)+'px)'; pagerMark(Math.max(0,Math.min(n-1,S.sel+(d<-PGD.w/2?1:d>PGD.w/2?-1:0)))); },{passive:true});
function pagerDragEnd(e){ if(e.pointerId!==PGD.id) return; PGD.id=null; if(!PGD.on) return; swiped=Date.now();
  const p=PGD.pts, a=p[0], b=p[p.length-1], v=(b[1]-a[1])/Math.max(1,b[0]-a[0]), d=PGD.d, n=S.fits.length; // v: px per ms over the last moves
  let k=S.sel; if(e.type==='pointerup'&&(Math.abs(d)>PGD.w*0.2||(Math.abs(v)>0.3&&Math.sign(v)===Math.sign(d)))) k=Math.max(0,Math.min(n-1,k+(d<0?1:-1)));
  if(k!==S.sel) pagerPick(k); else pagerMark(k);
  pagerSet(k,!reduceMotion()); }
document.addEventListener('pointerup',pagerDragEnd,{passive:true});
document.addEventListener('pointercancel',pagerDragEnd,{passive:true});
// A touchpad's sideways swipe (two fingers) turns one page per gesture; the gesture ends after 250 ms without events.
function pagerWheel(e){ if(Math.abs(e.deltaX)<=Math.abs(e.deltaY)) return; e.preventDefault();
  const W=pagerWheel; if(e.timeStamp-(W.t||0)>250){ W.acc=0; W.done=false; } W.t=e.timeStamp; if(W.done) return; W.acc+=e.deltaX;
  if(Math.abs(W.acc)>40){ W.done=true; const k=Math.max(0,Math.min(S.fits.length-1,S.sel+(W.acc>0?1:-1))); if(k!==S.sel){ pagerPick(k); pagerSet(k,!reduceMotion()); } } }
function lookCur(f,i,cur=true){ const o=hydrate(f.ids);
  return `<article class="look${cur?' cur fit hero':''}" data-k="${i}"${cur?'':' inert'}>${fitHead(f,i)}${stage(f,o,i)}${ctaRow(f,i)}${f.worn||f.edited?tapBar(f,i):''}</article>`; }
function lookAlt(f,i){ const o=hydrate(f.ids), m=match(f);
  const cells=flOrder(flCells(o)).map(c=>`<span class="fl ${c.small?'small':''}" style="left:${c.x}%;top:${c.y}%;width:${c.w}%;height:${c.h}%">${flVisual(c.it)}</span>`).join('');
  return `<button class="look alt" data-sel="${i}" aria-label="Option ${f.rank}, ${m.label}: ${esc(coreOf(o).map(x=>x.name).join(', '))}"><span class="flatlay">${cells}</span><span class="altm" aria-hidden="true"><b>${m.label}</b>${bars(m.bars)}</span></button>`; }
// Direction B, under the outfit: on the pager the tap hint and the reasons, which follow the page turned to; on both, the
// palette with the weather advice, the cut-out note, and the month and yesterday lines (inside the section, so turning a
// page replaces them instead of adding a second copy).
function whySection(){ const f=S.fits[S.sel]; if(!f) return ''; const o=hydrate(f.ids), W=MQ_W.matches;
  return `<section class="whysec${W?' line':''}">${W?'':`${f.worn||f.edited?'':tapBar(f,S.sel)}${addRow(f,S.sel,o)}<div class="why2">${whyTwo(f,o)}</div>`}
    <div class="whycols"><div>${paletteStrip(o)}</div><div>${cutNote(o)}</div></div>${monthNote()}${ydayNote()}</section>`; }
// Direction B: the selected board is square and sized so "Wear this" stays in the first screen (SCREENS.md: every
// iPad and Windows size, 1366x630 included), never more than its share of the row, and never under 240px.
function fitLooks(){
  const lb=document.querySelector('#fits .lb'); if(!lb||!lb.isConnected||!lb.clientWidth) return; // hidden (another tab): goTab sizes it on return
  const cur=lb.querySelector('.look.cur'), stage=cur&&cur.querySelector('.stage'), cta=cur&&cur.querySelector('.ctarow'); if(!stage||!cta) return;
  const n=S.fits.length, W=lb.clientWidth, pager=lb.classList.contains('pager');
  if(!pager){ const top=stage.getBoundingClientRect().top+window.scrollY; // split: as tall as the window allows, up to 56% of the row
    lb.style.setProperty('--cur',Math.floor(Math.max(240,Math.min(W*.56,window.innerHeight-top-24)))+'px'); return; }
  // The pager keeps its arrows in the first screen too: they are the only sign that more outfits follow.
  // side: Wear this and the rest beside the board instead of under it (the board fills the height, not the width).
  const nav=n>1?lb.querySelector('.lbnav'):null;
  const fit=(byW,side)=>{ const low=side?cta:nav||cta; let size=byW;
    for(let k=0;k<3;k++){
      lb.style.setProperty('--cur',Math.floor(size)+'px');
      const s=stage.getBoundingClientRect(), c=low.getBoundingClientRect();
      const avail=window.innerHeight-(s.top+window.scrollY)-Math.max(0,c.bottom-s.bottom)-16;
      size=Math.max(Math.min(byW,240),Math.min(byW,s.width*avail/Math.max(1,s.height)));
    }
    lb.style.setProperty('--cur',Math.floor(size)+'px'); return size; };
  lb.classList.remove('side');
  const size=fit(W,false);
  // a page wider than its board by a 300px column (short windows, Windows): put that column beside the board
  if(W-size>=324){ lb.classList.add('side'); fit(W-324,true); sideNav(); }
}
// In that column the row of ‹ 1 of 4 ›, New ideas and More (outside the pages, so it stays while they slide) goes under Wear this.
function sideNav(){ const lb=document.querySelector('#fits .lb.pager.side'), cur=lb&&lb.querySelector('.look.cur'), last=cur&&cur.lastElementChild; if(last) lb.style.setProperty('--navy',Math.round(last.getBoundingClientRect().bottom-lb.getBoundingClientRect().top+12)+'px'); }
let fitRaf=0; window.addEventListener('resize',()=>{ cancelAnimationFrame(fitRaf); fitRaf=requestAnimationFrame(()=>{ fitLooks(); fitKit(); }); });
if(document.fonts&&document.fonts.ready) document.fonts.ready.then(()=>{ fitLooks(); fitKit(); });
// The kit (direction A): the main garments as 4:5 pictures with category and name, then shoes, belt and
// accessories in one row with their names. A dress alone brings the shoes up to the main row.
function kitHtml(o,i){
  const main=[o.coat&&['coat',o.coat],o.outer&&['outer',o.outer],o.onepiece?['onepiece',o.onepiece]:o.top&&['top',o.top],o.under&&['under',o.under],!o.onepiece&&o.bottom&&['bottom',o.bottom]].filter(Boolean);
  const small=(o.shoes?[['shoes',o.shoes]]:[]).concat(o.acc.map((a,k)=>['acc'+k,a]));
  if(main.length<2&&small.length&&small[0][0]==='shoes') main.push(small.shift());
  const kind=(slot,it)=>slot==='coat'?'Coat':slot==='outer'?'Layer':slot==='under'?'Underneath':(slot==='top'&&o.under&&canOpen(o.top))?'Top, worn open':CAT[it.cat].label;
  const piece=(slot,it,big)=>`<button class="kt${big?'':' sm'}" data-swap="${i}" data-slot="${slot}" aria-label="${esc(CAT[it.cat].label)}: ${esc(it.name)}. Tap to see it"><span class="kpic">${kitPic(it,big)}</span><span class="kn" aria-hidden="true">${big?`<span class="k">${esc(kind(slot,it))}</span>`:''}<span class="nm" data-notr>${esc(it.name)}</span></span></button>`;
  return `<div class="kit n${main.length}" data-swipe="1">${main.map(([s,it])=>piece(s,it,1)).join('')}</div>${small.length?`<div class="kitsm">${small.map(([s,it])=>piece(s,it,0)).join('')}</div>`:''}`;
}
// Pictures: the cut-out (on the cream canvas) wherever a piece has one, large or small (owner, 2026-10-27: one look
// for the whole outfit); without one, the full photo where a piece is drawn large (hydratePhotos measures and
// upgrades) and the thumbnail where it is drawn small. Cut-outs are downloaded once and kept on the phone.
function kitPic(it,big){ const src=thumbSrc(it); if(!src) return glyph(it);
  return `<img src="${esc(src)}" alt="" class="${it.box?'fitted':'cover'}"${it.cut?` data-cut="${esc(it.id)}"`:big&&it.photo&&!isEx(it)?` data-photo="${esc(it.id)}"`:''}>`; }
function smallPic(it){ const src=thumbSrc(it); return src?`<img src="${esc(src)}" alt="" loading="lazy" class="${it.box?'fitted':'cover'}"${it.cut?` data-cut="${esc(it.id)}"`:''}>`:glyph(it); }
// A piece without a cut-out drawn larger than its thumbnail: a 1024px copy of its photo, kept with the cut-outs on the
// device, so later opens download nothing (sign-out clears that cache). Since v1.62.1 the copy comes from the one stored
// with the piece (items.body.med) instead of the full photo; a device that has to read the full photo of a piece with no
// stored copy stores one, once (storeMed). Tiles cropped to Claude's box crop the stored copy, or the full photo when
// that crop would still be drawn larger than its file (need: device pixels along the tile's longer side).
const MED=new Map(), MEDUP=new Set();
function medUrl(it,boxed,need=0){ const b=boxed&&validBox(it.box)?it.box:null, key=it.photo+(b?'#'+b.map(v=>v.toFixed(3)).join(','):''), mk=key+(b&&need?'@'+Math.ceil(need/64):'');
  if(MED.has(mk)) return MED.get(mk);
  const p=(async()=>{ let blob=null, px=0; const k=cutKey((b?'m1024b/':'m1024/')+key);
    try{ const c=await caches.open('wearcycle-cutouts'); const hit=await c.match(k);
      if(hit){ const hp=+hit.headers.get('X-Px')||0; if(!(b&&need&&hp&&hp<1024&&hp*1.1<need)) blob=await hit.blob(); }
      if(!blob&&sb&&S.online){ let stored=false;
        if(it.med&&it.med!==it.photo){ try{ const m=await photoBlob(it.med); stored=true;
          if(!b){ blob=m; px=1024; } else { const info={}; const cb=await cropBlob(m,b,1024,info); if(!need||info.px*1.1>=need||info.px>=1024){ blob=cb; px=info.px; } } }catch(e){} }
        if(!blob){ const src=await photoBlob(it.photo); const info={}; blob=b?await cropBlob(src,b,1024,info):await shrink(src,1024); px=info.px||1024;
          if(!stored&&it.med!==it.photo) storeMed(it,src,b?null:blob); }
        if(blob) await c.put(k,new Response(blob,{headers:{'Content-Type':blob.type||'image/jpeg','X-Px':String(px)}})); } }catch(e){}
    return blob?URL.createObjectURL(blob):''; })();
  MED.set(mk,p); p.then(u=>{ if(!u) MED.delete(mk); }); return p; }
// Stores the 1024px copy of a photo that has none (photos added before v1.62.1, or whose copy failed to upload), once per
// photo per session. Only med is added to the row as it is on the server, and only if the row has not changed since it
// was read (updated_at), so an edit made meanwhile (here or on another device) is never overwritten; when the piece
// has a new photo or is gone by then, the copy just uploaded is removed again.
async function storeMed(it,src,copy){ if(!it||!it.photo||isEx(it)||!UID||!canWrite()||MEDUP.has(it.photo)) return; MEDUP.add(it.photo);
  try{ const img=await decode(src); const big=Math.max(img.width||0,img.height||0)>1024; if(img.close) img.close();
    const path=big?await uploadMed(it.photo,copy||await shrink(src,1024)):it.photo; if(!path) return;
    let done=false;
    for(let n=0;n<3&&!done;n++){ const r=await sb.from('items').select('body,updated_at').eq('id',it.id).maybeSingle(); if(r.error) return;
      const body=r.data&&r.data.body; if(!body||body.photo!==it.photo){ if(big) removePhoto(path); return; }
      if(body.med===path){ done=true; break; }
      const w=await sb.from('items').update({body:Object.assign({},body,{med:path}),updated_at:new Date().toISOString()}).eq('id',it.id).eq('updated_at',r.data.updated_at).select('id');
      if(w.error) return; done=Array.isArray(w.data)&&w.data.length>0; }
    if(!done) return;
    const cur=S.items.get(it.id); if(cur&&cur.photo===it.photo&&cur.med!==path){ cur.med=path; saveCache(); } }catch(e){} }
// The 1024px copy of a photo cropped to Claude's box, framed like the thumbnail (cropThumb), for tiles cropped to the clothes.
async function cropBlob(blob,box,size,info){ const u=await cropThumb(blob,box,size,info); return await (await fetch(u)).blob(); }
function hydratePhotos(){ document.querySelectorAll('#fits img[data-photo]').forEach(img=>{ if(img.closest('.lb.pager .look:not(.cur)')) return; // other pages: when they are turned to
  const go=()=>{ if(!img.isConnected||!img.dataset.photo) return; const r=img.getBoundingClientRect(); if(!r.width) return;
    if(Math.max(r.width,r.height)*(window.devicePixelRatio||1)<=(img.naturalWidth||0)*1.1) return;
    const it=byId(img.dataset.photo); img.removeAttribute('data-photo'); if(!it||!it.photo) return;
    medUrl(it).then(u=>{ if(u&&img.isConnected) img.src=u; }); };
  if(img.complete) go(); else img.addEventListener('load',go,{once:true}); }); }
// The outfit's color story: one swatch per main piece (in wearing order) and the harmony rule it follows.
function paletteStrip(o){
  const core=coreOf(o); const h=WardrobeLogic.harmony(core.map(primary).filter(c=>COLORS[c]));
  const adv=adviceText();
  return `<div class="palette"><span class="sws">${core.filter(i=>COLORS[primary(i)]).map(i=>`<span class="sw" style="background:${shadeOf(i,primary(i))}" title="${esc(colorName(primary(i)))}: ${esc(i.name)}"></span>`).join('')}</span>
    <span class="pl"><b>${esc(h.why)}</b>${adv?`<span>${esc(adv)}</span>`:''}</span></div>`;
}
function palNow(){ return paletteOf(S.settings.palette||'any',S.settings.paletteCustom); }
function palDesc(p){ return (S.settings.palette==='custom'&&p.colors)?p.colors.map(colorName).join(', '):p.desc; }
// More (v1.83.0; it was Adjust): the outfit's other actions, the style of the day, the outer layer, the view and the palette.
function openAdjust(){
  const auto=needsLayer(wxForScore()), pal=palNow(), so=S.styleOpts;
  openSheet(sheetHead('More')+`
   <div class="mlist"><button type="button" data-act="share">${SHARE_ICON}<span class="t">Share this outfit</span>${CHEV_R}</button><button type="button" data-act="logOther">${PENCIL_ICON}<span class="t">Wore something else? Log it</span>${CHEV_R}</button></div>
   ${so?`<div class="field"><span class="lab">Style</span><div class="chips" role="group" aria-label="Style" style="flex-wrap:wrap">${so.all.map(([k,l,notr])=>`<button class="chip" data-stoday="${esc(k)}" aria-pressed="${so.cur===k}" ${notr?'data-notr':''}>${esc(l)}</button>`).join('')}<button class="chip" data-act="inspo">+ From a photo</button></div>${so.msg?`<p class="hint">${esc(so.msg)}</p>`:''}</div>`:''}
   <div class="field"><span class="lab">Outer layer</span><div class="chips">${[['auto','Auto'+(wxForScore()?(auto?' (on today)':' (off today)'):'')],['on','Always add'],['off','None']].map(([k,l])=>`<button class="chip" data-layer="${k}" aria-pressed="${S.layerMode===k}">${l}</button>`).join('')}</div>
     <p class="hint">Auto adds a jacket or coat when it is below 15° or wet.</p></div>
   <div class="field"><span class="lab">Show outfits as</span><div class="chips"><button class="chip" data-view="board" aria-pressed="${viewNow()==='board'}">Flat-lay</button><button class="chip" data-view="pieces" aria-pressed="${viewNow()!=='board'}">Pieces</button></div></div>
   <div class="field"><span class="lab">Style palette</span><button class="btn" data-act="palettes" style="justify-content:space-between">${esc(pal.label)}<span class="hint">Change</span></button></div>`);
}
/* Flat-lay board, laid out in wearing order so every outfit reads the same way:
   left column = upper body (outer layer, top, t-shirt underneath) stacked top to bottom;
   right column = trousers, then shoes; accessories in a row under the left column.
   Each piece is fitted inside its own cell (no overlaps), so pieces keep consistent sizes. Units: % of a 4:5 board. */
function flCells(o){
  const upper=[o.coat&&['coat',o.coat],o.outer&&['outer',o.outer],o.onepiece?['onepiece',o.onepiece]:o.top&&['top',o.top],o.under&&['under',o.under]].filter(Boolean);
  const bottom=!o.onepiece&&o.bottom?['bottom',o.bottom]:null;
  const acc=o.acc.map((a,k)=>['acc'+k,a]);
  const cells=[], G=2;
  const L={x:4,w:44}, R={x:52,w:44};
  const accH=acc.length?16:0, colBot=96-(accH?accH+G:0);
  const n=Math.max(1,upper.length), h=(colBot-4-(n-1)*G)/n;
  upper.forEach(([slot,it],k)=>cells.push({slot,it,x:L.x,y:4+k*(h+G),w:L.w,h}));
  if(acc.length){ const m=acc.length, w=Math.min(22,(92-(m-1)*G)/m), x0=4+(92-(m*w+(m-1)*G))/2;
    acc.forEach(([slot,it],k)=>cells.push({slot,it,x:x0+k*(w+G),y:96-accH,w,h:accH,small:1})); }
  const colH=colBot-4;
  if(bottom){ const sh=o.shoes?Math.round(colH*0.3):0; cells.push({slot:bottom[0],it:bottom[1],x:R.x,y:4,w:R.w,h:colH-(sh?sh+G:0)});
    if(o.shoes) cells.push({slot:'shoes',it:o.shoes,x:R.x,y:colBot-sh,w:R.w,h:sh}); }
  else if(o.shoes) cells.push({slot:'shoes',it:o.shoes,x:R.x,y:4+colH*0.35,w:R.w,h:colH*0.3});
  return cells;
}
// Board cells in reading order for the keyboard: the upper body, then trousers and shoes, then the accessories row.
const flOrder=cells=>cells.slice().sort((a,b)=>(a.small?1:0)-(b.small?1:0));
function flatlay(o,i,big){
  const parts=flOrder(flCells(o)).map(c=>`<button class="fl ${c.small?'small':''} ${c.it.cut?'iscut':''}" style="left:${c.x}%;top:${c.y}%;width:${c.w}%;height:${c.h}%" data-swap="${i}" data-slot="${c.slot}" aria-label="${esc(CAT[c.it.cat].label)}: ${esc(c.it.name)}. Tap to see it">${flVisual(c.it,big&&!c.small)}</button>`);
  return `<div class="flatlay" data-swipe="1">${parts.join('')}</div>`;
}
// Pieces of the selected outfit still on their floor photo, with the button that makes their cut-outs.
function cutNote(o){ const miss=flCells(o).map(c=>c.it).filter(needsCut);
  return miss.length&&!CUT.busy?`<div class="cutnote"><span>${miss.length} piece${miss.length>1?'s':''} still on the floor photo.</span><button class="btn sm primary" data-act="cutOutfit">Make cut-outs</button></div>`:(CUT.busy?'<div class="cutnote"><span>Making cut-outs… you can keep using the app.</span></div>':''); }
function flVisual(it,big){ const src=thumbSrc(it); return `<img ${it.cut?`data-cut="${esc(it.id)}"`:big&&src&&it.photo&&!isEx(it)?`data-photo="${esc(it.id)}"`:''} src="${esc(src||'')}" alt="" ${src?'':'hidden'}>${src?'':glyph(it)}`; }
// After each render, swap in the transparent cut-outs (loaded from the phone's cache, or downloaded once).
function hydrateCuts(){ document.querySelectorAll('img[data-cut]').forEach(img=>{ const it=byId(img.dataset.cut); cutUrl(it).then(u=>{ if(u&&img.isConnected){ img.src=u; img.hidden=false; img.classList.add('cut'); CUT.missing.delete(it.id); }
    else if(!u&&it&&it.cut&&S.online&&!CUT.missing.has(it.id)){ CUT.missing.add(it.id); if(ED&&ED.id===it.id) drawEditor(); } }); }); }
/* ---------- possible duplicates (v1.58.7, owner 2026-10-29: three pieces were imported twice) ----------
   Each piece's 256px picture gets a fingerprint on the phone: a difference hash across and down the middle of the
   picture (128 bits, so light and small shifts barely change it) and a 3x3 grid of average colors. Nothing is sent
   or stored. A pair is flagged when the pictures are nearly the same, or very similar with the same category and
   main color (nearly the same: re-imports measured 1 to 7 of 128 bits apart; different pieces on their own floors 25+). "Different pieces" is remembered in settings.dupOk ("idA|idB"). */
const DUPSIG=new Map();
function dupSig(it){ const src=thumbSrc(it); if(!src) return Promise.resolve(null); const c=DUPSIG.get(it.id); if(c&&c.src===src) return c.p;
  const p=new Promise(res=>{ const im=new Image(); im.onload=()=>{ try{
      const sw=im.naturalWidth, sh=im.naturalHeight, sx=sw*0.1, sy=sh*0.1, cw=sw*0.8, ch=sh*0.8; // the middle: borders are mostly floor
      const cv=document.createElement('canvas'); cv.width=9; cv.height=9; const x=cv.getContext('2d',{willReadFrequently:true});
      x.drawImage(im,sx,sy,cw,ch,0,0,9,9); const d=x.getImageData(0,0,9,9).data, g=i=>0.299*d[i*4]+0.587*d[i*4+1]+0.114*d[i*4+2];
      const bits=[]; for(let y=0;y<8;y++) for(let k=0;k<8;k++){ bits.push(g(y*9+k)>g(y*9+k+1)?1:0); bits.push(g(k*9+y)>g((k+1)*9+y)?1:0); }
      const cg=document.createElement('canvas'); cg.width=3; cg.height=3; const y2=cg.getContext('2d',{willReadFrequently:true}); y2.drawImage(im,sx,sy,cw,ch,0,0,3,3);
      res({bits,col:[...y2.getImageData(0,0,3,3).data].filter((_,i)=>i%4!==3)}); }catch(e){ res(null); } };
    im.onerror=()=>res(null); im.src=src; });
  DUPSIG.set(it.id,{src,p}); return p; }
function dupScore(a,b){ let h=0; for(let i=0;i<a.bits.length;i++) h+=a.bits[i]!==b.bits[i]?1:0; let c=0; for(let i=0;i<a.col.length;i++) c+=Math.abs(a.col[i]-b.col[i]); return {h,c:c/a.col.length}; }
const DUP_SAME={h:6,c:6}, DUP_LIKE={h:16,c:14}; // of 128 bits / mean color step; tuned on test photos (decisions log, v1.58.7)
function dupKey(a,b){ return [a,b].sort().join('|'); }
async function dupPairs(onlyIds){
  const ok=new Set(S.settings.dupOk||[]); const items=allItems().filter(it=>isActive(it)&&!isEx(it)&&thumbSrc(it));
  const sig=new Map(); await Promise.all(items.map(async it=>{ const s=await dupSig(it); if(s) sig.set(it.id,s); }));
  const out=[];
  for(let i=0;i<items.length;i++) for(let j=i+1;j<items.length;j++){ const a=items[i], b=items[j];
    if(onlyIds&&!onlyIds.has(a.id)&&!onlyIds.has(b.id)) continue; if(ok.has(dupKey(a.id,b.id))) continue;
    const sa=sig.get(a.id), sb2=sig.get(b.id); if(!sa||!sb2) continue; const r=dupScore(sa,sb2);
    const same=r.h<=DUP_SAME.h&&r.c<=DUP_SAME.c, like=a.cat===b.cat&&primary(a)===primary(b)&&r.h<=DUP_LIKE.h&&r.c<=DUP_LIKE.c;
    if(same||like) out.push({a,b,h:r.h,c:Math.round(r.c)}); }
  return out.sort((x,y)=>x.h-y.h);
}
function dupSide(it,other){ const wears=it.worn||0;
  return `<div class="dupside"><i>${it.cut?`<img data-cut="${esc(it.id)}" src="${esc(thumbSrc(it))}" alt="">`:`<img src="${esc(thumbSrc(it))}" alt="">`}</i>
    <b data-notr>${esc(it.name)}</b><span><span>${CAT[it.cat]?.label||''}</span> · <span>Added ${esc(it.created||'')}</span></span><span>${wears===1?'Worn 1 time':`Worn ${wears} times`}</span>
    <button type="button" class="btn sm" data-dup-keep="${esc(it.id)}|${esc(other.id)}">Same piece, keep this one</button></div>`; }
async function openDups(){ const p=S.dups||await dupPairs(); S.dups=p; S.dupAsk=null;
  if(!p.length){ openSheet(sheetHead('Possible duplicates')+'<p class="hint">No possible duplicates right now.</p>'); return; }
  openSheet(sheetHead('Possible duplicates')+`<p class="hint">These pictures look nearly the same. Keep one if they are the same piece; its wear history moves to the one you keep. Different pieces are not shown again.</p>
   <div class="duplist">${p.map(x=>`<div class="duppair" data-pair="${esc(dupKey(x.a.id,x.b.id))}"><div class="dupsides">${dupSide(x.a,x.b)}${dupSide(x.b,x.a)}</div>
     <div class="dupask" hidden></div><button type="button" class="btn ghost" data-dup-ok="${esc(dupKey(x.a.id,x.b.id))}">Different pieces</button></div>`).join('')}</div>`);
  setTimeout(hydrateCuts,0); }
function dupAsk(keepId,dropId){ const keep=byId(keepId), drop=byId(dropId); if(!keep||!drop) return; const pair=document.querySelector(`[data-pair="${dupKey(keepId,dropId)}"]`); if(!pair) return;
  const box=pair.querySelector('.dupask'); box.hidden=false;
  box.innerHTML=`<p data-notr>${esc(I18N.t('Delete {a} and keep {b}?',{a:drop.name,b:keep.name}))}</p><p class="hint">${(drop.worn||0)===1?'Its 1 wear moves to the piece you keep.':`Its ${drop.worn||0} wears move to the piece you keep.`}</p>
   <div class="row"><button type="button" class="btn danger sm" data-dup-merge="${esc(keepId)}|${esc(dropId)}">Delete and keep</button><button type="button" class="btn sm" data-dup-cancel>Cancel</button></div>`;
  box.querySelector('[data-dup-merge]').focus(); }
// Merge: diary entries that name the dropped piece name the kept one instead (all of them, not only the loaded 400),
// its wear count is added, then the dropped piece and its photo files are deleted.
async function dupMerge(keepId,dropId){ const keep=byId(keepId), drop=byId(dropId); if(!keep||!drop) return;
  if(!canWrite()){ toast('You are offline. This needs a connection.'); return; }
  try{
    toast('Saving…',0);
    const {data,error}=await sb.from('wears').select('id,date,occ,items').contains('items',[dropId]); if(error) throw error;
    const rs=await Promise.all((data||[]).map(w=>sb.from('wears').update({items:[...new Set(w.items.map(x=>x===dropId?keepId:x))]}).eq('id',w.id)));
    const bad=rs.find(r=>r.error); if(bad) throw bad.error;
    for(const e of S.log) if((e.items||[]).includes(dropId)) e.items=[...new Set(e.items.map(x=>x===dropId?keepId:x))];
    const lw=[keep.lastWorn,drop.lastWorn].filter(Boolean).sort().pop();
    if(!await patchItem(keepId,Object.assign({worn:(keep.worn||0)+(drop.worn||0)},lw?{lastWorn:lw}:{}))) throw new Error('save');
    S.items.delete(dropId); const del=await sb.from('items').delete().eq('id',dropId); if(del.error){ S.items.set(dropId,drop); throw del.error; }
    removePhotoFiles(drop.photo); if(drop.cut) removePhoto(drop.cut); saveCache();
  }catch(e){ toast('Could not merge: '+(e&&e.message||e),5000); return; }
  S.dups=null; renderAll(); toast(I18N.t('Kept {a}.',{a:keep.name})); openDups(); }
function dupNot(key){ const ok=S.settings.dupOk||(S.settings.dupOk=[]); if(!ok.includes(key)) ok.push(key); saveCache(); queueSettingsSave();
  S.dups=(S.dups||[]).filter(x=>dupKey(x.a.id,x.b.id)!==key); const el=document.querySelector(`[data-pair="${key}"]`); if(el) el.remove();
  if(!S.dups.length) openDups(); else document.querySelector('#sheetRoot .duppair button')?.focus(); refreshDupRow(); }
function refreshDupRow(){ const el=$('#dupRow'); if(!el) return; dupPairs().then(p=>{ S.dups=p; const e=$('#dupRow'); if(!e) return;
  e.innerHTML=p.length?`<button type="button" class="dupline" data-act="dups"><span><b>Possible duplicates</b> <span class="n">${p.length}</span></span><span class="go"><span>Review</span> <span aria-hidden="true">›</span></span></button>`:''; }); }
function renderCloset(){ setTimeout(refreshDupRow,0);
  const items=allItems().filter(isActive);
  const counts={}; for(const it of items) counts[it.cat]=(counts[it.cat]||0)+1;
  const dirtyN=items.filter(i=>i.dirty).length;
  if(S.cat==='laundry'&&!dirtyN) S.cat='all';
  const cats=[{id:'all',label:'All'}].concat(CATS.filter(c=>counts[c.id]));
  if(S.cat!=='laundry'&&!cats.find(c=>c.id===S.cat)) S.cat='all';
  // Categories: chips that wrap on phones, text tabs from 700x600. In the wash is a separate toggle at the end of the row.
  $('#catChips').innerHTML=cats.map(c=>`<button type="button" class="chip" data-cat="${c.id}" aria-pressed="${S.cat===c.id}">${c.label}<span class="n">${c.id==='all'?items.length:counts[c.id]}</span></button>`).join('')
    +(dirtyN?`<button type="button" class="chip washf" data-cat="laundry" aria-pressed="${S.cat==='laundry'}">In the wash<span class="n">${dirtyN}</span></button>`:'');
  $('#catChips').hidden=!items.length;
  const box=$('#closetGrid');
  if(!items.length){ box.innerHTML=S.loaded?emptyCloset():'<p class="hint">Loading…</p>'; return; }
  if(S.cat==='laundry'){ const ds=items.filter(i=>i.dirty);
    box.innerHTML=`<div class="panel"><div class="panel-h"><h3>In the wash</h3><span class="count">${ds.length}</span><span class="spacer"></span><button class="btn sm primary" data-act="allClean">Mark all clean</button></div>
      ${ds.map(it=>`<div class="li">${carePic(it)}<div class="txt"><b>${esc(it.name)}</b><span>Worn ${it.wearsSinceWash||1} time${(it.wearsSinceWash||1)===1?'':'s'} since washing${it.lastWorn?', last on '+esc(it.lastWorn):''}</span></div><div class="acts"><button class="btn sm" data-clean="${esc(it.id)}">Clean</button></div></div>`).join('')}</div>
      <p class="hint" style="margin-top:10px">Pieces in the wash are left out of outfit suggestions. Change how often a piece needs washing in its More details.</p>`;
    lazyPics(box); setTimeout(hydrateCuts,0); return; }
  const list=items.filter(it=>S.cat==='all'||it.cat===S.cat).sort((a,b)=>(b.review?1:0)-(a.review?1:0)||CATS.findIndex(c=>c.id===a.cat)-CATS.findIndex(c=>c.id===b.cat)||String(a.name).localeCompare(b.name));
  const now=Date.now(); const reviews=items.filter(i=>i.review).length;
  box.innerHTML='<div id="dupRow"></div>'+(reviews?`<div class="row" style="margin:0 0 12px"><p class="hint" style="margin:0;flex:1;min-width:200px">${reviews} item${reviews>1?'s':''} marked <span class="ex">Review</span>: check what was filled in automatically. Open any item to correct it, or confirm them all.</p><button class="btn sm primary" data-act="confirmAll" ${S.busy?'disabled':''}>Confirm all ${reviews}</button></div>`:'')+
   (S.examples.length?`<div class="row" style="margin-bottom:12px"><span class="hint">Items marked <span class="ex">Example</span> are not saved.</span><span class="spacer"></span><button class="btn sm ghost" data-act="clearEx">Remove examples</button></div>`:'')+
   '<div class="tiles">'+list.map(it=>tileHtml(it,now)).join('')+'</div>';
  lazyPics(box);
}
// Closet tile (Phase 9): the picture, the name, then the condition word and the wears; flags as short words on the
// picture (the same words at every width, owner 2026-10-25). Occasions moved to the piece's editor.
function tileFlags(it,now){ const fl=careFlags(it,now,S.settings), m=[];
  if(isEx(it)) m.push(['Example','']); if(it.review) m.push(['Review','']);
  if(it.dirty) m.push(['In the wash','warn']); if(it.repair) m.push(['Needs repair','bad']);
  if(fl.length) m.push(['Needs attention',fl.some(f=>f.kind==='retire')?'bad':'warn']);
  return m.length?`<span class="marks">${m.map(([t,c])=>`<span class="mk ${c}">${t}</span>`).join('')}</span>`:''; }
const wearsWord=n=>n?(n===1?'1 wear':n+' wears'):'Never worn';
function tileHtml(it,now){ const src=thumbSrc(it), ready=it.cut&&!CUT.missing.has(it.id)?CUT.urls.get(it.cut):'';
  const pic=ready?`<img data-cut="${esc(it.id)}" src="${esc(ready)}" alt="" class="cut">`:src?`<img data-pick="${esc(it.id)}"${it.box&&!it.cut?' data-boxed="1"':''} src="${esc(src)}" alt="" class="${it.box&&!it.cut?'fitted':'cover'}"${!it.cut&&enhanceOn()&&it.thumb&&!it.adjusted?` data-enh="${esc(it.id)}"`:''}>`:glyph(it);
  return `<button type="button" class="tile" data-edit="${esc(it.id)}"><span class="pic${it.cut||!src?' studio':''}">${pic}${tileFlags(it,now)}</span><span class="tname">${esc(it.name)}</span><span class="tmeta"><span>${COND[it.cond??4]}</span> · <span>${wearsWord(it.worn||0)}</span></span></button>`; }
/* Pictures by drawn size (Phase 9): a piece's cut-out wherever it has one; otherwise the 256px thumbnail while it
   stays sharp (drawn size x pixel density up to 1.1x the file), the 1024px copy of the photo (medUrl, downloaded once
   and kept on the device) up to 4.4x the thumbnail, the full photo beyond that. Closet tiles load when they come near
   the screen, so opening the app no longer downloads every cut-out in the closet. */
const LAZY=typeof IntersectionObserver==='function'?new IntersectionObserver(es=>{ for(const e of es) if(e.isIntersecting){ LAZY.unobserve(e.target); upPic(e.target); } },{rootMargin:'50% 0px'}):null;
function lazyPics(root){ root.querySelectorAll('img[data-pick]').forEach(img=>{ if(LAZY) LAZY.observe(img); else upPic(img); }); }
function upPic(img){ const it=byId(img.dataset.pick); if(!it||!img.isConnected) return;
  if(it.cut&&!CUT.missing.has(it.id)){ img.dataset.cut=it.id; cutUrl(it).then(u=>{ if(!img.isConnected) return;
      if(u){ img.src=u; img.classList.add('cut'); CUT.missing.delete(it.id); img.closest('.pic,.gpic,.cpic')?.classList.add('studio'); }
      else { if(S.online) CUT.missing.add(it.id); img.removeAttribute('data-cut'); sharpen(img,it); } }); return; }
  sharpen(img,it); }
function picScale(img){ const r=img.getBoundingClientRect(); if(!r.width||!img.naturalWidth) return 0;
  const cs=getComputedStyle(img), px=v=>parseFloat(v)||0, w=r.width-px(cs.paddingLeft)-px(cs.paddingRight), h=r.height-px(cs.paddingTop)-px(cs.paddingBottom);
  const sx=w/img.naturalWidth, sy=h/img.naturalHeight; return (cs.objectFit==='cover'?Math.max(sx,sy):Math.min(sx,sy))*(window.devicePixelRatio||1); }
function sharpen(img,it){ if(!it.photo||isEx(it)||!sb) return;
  const go=()=>{ if(!img.isConnected) return; const k=picScale(img); if(k<=1.1) return; img.dataset.sharp='1';
    const set=u=>{ if(u&&img.isConnected&&!img.classList.contains('cut')) img.src=u; };
    // device pixels the square crop needs: contained (fitted) it fills the shorter side of the box, covering the longer
    const r=img.getBoundingClientRect(), fit=getComputedStyle(img).objectFit, need=Math.ceil((fit==='cover'?Math.max(r.width,r.height):Math.min(r.width,r.height))*(window.devicePixelRatio||1));
    if(k<=4.4||img.dataset.boxed) medUrl(it,!!img.dataset.boxed,need).then(set); else fullPhotoUrl(it.photo).then(set); };
  if(img.complete&&img.naturalWidth) go(); else img.addEventListener('load',go,{once:true}); }
// Long Care lists (v1.58.0, owner 2026-10-27): the first 3 pieces, then "Show all N" opens the rest in place;
// the open state lasts for the session, like the Shop folds.
S.careOpen=new Set();
function moreRows(id,rows,k=3){ if(rows.length<=k) return rows.join(''); id=String(id).toLowerCase().replace(/[^a-z0-9]+/g,'-'); const on=S.careOpen.has(id);
  return rows.slice(0,k).join('')+`<div id="more-${id}" ${on?'':'hidden'}>${rows.slice(k).join('')}</div><button type="button" class="morebtn" data-more="${id}" aria-expanded="${on}" aria-controls="more-${id}">${on?'Show fewer':`Show all ${rows.length}`}</button>`; }
// Decide (v1.58.0): the four choices for a piece moved down a level, each explained, in one sheet.
function openDecide(id){ const it=byId(id); if(!it) return; const f=careFlags(it,Date.now(),S.settings).find(x=>x.kind==='downgraded');
  const opt=(attr,label,why,cls)=>`<div class="decopt"><button type="button" class="btn ${cls||''}" ${attr}="${esc(it.id)}">${label}</button><span>${why}</span></div>`;
  openSheet(sheetHead('Decide')+`<div class="crow decide-it">${carePic(it)}<div class="ctxt"><span class="cnl"><b class="cname"${isEx(it)?'':' data-notr'}>${esc(it.name)}</b></span>${f?`<span class="cwhy">${esc(f.text)}</span>`:''}</div></div>
   <div class="decide">${opt('data-repairmark','Repair','Until fixed, it is suggested only for sport, home and chores.')}
   ${opt('data-homechores','Home and chores','Removes work and going out from this piece.')}
   ${opt('data-donate','Mark donated','It leaves your closet and goes to your donation history.')}
   ${opt('data-recycle','Mark recycled','For pieces too worn to donate.')}</div>`); lazyPics($('#sheetRoot')); $('#sheetRoot .decide button')?.focus(); }
// Drop-off finder. Opens a Google Maps search (Maps URLs need no API key and open the Maps app on Android).
// Near the weather place when one is set, otherwise "near me" so Maps uses the phone's own location.
// Google search on the Shopping tab (udm=28), in the app's language; opens only when tapped.
function shopQ(...parts){ const d={men:'men\'s',women:'women\'s'}[S.settings.dept]; return [d].concat(parts).filter(Boolean).map(p=>COLORS[p]?colorName(p):p).map(p=>I18N.lang==='en'?p:I18N.tr(String(p))).join(' '); }
function shopUrl(q){ return 'https://www.google.com/search?udm=28&q='+encodeURIComponent(q).replace(/'/g,'%27'); } // %27: some chat apps end a link at an apostrophe
const SHOP_GO='<span class="go">Shop ›</span>';
// The store-search button and the tab share the English word "Shop"; a language can name the button apart
// (fr: "Magasiner", owner 2026-11-25) under the key "Shop (store search)". Without that key it is translated as "Shop".
const shopBtn=()=>{ const t=I18N.lang!=='en'&&I18N.dict&&I18N.dict['Shop (store search)']; return t?`<span data-notr>${esc(t)}</span>`:'Shop'; };
const DEPTS=[['men',"Men's"],['women',"Women's"],['any','Any']];
function deptChips(){ return `<div class="chips" style="flex-wrap:wrap;margin-top:8px">${DEPTS.map(([k,l])=>`<button type="button" class="chip" data-dept="${k}" aria-pressed="${S.settings.dept===k}">${l}</button>`).join('')}</div>`; }
const DEPT_HINT='Used for what to buy and for shopping searches. Outfits from your own closet are not affected.';
function mapsSearch(what){ const w=wxSet(); const where=(w.on&&w.mode==='place'&&w.label)?' near '+w.label:' near me';
  return 'https://www.google.com/maps/search/?api=1&query='+encodeURIComponent(what+where); }
function dropOffRow(worn){
  return `<div class="li dropoff"><div class="txt"><b>Donate or recycle?</b><span>Clean and wearable as it is (no holes, lasting stains or broken zippers): donate. Torn, stained, stretched out or missing its pair: recycle, in a separate bag marked for recycling.</span>
   <b style="margin-top:8px">Where to take them</b><span>${worn?'Many charities also take worn-out textiles and sell them for recycling. Ask first, bag them apart and label the bag.':'Check each place\u2019s hours and what it accepts. Never leave bags beside a full bin.'}</span>
   <div class="row" style="margin-top:8px;gap:8px"><a class="btn sm primary" target="_blank" rel="noopener" href="${esc(mapsSearch('clothing donation'))}">Donation drop-offs</a>${worn?`<a class="btn sm" target="_blank" rel="noopener" href="${esc(mapsSearch('textile recycling'))}">Textile recycling</a>`:''}</div></div></div>`;
}
// Repair finder: same Maps search as donations, with the kind of shop that fixes this category.
function repairShop(it){ return ['shoes','belt','bag'].includes(it.cat)?{q:'shoe repair',l:'Find a cobbler'}:it.cat==='watch'?{q:'watch repair',l:'Find watch repair'}:{q:'tailor alterations',l:'Find a tailor'}; }
/* ===== Care (LIFECYCLE, Phase 10). Four sections in the order of what to do first: Repair, Let go, Check, Rotate,
   each shown only when it has pieces, and one calm line when nothing needs attention. The groups inside keep their
   titles and explanations (v1.58.0: the first 3 pieces, then Show all) and every action. The garment leads each row:
   its cut-out on the cream canvas wherever it has one. A (phones): compact rows with a 56px picture. B (700x600):
   sections side by side, a 160px picture and an 18px name; section titles in the display face. ===== */
function carePic(it){ const src=thumbSrc(it), ready=it.cut&&!CUT.missing.has(it.id)?CUT.urls.get(it.cut):'', zoom=!!(src||it.photo||it.cut);
  const img=ready?`<img data-cut="${esc(it.id)}" src="${esc(ready)}" alt="" class="cut">`:src?`<img data-pick="${esc(it.id)}"${it.box&&!it.cut?' data-boxed="1"':''} src="${esc(src)}" alt="" class="${it.box&&!it.cut?'fitted':'cover'}"${!it.cut&&enhanceOn()&&it.thumb&&!it.adjusted?` data-enh="${esc(it.id)}"`:''}>`:glyph(it);
  return `<span class="cpic${it.cut||!src?' studio':''}${zoom?' zoomable':''}"${zoom?` data-view="${esc(it.id)}" role="button" tabindex="0" aria-label="See full size"`:''}>${img}${zoom?`<span class="zoomhint sm" aria-hidden="true">${ZOOM_ICON}</span>`:''}</span>`; }
function cRow(it,why,acts){ const one=(acts.match(/<(button|a) /g)||[]).length===1; return `<div class="crow${one?' one':''}">${carePic(it)}<div class="ctxt"><span class="cnl"><b class="cname"${isEx(it)?'':' data-notr'}>${esc(it.name)}</b>${isEx(it)?'<span class="ex">Example</span>':''}</span>${why===null?'<span class="cwhy" data-wait>Checking…</span>':`<span class="cwhy">${esc(why)}</span>`}<div class="cacts">${acts}</div></div></div>`; }
// A group inside a section: its title and count (left out when the section has only this group and says the same),
// one line of explanation, the first 3 rows then Show all, and anything that follows the list (the drop-off guide).
function cGroup(id,title,desc,rows,n,tail){ return `<div class="cgrp">${title?`<h4 class="cgh">${title} <span class="n">${n??rows.length}</span></h4>`:''}${desc?`<p class="cgd">${desc}</p>`:''}<div class="crows">${moreRows(id,rows)}</div>${tail||''}</div>`; }
function cSec(id,title,n,groups){ return groups.length?`<section class="csec csec-${id}" aria-labelledby="cs-${id}"><h3 class="csh" id="cs-${id}">${title}${n!=null?` <span class="n">${n}</span>`:''}</h3>${groups.join('')}</section>`:''; }
function notPickedList(items){ const key=npKeyNow(); if(NP.key!==key){ NP={key,list:notPicked(allItems(),ctxFor,{n:8})}; } return npRows(items); }
function npRows(items){ // from NP.list, worked out for this closet
  const act=items.filter(isActive);
  const extra=act.filter(i=>(i.cond??4)>1&&!i.dirty&&!effectiveOccasions(i).length&&['top','bottom','onepiece','outerwear','shoes'].includes(i.cat)&&!NP.list.some(x=>x.item.id===i.id)).map(i=>({item:i,occs:effectiveOccasions(i)}));
  // in the wash: back on its own once clean (v1.58.0); under repair: it is in Repair already (Phase 10)
  // worn in the last 30 days: in use, whatever its rank today (v1.81.0, owner 2026-12-29; wearing a piece lowers its score)
  // and pieces added in the last 30 days get the same time (v1.81.1, owner 2026-12-29)
  const now=Date.now(), rested=x=>daysSince(x.item.lastWorn,now)>=30&&daysSince(x.item.created,now)>=30;
  return NP.list.filter(x=>(x.item.cond??4)>1&&!x.item.dirty&&!x.item.repair).concat(extra.filter(x=>!x.item.repair)).filter(rested).slice(0,12); }
function renderCare(){
  const now=Date.now(), items=allItems(); const box=$('#careBody');
  if(!items.length){ box.innerHTML=S.loaded?emptyCloset():''; return; }
  const groups={retire:[],unused:[],downgraded:[],check:[]};
  for(const it of items) for(const f of careFlags(it,now,S.settings)) groups[f.kind].push([it,f]);
  const b=(attr,id,label,cls)=>`<button type="button" class="btn sm${cls?' '+cls:''}" ${attr}="${esc(id)}">${label}</button>`;
  const open=it=>b('data-edit',it.id,'Open','ghost');
  // Repair
  const rs=items.filter(i=>isActive(i)&&i.repair);
  const repair=cSec('repair','Repair',rs.length,rs.length?[cGroup('repair','','Until fixed, these are suggested only for sport, home and chores, unless you said they are fine anywhere.',rs.map(it=>{ const sh=repairShop(it);
    return cRow(it,(it.repairNote||'Needs repair')+(it.repairOn?' · since '+it.repairOn:''),b('data-fixed',it.id,'Fixed')+`<a class="btn sm ghost" target="_blank" rel="noopener" href="${esc(mapsSearch(sh.q))}">${sh.l}</a>`); }),rs.length)]:[]);
  // Let go: to donate or recycle (with the drop-off guide), then the history
  const donate=groups.retire.concat(groups.unused.filter(([it])=>!groups.retire.some(([r])=>r.id===it.id)));
  const donated=items.filter(it=>it.status==='donated'||it.status==='recycled').sort((a,b)=>String(b.donatedOn||b.recycledOn||'').localeCompare(String(a.donatedOn||a.recycledOn||'')));
  const letgo=cSec('letgo','Let go',null,[
    donate.length?cGroup('donate','Donate or recycle','Retired items and anything not worn for '+Math.round(S.settings.unusedDays/MONTH)+'+ months.',donate.map(([it,f])=>cRow(it,f.text,(it.cond??4)<=1
      ?b('data-recycle',it.id,'Mark recycled')+b('data-donate',it.id,'Mark donated','ghost')+open(it)
      :b('data-donate',it.id,'Mark donated')+b('data-recycle',it.id,'Mark recycled','ghost')+open(it))),donate.length,dropOffRow(groups.retire.length>0)):'',
    donated.length?cGroup('history','Donated or recycled','',donated.slice(0,20).map(it=>cRow(it,it.status==='recycled'?'Recycled '+(it.recycledOn||''):'Donated '+(it.donatedOn||''),b('data-restore',it.id,'Restore','ghost'))),donated.length):''].filter(Boolean));
  // Check: condition check due; moved down a level (Recheck, Decide)
  const down=groups.downgraded.filter(([it])=>!it.repair);
  const check=cSec('check','Check',null,[
    groups.check.length?cGroup('check','Condition check due','Take a fresh photo, or rate it yourself.',groups.check.map(([it,f])=>cRow(it,f.text,b('data-check',it.id,'Check','primary')))):'',
    down.length?cGroup('moved-down-a-level','Moved down a level','Still useful, but no longer counted for work or going out.',down.map(([it,f])=>cRow(it,f.text,b('data-check',it.id,'Recheck')+(isEx(it)?'':b('data-decide',it.id,'Decide','ghost'))))):''].filter(Boolean));
  // Rotate: shoes that need a rest; pieces not getting picked
  // "Not getting picked" ranks outfits for every occasion (seconds on a slow phone): when it has to be worked out
  // again, Care is drawn first with a "Checking" line, then that group is filled in (v1.66.1), by the worker (Phase 15).
  const npKey=npKeyNow(), npWait=NP.key!==npKey;
  if(npWait&&!NPW.off) npStart(npKey);
  else if(npWait) requestAnimationFrame(()=>setTimeout(()=>{ if(S.tab!=='care'){ STALE.add('care'); return; } notPickedList(allItems()); renderCare(); },0)); // after Care is on screen
  const tired=WardrobeLogic.shoeLoad(items,allLog(),now), np=npWait?[]:npRows(items);
  const rotate=cSec('rotate','Rotate',null,[
    npWait?`<div class="cgrp"><h4 class="cgh">Rediscover</h4><p class="cgd" role="status">Checking…</p></div>`:'',
    tired.length?cGroup('give-them-a-rest','Give them a rest','Shoes need a day to air out between wears.',tired.map(x=>cRow(x.item,'Worn on '+x.days+' of the last 30 days.',open(x.item)))):'',
    np.length?cGroup('notpicked','Rediscover','Not worn or added in the last 30 days and in none of the top suggestions right now, and why.',np.map(({item:it,occs},k)=>cRow(it,k<3||S.careOpen.has('notpicked')?npReason(it,occs):'',(occs.length&&!it.dirty?b('data-pinsee',it.id,'See outfits'):'')+open(it))+(k===3&&!S.careOpen.has('notpicked')?'<span data-lazy hidden></span>':''))):''].filter(Boolean));
  const calm=rs.length||donate.length||groups.check.length||down.length||tired.length||np.length||npWait?'':'<p class="ccalm">Nothing needs attention right now.</p>';
  box.innerHTML=calm+'<div class="carev">'+repair+letgo+check+rotate+'</div>';
  lazyPics(box);
}
let ideasState={busy:false,list:null,err:''};
// Ideas from Claude are kept (v1.57.3, owner 2026-10-27): the last answer in settings.ideas {at, dept, list}, and the
// ideas the person saves in settings.savedIdeas [{id, item, color, occasion, pairsWith, why, at}], so they come back
// on every device without asking Claude again.
const ideaKey=x=>(String(x.item||'')+'|'+String(x.color||'')).toLowerCase();
const ideaQ=x=>[x.color&&!String(x.item).toLowerCase().includes(String(x.color).toLowerCase())?(COLORS[x.color]?shopQ(x.color):x.color):'',x.item].filter(Boolean).join(' ');
const ideaText=x=>String(x.item||'')+(x.color&&!String(x.item).toLowerCase().includes(String(x.color).toLowerCase())&&!String(x.item).toLowerCase().includes(colorName(x.color))?' ('+colorName(x.color)+')':'');
function ideaLink(x){ return `<a class="idea shop" href="${shopUrl(ideaQ(x))}" target="_blank" rel="noopener"><b data-notr>${esc(x.item)}${x.color?' · '+esc(colorName(x.color)):''}</b><span>${OCC[x.occasion]?`<span>${OCC[x.occasion].label}</span>`:`<span data-notr>${esc(x.occasion||'')}</span>`}${x.pairsWith&&x.pairsWith.length?` · <span>pairs with</span> <span data-notr>${esc(x.pairsWith.join(', '))}</span>`:''}</span><span data-notr>${esc(x.why||'')}</span>${SHOP_GO}</a>`; }
// Saved ideas against the closet (v1.61.0, owner 2026-10-31): a piece added on or after the day an idea was saved
// and matching it (same rule as style essentials: exact first, then another material in the named color) marks it
// bought. "I have one" picks the piece; "Not bought yet" stops the automatic match. settings.haveFor.ideas[id] = item id or ''.
function ideasOwned(saved,items){ const ch=(S.settings.haveFor||{}).ideas||{}, used=new Set(), out=new Map(), act=items.filter(isActive);
  for(const x of saved){ const c=ch[x.id]; if(c==null||c==='') continue; const it=act.find(i=>String(i.id)===String(c)); if(it){ used.add(it); out.set(x.id,{it,manual:true}); } }
  for(const loose of [false,true]) for(const x of saved){ if(out.has(x.id)||ch[x.id]==='') continue; const day=String(x.at||'').slice(0,10);
    const descs=String(x.item||'').split(/\s+or\s+|\s*·\s*/i).filter(Boolean).map(d=>(x.color&&COLORS[x.color]&&!d.toLowerCase().includes(x.color)&&!d.toLowerCase().includes(colorName(x.color))?colorName(x.color)+' ':'')+d);
    const it=act.find(i=>!used.has(i)&&String(i.created||'').slice(0,10)>=day&&descs.some(d=>WardrobeLogic.pieceMatch(i,d,loose)));
    if(it){ used.add(it); out.set(x.id,{it}); } }
  return out; }
function ideaRow(x,own){ const head=`<b data-notr>${esc(x.item)}${x.color?' · '+esc(colorName(x.color)):''}</b>`;
  const sub=own?`<span><span>✓ Bought:</span> <span data-notr>${esc(own.it.name||'')}</span>${own.manual?` · <span>Chosen by you</span>`:''}</span>`
    :`<span>${OCC[x.occasion]?`<span>${OCC[x.occasion].label}</span>`:`<span data-notr>${esc(x.occasion||'')}</span>`}${x.pairsWith&&x.pairsWith.length?` · <span>pairs with</span> <span data-notr>${esc(x.pairsWith.join(', '))}</span>`:''}</span><span data-notr>${esc(x.why||'')}</span>`;
  return `<div class="idearow${own?' own':''}"><button type="button" class="idea shop" data-idea-open="${esc(x.id)}" aria-haspopup="dialog">${head}${sub}${own?'':'<span class="go">Shop ›</span>'}</button><button type="button" class="iconbtn ideadel" data-idea-del="${esc(x.id)}" aria-label="Remove from saved ideas">✕</button></div>`; }
function openIdea(id,all){ const x=(S.settings.savedIdeas||[]).find(y=>y.id===id); if(!x) return; const items=allItems().filter(isActive);
  const own=ideasOwned(S.settings.savedIdeas||[],allItems()).get(id); const head=String(x.item).split(/\s+or\s+/i)[0].trim().split(/\s+/).pop();
  const fits=it=>WardrobeLogic.pieceMatch(it,head);
  const list=(all?items:items.filter(fits)).slice().sort((a,b)=>(fits(b)-fits(a))||String(b.created||'').localeCompare(String(a.created||'')));
  openSheet(sheetHead(`<span data-notr>${esc(x.item)}</span>`)+`<div class="row essshop"><a class="btn primary" href="${shopUrl(ideaQ(x))}" target="_blank" rel="noopener">Shop online</a>${own?`<button type="button" class="btn" data-idea-have="" data-idea="${esc(id)}">Not bought yet</button>`:''}</div>
    ${own?`<p class="hint"><span>✓ Bought:</span> <span data-notr>${esc(own.it.name||'')}</span></p>`:''}
    <h4 class="sh4">I have one</h4><p class="hint">Pick the piece from your closet that fills this spot.</p>
    <div class="esspick" role="group">${list.map(it=>`<button type="button" class="lrow" data-own="${esc(it.id)}" aria-pressed="${!!own&&own.it===it}"><span class="bsw sm own" aria-hidden="true">${smallPic(it)}</span><span class="t"><b data-notr>${esc(it.name||'')}</b><span>${CAT[it.cat]?CAT[it.cat].label:''}</span></span>${own&&own.it===it?'<span class="mark">✓</span>':''}</button>`).join('')||'<p class="hint">No matching pieces.</p>'}</div>
    ${all?'':`<button type="button" class="btn sm" data-idea-open="${esc(id)}" data-ess-all="1">Show all pieces</button>`}${pickBar()}`);
  PICK={kind:'idea',id,label:x.item,one:true,start:new Set(own&&own.manual?[own.it.id]:[])}; PICK.sel=new Set(PICK.start); setTimeout(hydrateCuts,0); }
function ideaHave(id,itemId){ const h=S.settings.haveFor||(S.settings.haveFor={}); const m=h.ideas||(h.ideas={}); if(itemId===null) delete m[id]; else m[id]=itemId; saveCache(); queueSettingsSave(); closeSheet(); renderShop(); }
// Shop (v1.55.0, owner 2026-10-27): one answer first (Buy next, at most three), everything else folded into rows
// that open in place. Two columns from 700x600. Numbers come from gaps(), versatility(), the Replace rule and the
// season and style lists; nothing here invents a need.
S.shopOpen=new Set(); S.shopSec=null;
function fold(id,label,status,pill,body,open){ const on=open??S.shopOpen.has(id);
  return `<button type="button" class="srow" data-fold="${id}" aria-expanded="${on}"><b>${label}</b><span class="st">${status}</span>${pill||''}<span class="chev" aria-hidden="true">›</span></button><div class="sdet" id="fold-${id}" ${on?'':'hidden'}>${body}</div>`; }
function pillHtml(t,good){ return `<span class="spill${good?' good':''}">${t}</span>`; }
// A card that replaces one of the person's pieces shows that piece (cut-out, else its photo); new pieces keep the glyph (v1.57.1).
function buyPic(x){ const it=x.piece&&byId(x.piece); return it?smallPic(it):glyph({cat:x.cat,colors:[x.color]}); }
function buyCard(c){ return `<div class="buy"><span class="bsw${c.piece?' own':''}" aria-hidden="true">${buyPic(c)}</span><div class="bt"><span class="bwhy${c.bad?' bad':''}">${c.why}</span><b>${c.title}</b>${c.big?`<span class="big">${c.big}</span>`:''}${c.sub||''}${c.pairs&&c.pairs.length?`<span class="pairs"><span>Pairs with</span>${c.pairs.slice(0,3).map(it=>`<i title="${esc(it.name)}">${smallPic(it)}</i>`).join('')}</span>`:''}</div><a class="btn sm bgo" href="${shopUrl(c.q)}" target="_blank" rel="noopener">${shopBtn()}</a></div>`; }
// Share my list (v1.56.0, owner 2026-10-27): the person picks pieces, sizes (saved per kind in settings.sizes)
// and a note, then shares plain text through the phone's share menu or copies it. Nothing is published or stored
// outside the person's own settings.
const SIZE_CATS={top:'Tops',bottom:'Bottoms',shoes:'Shoes',onepiece:'One-piece',outerwear:'Outerwear'};
// Body measurements per kind (v1.57.2, owner 2026-10-27: sizes vary by brand). Optional, saved once per kind in
// settings.measures {unit:'cm'|'in', top:{chest,sleeve}, ...}. Fields follow common size charts (chest, hip and
// arm length for tops; waist, hip and inseam for trousers; foot length for shoes).
const MEAS={top:['chest','sleeve'],outerwear:['chest','sleeve'],bottom:['waist','hip','inseam'],onepiece:['chest','waist','hip'],shoes:['foot']};
const MEAS_L={chest:'Chest',sleeve:'Sleeve length',waist:'Waist',hip:'Hip',inseam:'Inseam',foot:'Foot length'};
const WL={unit:'cm'};
function measNum(v){ const t=String(v||'').trim().replace(',','.'); if(!t) return ''; const n=Number(t); return isFinite(n)&&n>0&&n<400?n:NaN; }
function measHtml(cats){ const m=S.settings.measures||{};
  return `<details class="wlmeas"><summary><b>Measurements (optional)</b>${CHEV_D}</summary>
   <p class="hint">Measured on the body, not on a piece of clothing.</p>
   <div class="wlunit" role="group" aria-label="Units"><span>Units</span><button type="button" class="chip" data-wlunit="cm" aria-pressed="${WL.unit==='cm'}" data-notr>cm</button><button type="button" class="chip" data-wlunit="in" aria-pressed="${WL.unit==='in'}" data-notr>in</button></div>
   ${cats.map(cat=>`<fieldset class="wlmgrp" data-mcat="${cat}"><legend>${SIZE_CATS[cat]}</legend><div class="wlmf">${MEAS[cat].map(f=>`<label class="field"><span>${MEAS_L[f]}</span><span class="wlmin"><input type="text" inputmode="decimal" id="wl-m-${cat}-${f}" data-mcat="${cat}" data-mf="${f}" value="${esc(String(m[cat]?.[f]??''))}" maxlength="6" autocomplete="off"><span class="u" data-notr>${WL.unit}</span></span></label>`).join('')}</div></fieldset>`).join('')}
  </details>`; }
function wlMeasVisible(){ const on=new Set(); (S.shopList||[]).forEach((x,k)=>{ if($('#wl-on-'+k)?.checked) on.add(x.cat); });
  document.querySelectorAll('#sheetRoot .wlmgrp').forEach(g=>{ g.hidden=!on.has(g.dataset.mcat); });
  const d=$('#sheetRoot .wlmeas'); if(d) d.hidden=![...document.querySelectorAll('#sheetRoot .wlmgrp')].some(g=>!g.hidden); }
function openWishlist(){
  const L=S.shopList||[]; if(!L.length) return; const sz=S.settings.sizes||{}; WL.unit=(S.settings.measures||{}).unit==='in'?'in':'cm';
  const cats=Object.keys(MEAS).filter(c=>L.some(x=>x.cat===c));
  openSheet(sheetHead('Share my list')+`<p class="hint">Pick what to include. Sizes are saved for next time.</p>
   <label class="wlall"><input type="checkbox" id="wl-all"><span>Select all</span></label>
   <div class="wl">${L.map((x,k)=>`<div class="wlrow"><label class="wlpick"><input type="checkbox" id="wl-on-${k}" ${x.on?'checked':''}><span class="bsw sm${x.piece?' own':''}" aria-hidden="true">${buyPic(x)}</span>${x.idea?`<span><span data-notr>${esc(ideaText(x.idea&&(S.settings.savedIdeas||[]).find(i=>i.id===x.idea)||{item:x.label}))}</span></span>`:x.piece&&byId(x.piece)?.name?`<span><span data-notr>${esc(byId(x.piece).name)}</span></span>`:`<span><span class="cw">${esc(colorName(x.color))}</span> · <span>${esc(x.label)}</span></span>`}</label>
     ${SIZE_CATS[x.cat]?`<label class="wlsize"><span>Size</span><input type="text" id="wl-size-${k}" data-cat="${x.cat}" value="${esc(sz[x.cat]||'')}" maxlength="20" autocomplete="off" aria-required="true" aria-describedby="wl-err"></label>`:''}</div>`).join('')}</div>
   ${cats.length?measHtml(cats):''}
   <label class="wllinks"><input type="checkbox" id="wl-links" ${LS.get('wearcycle.wlLinks')===false?'':'checked'}><span>Include shop links</span></label>
   <label class="wllinks"><input type="checkbox" id="wl-pic" ${LS.get('wearcycle.wlPic')===false?'':'checked'}><span>Include a picture of the list</span></label>
   <div class="field"><label for="wl-note">Note</label><input type="text" id="wl-note" maxlength="160" autocomplete="off"></div>
   <p class="err" id="wl-err" role="alert"></p>
   <div class="row sheet-actions"><button type="button" class="btn primary" data-act="wlshare">Share</button><button type="button" class="btn" data-act="wlcopy">Copy</button><button type="button" class="btn ghost" data-act="wlsave">Save picture</button></div>`);
  wlMeasVisible(); wlAllSync(); setTimeout(hydrateCuts,0);
}
function wishlistText(){
  const L=S.shopList||[]; const sizes=Object.assign({},S.settings.sizes||{}); const lines=[];
  // One size per kind: the first filled field of that kind wins; all empty clears it.
  for(const cat of Object.keys(SIZE_CATS)){ const f=[...document.querySelectorAll('#sheetRoot .wlsize input')].filter(i=>i.dataset.cat===cat); if(!f.length) continue;
    const v=(f.find(i=>i.value.trim())||{value:''}).value.trim(); if(v) sizes[cat]=v; else delete sizes[cat]; }
  // Size is required for every ticked piece that has a size field.
  document.querySelectorAll('#sheetRoot .wlsize input').forEach(i=>i.removeAttribute('aria-invalid'));
  const noSize=L.map((x,k)=>k).filter(k=>$('#wl-on-'+k)?.checked&&$('#wl-size-'+k)&&!$('#wl-size-'+k).value.trim());
  // Measurements: kept per kind; only ticked kinds go into the text. Bad numbers stop the share.
  const meas={unit:WL.unit}; let bad=null;
  document.querySelectorAll('#sheetRoot .wlmgrp input').forEach(i=>{ i.removeAttribute('aria-invalid'); const n=measNum(i.value);
    if(Number.isNaN(n)){ i.setAttribute('aria-invalid','true'); bad=bad||i; return; } if(n!=='') (meas[i.dataset.mcat]=meas[i.dataset.mcat]||{})[i.dataset.mf]=n; });
  const oldM=S.settings.measures||{}; for(const c of Object.keys(MEAS)) if(!document.querySelector(`#sheetRoot .wlmgrp[data-mcat="${c}"]`)&&oldM[c]) meas[c]=oldM[c];
  if(JSON.stringify(meas)!==JSON.stringify(oldM)&&!(Object.keys(meas).length===1&&!S.settings.measures)){ S.settings.measures=meas; saveCache(); queueSettingsSave(); }
  if(JSON.stringify(sizes)!==JSON.stringify(S.settings.sizes||{})){ S.settings.sizes=sizes; saveCache(); queueSettingsSave(); }
  if(noSize.length){ noSize.forEach(k=>$('#wl-size-'+k).setAttribute('aria-invalid','true')); $('#wl-err').textContent=I18N.tr('Add a size for each ticked piece.'); $('#wl-size-'+noSize[0]).focus(); return ''; }
  if(bad){ const d=$('#sheetRoot .wlmeas'); if(d) d.open=true; $('#wl-err').textContent=I18N.tr('Measurements must be numbers.'); bad.focus(); return ''; }
  const low=t=>t.charAt(0).toLocaleLowerCase(I18N.locale)+t.slice(1), cap=t=>t.charAt(0).toLocaleUpperCase(I18N.locale)+t.slice(1);
  const links=!!$('#wl-links')?.checked; LS.set('wearcycle.wlLinks',links); LS.set('wearcycle.wlPic',!!$('#wl-pic')?.checked);
  const num=n=>n.toLocaleString(I18N.locale,{maximumFractionDigits:1}), ja=I18N.lang==='ja', sep=ja?'：':I18N.lang==='fr'?'\u202f: ':': ';
  // v1.58.8 format (owner 2026-10-29): sizes and measurements once at the top, numbered items, readable links.
  // Gift-givers get one option: "brown leather shoes or clean minimal sneakers" keeps the first.
  const OR={en:/\s+or\s.*$/i,fr:/\s+ou\s.*$/i,es:/\s+[ou]\s.*$/i,tl:/\s+o\s.*$/i,hi:/\s+या\s.*$/,ja:/または.*$/,ko:/\s*또는.*$/}[I18N.lang]||/\s+or\s.*$/i;
  const one=t=>String(t||'').replace(OR,'').trim();
  const items=[]; L.forEach((x,k)=>{ if(!$('#wl-on-'+k)?.checked) return;
    let name, color='';
    if(x.idea){ const it=(S.settings.savedIdeas||[]).find(i=>i.id===x.idea)||{item:x.label}; name=one(it.item); color=COLORS[it.color]?it.color:''; }
    else { color=COLORS[x.color]?x.color:''; const l=one(I18N.tr(x.label)), c=I18N.tr(colorName(x.color||''));
      name=I18N.lang==='en'?(String(l).toLowerCase().includes(String(x.color||'').toLowerCase())||String(l).toLowerCase().includes(c)?l:c+' '+l):l+(c?' · '+low(c):''); }
    items.push({name:cap(name.trim()),cat:x.cat,color,q:x.q?one(x.q):''}); });
  if(!items.length){ $('#wl-err').textContent=I18N.tr('Pick at least one piece.'); return ''; }
  const kinds=Object.keys(SIZE_CATS).filter(c=>items.some(x=>x.cat===c));
  const sizeLine=kinds.filter(c=>sizes[c]).map(c=>low(I18N.tr(SIZE_CATS[c]))+' '+sizes[c]).join(' · ');
  const seen=new Map(); kinds.forEach(c=>(MEAS[c]||[]).forEach(f=>{ const v=meas[c]?.[f]; if(v==null) return; const k=f; if(!seen.has(k)) seen.set(k,[]); if(!seen.get(k).some(e=>e.v===v)) seen.get(k).push({v,c}); }));
  const measLine=[...seen.entries()].flatMap(([f,vs])=>vs.map(e=>low(I18N.tr(MEAS_L[f]))+(vs.length>1?' ('+low(I18N.tr(SIZE_CATS[e.c]))+')':'')+' '+num(e.v)+' '+WL.unit)).join(' · ');
  const note=($('#wl-note')?.value||'').trim();
  const link=q=>'google.com/search?udm=28&q='+encodeURIComponent(q).replace(/%20/g,'+').replace(/'/g,'%27');
  WL.data={title:I18N.tr('My wish list'),sizeLine,measLine,items,note,sizesLabel:I18N.tr('Sizes'),measLabel:I18N.tr('Measurements')};
  const out=['🎁 '+WL.data.title,''];
  if(sizeLine) out.push(WL.data.sizesLabel+sep+sizeLine); if(measLine) out.push(WL.data.measLabel+sep+measLine); if(sizeLine||measLine) out.push('');
  items.forEach((x,n)=>{ out.push((n+1)+'. '+x.name); if(links&&x.q) out.push('   '+link(x.q)); });
  out.push(''); if(note) out.push(I18N.t('Note: {a}',{a:note})); out.push(I18N.tr('Made with Wearcycle'));
  return out.join('\n');
}
// Select all (v1.58.9): checked when every piece is ticked, mixed when some are; a click ticks or clears them all.
function wlAllSync(){ const a=$('#wl-all'); if(!a) return; const b=[...document.querySelectorAll('#sheetRoot .wlpick input')], n=b.filter(x=>x.checked).length;
  a.checked=n===b.length&&n>0; a.indeterminate=n>0&&n<b.length; }
document.addEventListener('change',e=>{ const t=e.target; if(!t.matches) return;
  if(t.matches('#wl-all')){ document.querySelectorAll('#sheetRoot .wlpick input').forEach(x=>{ x.checked=t.checked; }); t.indeterminate=false; wlMeasVisible(); const er=$('#wl-err'); if(er&&t.checked) er.textContent=''; return; }
  if(t.matches('#sheetRoot .wlpick input')){ wlMeasVisible(); wlAllSync(); } });
document.addEventListener('click',e=>{ if(e.target.closest&&e.target.closest('a[data-wn]')){ try{ localStorage.setItem('wearcycle.seenVersion',APP_VERSION); }catch(err){} setTimeout(renderStatus,0); } });
document.addEventListener('input',e=>{ const t=e.target; if(t.matches&&t.matches('#sheetRoot .wlmgrp input')){ delete t.dataset.cm; t.removeAttribute('aria-invalid'); }
  if(t.matches&&t.matches('#sheetRoot .wl input, #sheetRoot .wlmgrp input')&&$('#wl-err')&&!document.querySelector('#sheetRoot [aria-invalid="true"]:not(#'+CSS.escape(t.id)+')')) $('#wl-err').textContent=''; });
document.addEventListener('input',e=>{ const i=e.target; if(!i.matches||!i.matches('#sheetRoot .wlsize input')) return; i.removeAttribute('aria-invalid');
  document.querySelectorAll('#sheetRoot .wlsize input').forEach(o=>{ if(o!==i&&o.dataset.cat===i.dataset.cat){ o.value=i.value; o.removeAttribute('aria-invalid'); } }); });
async function copyText(t){ try{ await navigator.clipboard.writeText(t); toast('Copied.'); return true; }catch(e){}
  try{ const ta=document.createElement('textarea'); ta.value=t; ta.setAttribute('readonly',''); ta.style.position='fixed'; ta.style.opacity='0'; document.body.appendChild(ta); ta.select(); const ok=document.execCommand('copy'); ta.remove(); if(ok){ toast('Copied.'); return true; } }catch(e){}
  toast('Could not copy. Select the text and copy it yourself.'); return false; }
// Style essentials with the pieces the person chose ("I have one", settings.haveFor[style][label] = item id, v1.60.0).
function styleEss(k,items){ const ch=(S.settings.haveFor||{})[k]; return STYLES[k]?essentials(k,items,ch):essentials(looks().find(l=>l.id===k)||{},items,ch); }
// A "to add" row opens a choice: shop for it, or pick the closet piece that already fills it.
function openEss(k,label,all){ const items=allItems().filter(isActive), e=styleEss(k,items).find(x=>x.label===label); if(!e) return;
  const head=String(label).trim().split(/\s+/).pop();
  const fits=it=>e.cat?it.cat===e.cat:WardrobeLogic.pieceMatch(it,head);
  const list=(all?items:items.filter(fits)).slice().sort((a,b)=>(fits(b)-fits(a))||String(a.name||'').localeCompare(String(b.name||'')));
  const notr=STYLES[k]?'':' data-notr';
  openSheet(sheetHead(`<span${notr}>${esc(label)}</span>`)+`<div class="row essshop"><a class="btn primary" href="${shopUrl(shopQ(label))}" target="_blank" rel="noopener">Shop online</a></div>
    <h4 class="sh4">I have one</h4><p class="hint">Pick the piece from your closet that fills this spot.</p>
    <div class="esspick" role="group">${list.map(it=>`<button type="button" class="lrow" data-own="${esc(it.id)}" aria-pressed="${((S.settings.haveFor||{})[k]||{})[label]===it.id}"><span class="bsw sm own" aria-hidden="true">${smallPic(it)}</span><span class="t"><b data-notr>${esc(it.name||'')}</b><span>${CAT[it.cat]?CAT[it.cat].label:''}</span></span></button>`).join('')||'<p class="hint">No matching pieces.</p>'}</div>
    ${all?'':`<button type="button" class="btn sm" data-ess="${esc(k)}" data-ess-l="${esc(label)}" data-ess-all="1">Show all pieces</button>`}${pickBar()}`);
  PICK={kind:'ess',k,label,one:true,start:new Set([((S.settings.haveFor||{})[k]||{})[label]].filter(Boolean))}; PICK.sel=new Set(PICK.start); setTimeout(hydrateCuts,0); }
/* "I have one" pickers (v1.78.0, owner 2026-12-05: "a confirmation button when adding what I have in my wardrobe to the
   item that is recommended to buy"). A tap only selects (aria-pressed, check mark); Confirm saves and says what was
   counted; Cancel or closing changes nothing. Style essentials and saved ideas take one piece, a season need several. */
let PICK=null;
function pickBar(){ return `<div class="row sheet-actions pickbar"><button type="button" class="btn primary" data-pickok="1" disabled>Confirm</button><button type="button" class="btn ghost" data-close>Cancel</button></div>`; }
function pickTap(id){ if(!PICK) return; if(PICK.one){ const on=PICK.sel.has(id); PICK.sel.clear(); if(!on) PICK.sel.add(id); } else if(PICK.sel.has(id)) PICK.sel.delete(id); else PICK.sel.add(id);
  document.querySelectorAll('#sheetRoot [data-own]').forEach(b=>{ const on=PICK.sel.has(b.dataset.own); b.setAttribute('aria-pressed',String(on)); const m=b.querySelector('.mark'); if(m) m.textContent=on?'✓':''; });
  const same=PICK.sel.size===PICK.start.size&&[...PICK.sel].every(x=>PICK.start.has(x)); const ok=document.querySelector('#sheetRoot [data-pickok]'); if(ok) ok.disabled=same; }
function pickConfirm(){ const P=PICK; if(!P) return; const ids=[...P.sel], names=ids.map(id=>(byId(id)||{}).name).filter(Boolean); const lab=I18N.tr(P.label);
  if(P.kind==='ess') essChoose(P.k,P.label,ids[0]==null?null:ids[0]);
  else if(P.kind==='idea') ideaHave(P.id,ids[0]||null);
  else { needSetLinks(P.label,ids); closeSheet(); renderShop(); }
  PICK=null; toast(names.length?I18N.tr(names.join(', ')+' counted for '+lab+'.'):I18N.tr('No piece counted for '+lab+'.')); }
function essChoose(k,label,id){ const h=S.settings.haveFor||(S.settings.haveFor={}); const m=h[k]||(h[k]={});
  if(id==null){ delete m[label]; if(!Object.keys(m).length) delete h[k]; } else m[label]=id;
  saveCache(); queueSettingsSave(); closeSheet(); renderShop(); }
/* Season checklist "Bought it" (v1.77.0, owner approved 2026-12-04: "Add to closet"). A need counts the closet pieces
   that match its rule (logic.js seasonChecklist) plus pieces the person linked to it: settings.haveFor.season[label] =
   [item ids], set by adding new pieces from the row (the piece editor opens prefilled; Save makes as many as bought) or
   by choosing pieces already in the closet. Only active pieces in condition 2 or better count, as for the rule. */
const NEED_TPL={'Warm coat or parka':{cat:'outerwear',warmth:3},'Waterproof or insulated boots':{cat:'shoes',warmth:3,rain:true},
  'Warm knits, hoodies or fleeces':{cat:'top',warmth:3},'Warm trousers or jeans':{cat:'bottom',warmth:2},'Hat or beanie':{cat:'hat',warmth:3},
  'Scarf':{cat:'other',warmth:3},'Gloves or mittens':{cat:'other',warmth:3},'Warm socks':{cat:'socks',warmth:3},
  'Rain jacket or shell':{cat:'outerwear',warmth:2,rain:true},'Light jacket':{cat:'outerwear',warmth:1},'Warm jacket':{cat:'outerwear',warmth:2},
  'Mid layers (knits, overshirts)':{cat:'top',warmth:2},'Knits, hoodies or overshirts':{cat:'top',warmth:2},'Shoes for wet days':{cat:'shoes',warmth:2,rain:true},
  'Long trousers or jeans':{cat:'bottom',warmth:2},'Light tops (tees, polos, linen)':{cat:'top',warmth:1},'Shorts':{cat:'bottom',warmth:1},
  'Light trousers (linen, chinos)':{cat:'bottom',warmth:1},'Breathable shoes (sneakers, loafers, sandals)':{cat:'shoes',warmth:1},'Cap or sun hat':{cat:'hat',warmth:1}};
function needLinks(){ return ((S.settings.haveFor||{}).season)||{}; }
function seasonListFull(id,items){ const L=needLinks(); return seasonChecklist(id,items).map(x=>{ const have=x.have.slice();
  for(const pid of L[x.label]||[]){ const it=byId(pid); if(it&&isActive(it)&&(it.cond??4)>=2&&!have.includes(it)) have.push(it); } return Object.assign({},x,{have}); }); }
function needSetLinks(label,ids){ const h=S.settings.haveFor||(S.settings.haveFor={}); const m=h.season||(h.season={});
  if(ids.length) m[label]=ids; else delete m[label]; if(!Object.keys(m).length) delete h.season; saveCache(); queueSettingsSave(); }
let NEED=null;
function openNeedGot(label){ const plan=seasonPlan(Date.now(),wxSet().lat); const x=seasonListFull(plan.id,allItems().filter(isActive)).find(y=>y.label===label); if(!x) return;
  const tpl=NEED_TPL[label]||{cat:'other',warmth:2}; const left=Math.max(1,x.need-x.have.length);
  if(!NEED||NEED.label!==label) NEED={label,n:left}; const linked=new Set(needLinks()[label]||[]);
  const own=allItems().filter(i=>isActive(i)&&i.cat===tpl.cat&&!(x.have.includes(i)&&!linked.has(i.id)));
  const auto=x.have.filter(i=>!linked.has(i.id));
  openSheet(`<div class="sheet-h"><h3 id="need-h">${label}</h3><span class="hint">${x.have.length} of ${x.need}</span></div>
    <div class="needsheet" role="group" aria-labelledby="need-h">
      <span class="lab" id="need-q">How many did you buy?</span>
      <div class="chips" role="group" aria-labelledby="need-q">${Array.from({length:Math.max(x.need,left)},(_,k)=>k+1).map(k=>`<button type="button" class="chip" data-needn="${k}" aria-pressed="${NEED.n===k}">${k}</button>`).join('')}</div>
      <button type="button" class="btn primary" data-needadd="1">Add to the closet</button>
      <p class="hint">Next you choose the color; a photo is optional.</p>
      ${own.length?`<span class="lab">Or count pieces you already have</span><div class="needown" role="group">${own.map(i=>`<button type="button" class="lrow" data-own="${i.id}" aria-pressed="${linked.has(i.id)}"><span class="mark" aria-hidden="true">${linked.has(i.id)?'✓':''}</span><span class="t"><b data-notr>${esc(i.name)}</b></span></button>`).join('')}</div>`:''}
      ${auto.length?`<p class="hint"><span>Already counted</span> <span data-notr>${esc(auto.map(i=>i.name).join(', '))}</span></p>`:''}
    </div>${own.length?pickBar():''}`,'need');
  PICK={kind:'season',label,one:false,start:new Set(linked)}; PICK.sel=new Set(PICK.start);
}
function needAdd(){ const label=NEED.label, n=NEED.n, tpl=NEED_TPL[label]||{cat:'other',warmth:2};
  closeSheet(); openEditor(null); Object.assign(ED.it,{name:I18N.tr(label),cat:tpl.cat,warmth:tpl.warmth,occ:['work','out','home','chores'],cond:5,bought:todayISO()},tpl.rain?{rain:true}:{});
  ED.need={label,n}; drawEditor(); }
async function needAfterSave(need,it){ const ids=[it.id];
  for(let k=1;k<need.n;k++){ const c=Object.assign({},it,{id:uuid(),worn:0,wearsSinceCheck:0}); for(const f of ['photo','med','thumb','cut','box','_localUrl']) delete c[f];
    if(await writeItem(c,true)) ids.push(c.id); }
  needSetLinks(need.label,[...new Set((needLinks()[need.label]||[]).concat(ids))]); NEED=null; renderShop(); renderCloset&&renderCloset();
  toast(I18N.tr('Added to the closet and counted for '+need.label+'.')); }
function renderShop(){
  const box=$('#shopBody'); const items=allItems().filter(isActive);
  if(!items.length){ box.innerHTML=S.loaded?emptyCloset():''; return; }
  setTimeout(hydrateCuts,0);
  const g=gaps(items,allLog(),Date.now()); const slotName={top:'Tops',bottom:'Bottoms',shoes:'Shoes'};
  const pl=(n,one,many)=>(n===1?one:many).replace('{0}',n);
  // Replace: retired pieces, and pieces below the work or going-out bar when that occasion is short of their kind.
  const short=(occ,cat)=>g.some(x=>x.occ===occ&&x.needs.some(n=>n.slot===cat));
  const retire=items.filter(it=>(it.cond??4)<=1||((it.cond??4)<=3&&['top','bottom','shoes'].includes(it.cat)&&(it.occ||[]).some(o=>(o==='work'||o==='out')&&short(o,it.cat))));
  const v=versatility(items,5);
  // Buy next, in order: worn out and needed; work and going-out gaps; the top pairing pick; other occasions' gaps.
  const cands=[], seen=new Set(), add=c=>{ if(seen.has(c.key)) return; seen.add(c.key); cands.push(c); };
  // Replace cards name the real piece; the search uses its color, material and the type Claude recorded (kind).
  // Several pieces of one kind with the same reason make one card (v1.59.0), so they do not fill every Buy next slot.
  const lowOf=it=>(it.occ||[]).find(o=>(o==='work'||o==='out')&&short(o,it.cat));
  const rKey=it=>it.cat+'|'+((it.cond??4)<=1?'worn':lowOf(it));
  const rGroups=new Map(); for(const it of retire){ const k=rKey(it); if(!rGroups.has(k)) rGroups.set(k,[]); rGroups.get(k).push(it); }
  const kindOf=it=>String(it.kind||'').trim().toLowerCase()||CAT[it.cat].label.toLowerCase();
  for(const [gk,list] of rGroups){
    if(list.length>1){ const it=list[0], worn=(it.cond??4)<=1, low=lowOf(it), kinds=[...new Set(list.map(kindOf))], kind=kinds.length===1?kinds[0]:CAT[it.cat].label.toLowerCase();
      const names=list.slice(0,3).map(x=>esc(x.name||kindOf(x))).join(', ')+(list.length>3?' +'+(list.length-3):'');
      add({key:'g'+gk,piece:it.id,group:list,cat:it.cat,color:primary(it)||'grey',bad:worn?1:0,
        why:worn?'Worn out':`<span>${low==='out'?'Below the going-out level':'Below the work level'}</span>`,
        title:`<span>${pl(list.length,'Replace 1 piece','Replace {0} pieces')}</span>`,sub:`<span class="bsub"><span data-notr>${names}</span></span>`,
        q:shopQ(kind),label:kind,need:1}); continue; }
    const it=list[0], cond=it.cond??4, col=primary(it)||'', kind=kindOf(it);
    const mat=String(it.material||'').trim().toLowerCase(), useMat=mat&&mat!==col&&!kind.includes(mat)&&(I18N.lang==='en'||I18N.tr(mat)!==mat)?mat:'';
    const low=lowOf(it);
    const why=cond<=1?'Worn out':`<span>Condition ${cond} of 5</span> · <span>${low==='out'?'Below the going-out level':'Below the work level'}</span>`;
    add({key:'r'+it.id,piece:it.id,cat:it.cat,color:col||'grey',bad:cond<=1?1:0,why,
      title:it.name?`<span data-notr>${esc(it.name)}</span>`:`<span class="cw">${esc(colorName(col))}</span> · <span>${esc(kind)}</span>`,
      q:shopQ(col,useMat,kind),label:I18N.lang==='en'?(useMat?useMat+' ':'')+kind:(I18N.dict&&I18N.dict[kind]!=null?kind:CAT[it.cat].label.toLowerCase()),need:1}); }
  const gapCard=(x,n)=>{ const c=n.colors[0]||{}; return {key:n.slot+'|'+(c.color||''),cat:n.slot,color:c.color||'grey',why:`<span>${OCC[x.occ].label}</span> · <span>${slotName[n.slot]}</span> · <span>${n.have} of ${n.target}</span>`,
    title:`<span class="cw">${esc(colorName(c.color||''))}</span> · <span>${esc(n.idea)}</span>`,big:c.adds?`+${c.adds} <small>${c.adds===1?'outfit':'outfits'}</small>`:'',
    label:n.idea,sub:(n.tired||[]).map(t=>`<span class="bsub"><span data-notr>${esc(t.item.name)}</span>: <span>Worn on ${t.days} of the last 30 days.</span></span>`).join(''),q:shopQ(c.color,n.idea),need:1}; };
  // A gap caused by pieces already on a Replace card is not repeated as its own card (By occasion still shows it).
  // Only when replacing those pieces fills the whole gap.
  const replaced=(occ,n)=>retire.filter(it=>it.cat===n.slot&&(it.cond??4)>1&&lowOf(it)===occ).length>=n.target-n.have;
  for(const x of g.filter(x=>x.occ==='work'||x.occ==='out')) for(const n of x.needs) if(!replaced(x.occ,n)) add(gapCard(x,n));
  const vCard=r=>({key:r.slot+'|'+r.color,cat:r.slot,color:r.color,label:r.label.toLowerCase(),why:'Most new pairings',title:`<span class="cw">${esc(colorName(r.color))}</span> · <span>${esc(r.label.toLowerCase())}</span>`,
    big:`+${r.adds} <small>${r.adds===1?'outfit':'outfits'}</small>`,sub:`<span class="bsub">${pl(r.newLooks,'1 new color pairing','{0} new color pairings')}</span>`,pairs:r.pairs,q:shopQ(r.color,r.label.toLowerCase())});
  const needAny=retire.length||g.some(x=>x.needs.length);
  if(needAny&&v.list[0]) add(vCard(v.list[0]));
  for(const x of g.filter(x=>x.occ!=='work'&&x.occ!=='out')) for(const n of x.needs) add(gapCard(x,n));
  const shown=needAny?cands.slice(0,3):[], hidden=needAny?cands.slice(3).filter(c=>c.need):[];
  const moreIdeas=v.list.filter(r=>![...shown,...hidden].some(c=>c.key===r.slot+'|'+r.color));
  // q: the same search as the item's Shop button, shared as a link under each line (v1.58.1).
  // A grouped card shares each of its pieces; needs past the first three are offered unticked (v1.59.0).
  const toList=(c,on)=>c.group?c.group.map(it=>{ const col=primary(it)||'', kind=kindOf(it); return {key:'r'+it.id,piece:it.id,cat:it.cat,color:col||'grey',label:I18N.lang==='en'?kind:(I18N.dict&&I18N.dict[kind]!=null?kind:CAT[it.cat].label.toLowerCase()),q:shopQ(col,kind),on}; })
    :[{key:c.key,piece:c.piece,cat:c.cat,color:c.color,label:c.label,q:c.q,on}];
  S.shopList=shown.flatMap(c=>toList(c,true)).concat(hidden.flatMap(c=>toList(c,false))).concat(moreIdeas.map(r=>({key:r.slot+'|'+r.color,cat:r.slot,color:r.color,label:r.label.toLowerCase(),q:shopQ(r.color,r.label.toLowerCase()),on:false}))).concat((S.settings.savedIdeas||[]).map(x=>({key:'i'+x.id,idea:x.id,cat:'idea',color:x.color||'',label:x.item,q:ideaQ(x),on:false})));
  const shareBtn=S.shopList.length?`<button type="button" class="btn sm" data-act="wishlist">Share my list</button>`:'';
  const covered=g.filter(x=>!x.needs.length).map(x=>OCC[x.occ].label);
  const summary=needAny?`<p class="ssum"><b>${pl(shown.length,'1 buy would help most.','{0} buys would help most.')}</b>${covered.length?` <span>${'Covered: '+covered.join(', ')+'.'}</span>`:''}</p>`
    :`<p class="ssum"><b>Nothing to buy right now. Every occasion is covered.</b></p>`;
  const ideaRows=moreIdeas.map(r=>`<a class="lrow shop" href="${shopUrl(shopQ(r.color,r.label.toLowerCase()))}" target="_blank" rel="noopener"><span class="mark">+</span><span class="t"><b><span class="cw">${esc(colorName(r.color))}</span> · <span>${esc(r.label.toLowerCase())}</span></b><span>+${r.adds} ${r.adds===1?'outfit':'outfits'} · ${pl(r.newLooks,'1 new color pairing','{0} new color pairings')}</span></span>${SHOP_GO}</a>`).join('');
  // Needs past the first three: one row each with the same reason line and Shop link as a card.
  const needRow=c=>`<a class="lrow shop" href="${shopUrl(c.q)}" target="_blank" rel="noopener"><span class="bsw sm${c.piece?' own':''}" aria-hidden="true">${buyPic(c)}</span><span class="t"><b>${c.title}</b><span class="nwhy">${c.why}</span>${c.group?c.sub:''}</span>${SHOP_GO}</a>`;
  const buyBody=shown.length?`${shown.map(buyCard).join('')}
      ${hidden.length?fold('moreneeds',pl(hidden.length,'1 more need','{0} more needs'),'','',hidden.map(needRow).join('')):''}
      ${moreIdeas.length?fold('ideas',pl(moreIdeas.length,'1 more idea','{0} more ideas'),'','',ideaRows):''}`
    :(moreIdeas.length?fold('ideas','More outfits from one purchase',pl(moreIdeas.length,'1 idea','{0} ideas'),'',ideaRows):'');
  // By occasion: one row each; a covered one is one line, a gap opens the details in place.
  const needHtml=n=>`<div class="need"><div class="row"><b>${slotName[n.slot]}</b><span class="meter" role="img" aria-label="${n.have} of ${n.target}">${Array.from({length:n.target},(_,k)=>`<i class="${k<n.have?'on':''}"></i>`).join('')}</span><span class="hint">${n.have} of ${n.target}</span></div>
      ${(n.tired||[]).length?`<div class="opt">Another pair lets your shoes rest between wears.</div>${n.tired.map(x=>`<div class="opt hint"><span data-notr>${esc(x.item.name)}</span>: <span>Worn on ${x.days} of the last 30 days.</span></div>`).join('')}`:''}
      <div class="opt">Add ${n.target-n.have}: ${esc(n.idea)}</div>
      <div class="opt">${n.colors.map(c=>`<a class="shopc" href="${shopUrl(shopQ(c.color,n.idea))}" target="_blank" rel="noopener"><span class="swatch" style="background:${COLORS[c.color].hex}"></span>${colorName(c.color)} <em>${c.adds?'+'+c.adds+' outfit'+(c.adds===1?'':'s'):'pairs widely'}</em></a>`).join(' &nbsp;or&nbsp; ')}</div>
      <div class="opt"><a class="shoplink" href="${shopUrl(shopQ(n.idea))}" target="_blank" rel="noopener">Shop ${esc(n.idea)} ›</a></div></div>`;
  const occRows=g.map(x=>x.needs.length
    ?fold('occ-'+x.occ,OCC[x.occ].label,x.needs.map(n=>`<span>${slotName[n.slot]}</span> <span>${n.have} of ${n.target}</span>`).join(' · '),pillHtml(x.needs.length===1?'1 gap':x.needs.length+' gaps'),x.needs.map(needHtml).join(''))
    :`<div class="srow plain"><b>${OCC[x.occ].label}</b><span class="st ok">Covered: ${x.have.top} tops, ${x.have.bottom} bottoms, ${x.have.shoes} shoes ready.</span></div>`).join('');
  const gapN=g.filter(x=>x.needs.length).length;
  // Coming up: the season and the holidays, a row each.
  const coming=[], comingSt=[]; const w=wxSet(); const plan=seasonPlan(Date.now(),wxOn()?w.lat:NaN);
  if(plan){ const se=SEASONS[plan.id]; const list=seasonListFull(plan.id,items); const okL=list.filter(x=>x.have.length>=x.need), miss=list.filter(x=>x.have.length<x.need);
    const rot=seasonRotation(plan.id,items,Date.now());
    // The preview ranks outfits twice, so it is worked out only while the row is open (v1.66.1).
    const prev=!S.shopOpen.has('season')?'':['work','out'].map(o=>{ const c=Object.assign(ctx(),{wx:se.wx,style:styleTarget(o),theme:null}); const r=suggest(items,o,c,{n:1,layer:true}); const f=r.outfits[0];
      return f?`<div class="seaprev">${miniBoard(f.o)}<span>${OCC[o].label}</span></div>`:''; }).join('');
    const body=`<p class="hint">${plan.upcoming?'Starts '+fmtDay(plan.start)+'. ':''}${se.desc}</p>
      ${miss.map(x=>`<div class="lrow sneed"><span class="mark" aria-hidden="true">+</span><span class="t"><b>${x.label}</b><span>${x.have.length} of ${x.need}</span><span data-notr>${esc(x.have.slice(0,3).map(i=>i.name).join(', '))}</span><span class="nacts"><button type="button" class="btn sm" data-needgot="${esc(x.label)}">Bought it</button><a class="go" href="${shopUrl(shopQ(x.label))}" target="_blank" rel="noopener">Shop ›</a></span></span></div>`).join('')}
      ${okL.length?`<p class="hint"><span>${'Ready: '+okL.map(x=>x.label.toLowerCase()).join(' · ')}</span></p>`:''}
      ${S.shopOpen.has('season')?'':'<span data-lazy hidden></span>'}${prev?`<p class="sh4">${'What you would wear on a '+se.label.toLowerCase()+' day'}</p><div class="seaprevs">${prev}</div>`:''}
      ${rot.bringOut.length?`<p class="hint"><b>Bring these out</b> <span data-notr>${esc(rot.bringOut.slice(0,8).map(i=>i.name).join(', '))}</span></p>`:''}
      ${rot.store.length?`<p class="hint"><b>Can go into storage</b> <span data-notr>${esc(rot.store.slice(0,8).map(i=>i.name).join(', '))}</span></p>`:''}`;
    comingSt.push(`<span>${se.label}</span> · ${plan.upcoming?`<span>${fmtDay(plan.start)}</span> · `:''}<span>${miss.length?pl(miss.length,'1 to add','{0} to add'):'Complete'}</span>`);
    coming.push(fold('season',se.label,`${plan.upcoming?`<span>${fmtDay(plan.start)}</span> · `:''}<span>${okL.length} of ${list.length} ready</span>`,miss.length?pillHtml(pl(miss.length,'1 to add','{0} to add')):pillHtml('Complete',1),body)); }
  const hs=holidaysSoon(30);
  if(hs.length) comingSt.push(`<span>${hs[0].label}</span> <span>${fmtDay(hs[0].date)}</span>`);
  if(hs.length) coming.push(fold('holidays','Holidays',hs.map(h=>`<span>${h.label}</span> <span>${fmtDay(h.date)}</span>`).join(' · '),'',hs.map(h=>{ const own=h.colors.map(c=>[c,items.filter(i=>isActive(i)&&primary(i)===c).length]);
      return `<div class="li hol"><span class="sws">${h.colors.slice(0,4).map(c=>`<span class="sw" style="background:${COLORS[c].hex}"></span>`).join('')}</span><div class="txt"><b>${h.label} · ${fmtDay(h.date)}</b><span>${h.tip}</span><span>${'You own: '+own.map(([c,n])=>I18N.t(colorName(c))+' '+n).join(' · ')}</span></div><div class="acts"><button class="btn sm" data-theme-go="${h.id}">See outfits</button></div></div>`; }).join('')));
  // Build toward a style: what to add per style; the owned essentials behind one row.
  const st=styleSet(); const lr=learned(); const keys=[...new Set(st.pick.length?st.pick.concat(st.work):lr.ids.concat(st.work))];
  let ownedRows='', ownedN=0;
  const styleBody=keys.map(k=>{ const ess=styleEss(k,items); const have=ess.filter(e=>e.have), miss=ess.filter(e=>!e.have);
      ownedN+=have.length; ownedRows+=have.map(e=>{ const row=`<button type="button" class="lrow ess have" data-edit="${esc(e.have.id)}"><span class="mark">✓</span><span class="t"><b ${STYLES[k]?'':'data-notr'}>${esc(e.label)}</b><span><span data-notr>${esc(e.have.name)}</span>${e.manual?` · <span>Chosen by you</span>`:''}</span></span><span class="chev" aria-hidden="true">›</span></button>`;
        return e.manual?`<div class="essman">${row}<button type="button" class="btn sm" data-ess-undo="${esc(k)}" data-ess-l="${esc(e.label)}">Undo</button></div>`:row; }).join('');
      return `<div class="srow plain"><b ${STYLES[k]?'':'data-notr'}>${esc(styleName(k))}</b><span class="st">${have.length} of ${ess.length}</span>${miss.length?pillHtml(pl(miss.length,'1 to add','{0} to add')):pillHtml('Complete',1)}</div>
        ${miss.map(e=>`<button type="button" class="lrow shop" data-ess="${esc(k)}" data-ess-l="${esc(e.label)}" aria-haspopup="dialog"><span class="mark">+</span><span class="t"><b ${STYLES[k]?'':'data-notr'}>${esc(e.label)}</b></span><span class="chev" aria-hidden="true">›</span></button>`).join('')}`; }).join('');
  const styleBodyAll=keys.length?`<p class="hint sp">${st.pick.length?'Essentials for the styles you picked. ✓ means you own one.':(lr.ids.length?'Learned from what you wear. ✓ means you own one.':'')}</p>${styleBody}${ownedN?fold('owned',pl(ownedN,'Show the 1 you own','Show the {0} you own'),'','',ownedRows):''}<div class="panel-h" style="border:0"><button class="btn sm" data-act="inspo">Inspiration from a photo</button></div>`
    :`<div class="li"><div class="txt"><span>Pick a style to see which pieces would build it from what you own.</span></div><div class="acts"><button class="btn sm" data-act="styles">Pick</button><button class="btn sm" data-act="inspo">From a photo</button></div></div>`;
  const styleSt=keys.length?keys.slice(0,3).map(k=>{ const ess=styleEss(k,items), m=ess.filter(e=>!e.have).length; return `<span ${STYLES[k]?'':'data-notr'}>${esc(styleName(k))}</span> <span>${m?pl(m,'1 to add','{0} to add'):'Complete'}</span>`; }).join(' · ')+(keys.length>3?' · +'+(keys.length-3):'')
    :'<span>Pick a style to see which pieces would build it from what you own.</span>';
  const last=S.settings.ideas&&Array.isArray(S.settings.ideas.list)?S.settings.ideas:null;
  const list=ideasState.list||(last?last.list:null), at=ideasState.list?ideasState.at:(last?last.at:null);
  const saved=S.settings.savedIdeas||[], savedK=new Set(saved.map(ideaKey));
  const when=at?new Date(at).toLocaleDateString(I18N.locale,{month:'short',day:'numeric'}):'';
  const ownI=ideasOwned(saved,allItems()), savedS=saved.filter(x=>!ownI.has(x.id)).concat(saved.filter(x=>ownI.has(x.id)));
  const savedP=saved.length?`<div class="ideash"><h4>Saved ideas <span class="n">${saved.length}</span></h4></div>${savedS.map(x=>ideaRow(x,ownI.get(x.id))).join('')}`:'';
  const ideasBtn=`<button class="btn sm" data-act="ideas" ${ideasState.busy?'disabled':''}>${ideasState.busy?'Thinking…':(list?'Ask again':'Suggest purchases')}</button>`;
  const aiBody=`${ideasState.err?`<div class="li"><span class="hint">${esc(ideasState.err)}</span></div>`:''}
     ${savedP}
     ${list?fold('ideaslist',list.length===1?'1 latest idea':`${list.length} latest ideas`,when?`Suggested ${when}`:'','',list.map((x,k)=>{ const on=savedK.has(ideaKey(x)); return `<div class="idearow">${ideaLink(x)}<button type="button" class="btn sm ideasave" data-idea-save="${k}" aria-pressed="${on}">${on?'Saved':'Save'}</button></div>`; }).join('')):`<div class="li"><span class="hint">AI reads a summary of your closet and the gaps above, and suggests specific pieces.</span></div>`}`;
  const aiSt=[saved.length?`<span>Saved ideas</span> ${saved.length}`:'',when?`<span>Suggested ${when}</span>`:''].filter(Boolean).join(' · ')||(ideasState.busy?'<span>Thinking…</span>':'<span>Suggest purchases</span>');
  const ask=S.settings.dept?'':`<div class="panel"><div class="li"><div class="txt"><b>Which department do you shop in?</b><span>${DEPT_HINT}</span>${deptChips()}</div></div></div>`;
  // Sections (v1.73.0, owner 2026-11-25: "too many lists"): Shop lists five sections, one line each; a section opens
  // its details, as a page of its own on phones (Back returns) and beside the list from 700x600. Nothing inside changed.
  const coveredSt=covered.length?`<span>${'Covered: '+covered.join(', ')+'.'}</span>`:'';
  const SEC=[
    buyBody&&{id:'buy',title:'Buy next',count:shown.length||'',act:shareBtn,body:buyBody,
      pics:shown.length?`<span class="secpics" aria-hidden="true">${shown.map(c=>`<span class="bsw xs${c.piece?' own':''}">${buyPic(c)}</span>`).join('')}</span>`:'',
      status:shown.length?shown.map(c=>c.title).join(', ')+(hidden.length?` · <span>${pl(hidden.length,'1 more need','{0} more needs')}</span>`:''):`<span>${pl(moreIdeas.length,'1 idea','{0} ideas')}</span>`},
    {id:'occ',title:'By occasion',body:occRows,status:[gapN?`<span>${pl(gapN,'1 with gaps','{0} with gaps')}</span>`:'',coveredSt].filter(Boolean).join(' · ')},
    coming.length&&{id:'coming',title:'Coming up',body:coming.join(''),status:comingSt.join(' · ')},
    {id:'style',title:'Build toward a style',body:styleBodyAll,status:styleSt},
    {id:'ideas',title:'Shopping ideas',act:ideasBtn,body:aiBody,status:aiSt}].filter(Boolean);
  const wide=shopWide(); if(S.shopSec&&!SEC.some(x=>x.id===S.shopSec)) S.shopSec=null;
  const cur=SEC.find(x=>x.id===S.shopSec)||(wide?SEC[0]:null);
  const det=cur?`<section class="panel shopdet" aria-labelledby="h-sec"><div class="panel-h">${wide?'':`<button type="button" class="iconbtn secback" data-shopsec="" aria-label="Back">${CHEV_L}</button>`}<h3 id="h-sec">${cur.title}</h3>${cur.count?`<span class="count">${cur.count}</span>`:''}<span class="spacer"></span>${cur.act||''}</div>${cur.body}</section>`:'';
  const rows=`<nav class="panel secs" aria-label="Shopping list">${SEC.map(x=>`<button type="button" class="srow sec" data-shopsec="${x.id}"${wide?` aria-current="${cur&&cur.id===x.id}"`:''}><span class="sect"><b>${x.title}</b>${x.count?`<span class="count">${x.count}</span>`:''}</span>${x.pics||''}<span class="st">${x.status}</span><span class="chev" aria-hidden="true">›</span></button>`).join('')}</nav>`;
  const share=shareBtn&&!(wide&&cur&&cur.id==='buy')?`<div class="sshare">${shareBtn}</div>`:''; // once on screen: the open To buy section has it
  $('#tab-shop').classList.toggle('indet',!wide&&!!cur);
  box.innerHTML=!wide&&cur?`<div class="shopv">${det}</div>`
    :`<div class="shopv"><div class="scol">${summary}${share}${rows}${ask}</div>${wide?`<div class="scol">${det}</div>`:''}</div>`;
}
// Shop's two columns follow the same condition as its CSS (700x600).
const SHOP_WIDE=window.matchMedia?matchMedia('(min-width:700px) and (min-height:600px)'):null;
function shopWide(){ return !!(SHOP_WIDE&&SHOP_WIDE.matches); }
if(SHOP_WIDE&&SHOP_WIDE.addEventListener) SHOP_WIDE.addEventListener('change',()=>{ if(S.tab==='shop') renderShop(); });
/** Opens a Shop section (or the list, with null). Returns false when that section is not shown. Used by tools/check.mjs too. */
function openShopSec(id){ S.shopSec=id||null; if(id&&!shopWide()) guard(); renderShop(); if(id&&!document.querySelector('#h-sec')) { S.shopSec=null; renderShop(); return false; } return true; }
function versaPanel(items){
  const v=versatility(items,5); if(!v.list.length) return '';
  const pl=(n,one,many)=>(n===1?one:many).replace('{0}',n);
  return `<div class="panel"><div class="panel-h"><h3>More outfits from one purchase</h3></div>
    <div class="li"><span class="hint">Pieces that pair with the most of what you own, in color pairings you can't make today (you have ${v.looks} now).</span></div>
    ${v.list.map(r=>`<a class="li lirow shop" href="${shopUrl(shopQ(r.color,r.label.toLowerCase()))}" target="_blank" rel="noopener"><span class="swatch" style="background:${COLORS[r.color].hex}"></span><div class="txt"><b>${esc(r.label)} · ${esc(colorName(r.color))}</b><span style="display:block">${pl(r.newLooks,'1 new color pairing','{0} new color pairings')} · ${pl(r.adds,'1 more outfit','{0} more outfits')}</span>${r.pairs.length?`<span style="display:block">pairs with ${esc(r.pairs.map(x=>x.name).join(', '))}</span>`:''}</div>${SHOP_GO}</a>`).join('')}</div>`;
}
async function askIdeas(){
  if(ideasState.busy) return; ideasState={busy:true,list:ideasState.list,err:''}; renderShop();
  const items=allItems().filter(isActive);
  const closet=items.map(it=>`- ${it.name} | ${it.cat} | colors: ${(it.colors||[]).join('/')} | formality ${it.formality??3} | condition ${it.cond??4} | for: ${effectiveOccasions(it).join(', ')||'none'}`).join('\n').slice(0,12000);
  const vl=versatility(items,5).list; const gapText=gaps(items,allLog(),Date.now()).map(x=>`${x.occ}: `+(x.needs.map(n=>`${n.slot} ${n.have}/${n.target}`).join(', ')||'covered')).join('\n')+(vl.length?'\nMost new color pairings from one purchase (variety, not just completeness): '+vl.map(r=>`${r.color} ${r.label.toLowerCase()} (+${r.newLooks} pairings)`).join('; '):'');
  const st=styleSet(); const t=(st.pick.length?st.pick:learned().ids).map(k=>STYLES[k]?STYLES[k].label+' ('+styleDesc(k)+')':(()=>{ const l=looks().find(x=>x.id===k); return l?l.label+' ('+l.pieces.join(', ')+')':''; })()).filter(Boolean).join('; ');
  const pl=seasonPlan(Date.now(),wxOn()?wxSet().lat:NaN); const season=[pl?SEASONS[pl.id].label+' ('+SEASONS[pl.id].desc+')':'',...holidaysSoon(30).map(h=>h.label+' on '+h.date+' ('+h.tip+')')].filter(Boolean).join('; ');
  try{ const r=await callClaude('ideas',{closet,gaps:gapText,style:t,season,dept:S.settings.dept||''}); ideasState={busy:false,list:Array.isArray(r)?r.slice(0,8):[],at:new Date().toISOString(),err:Array.isArray(r)?'':'No ideas came back. Try again.'};
    if(Array.isArray(r)&&r.length){ S.shopOpen.add('ideaslist'); S.settings.ideas={at:ideasState.at,dept:S.settings.dept||'',list:ideasState.list}; saveCache(); queueSettingsSave(); } }
  catch(e){ ideasState={busy:false,list:ideasState.list,err:aiMsg(e)}; }
  renderShop();
}

/* ---------- sheets ---------- */
// Sheets (Phase 12): one dialog at a time, named by its heading. Opening moves focus into it and makes the page behind
// inert (no Tab, no taps, skipped by screen readers); closing gives focus back to the control that opened it. A redraw
// of the same sheet (openSheet again while it is open) keeps focus on the same control when it is still there.
let SHEET_FROM=null;
function closeSheet(){ const open=!!$('#sheetRoot').innerHTML; $('#sheetRoot').innerHTML=''; document.body.style.overflow=''; ED=null; CK=null; LG=null; DI=null; SU=null; /* the selfie goes with the sheet */
  const app=$('#appRoot'); if(app) app.inert=false;
  if(open&&SHEET_FROM&&!SHEET_FROM.isConnected&&SHEET_FROM.dataset.act==='adjust') SHEET_FROM=$('#fits [data-act="adjust"]'); // redrawn while the More sheet was open
  if(open&&SHEET_FROM&&SHEET_FROM.isConnected&&!SHEET_FROM.closest('[inert]')) try{ SHEET_FROM.focus({preventScroll:true}); }catch(e){}
  SHEET_FROM=null; }
function focusKey(el){ if(!el||el===document.body||!el.closest('#sheetRoot .sheet')) return null; if(el.id) return '#'+CSS.escape(el.id);
  const at=[...el.attributes].filter(a=>a.name.startsWith('data-')&&a.name!=='data-notr').map(a=>`[${a.name}="${CSS.escape(a.value)}"]`).join('');
  return at?el.tagName.toLowerCase()+at:null; }
function openSheet(html,cls){ guard(); const root=$('#sheetRoot'), again=!!root.innerHTML, key=again?focusKey(document.activeElement):null;
  if(!again) SHEET_FROM=document.activeElement&&document.activeElement!==document.body?document.activeElement:null;
  root.innerHTML=`<div class="scrim" data-scrim="1"><div class="sheet${cls?' '+cls:''}" role="dialog" aria-modal="true">${html}</div></div>`; document.body.style.overflow='hidden';
  const sh=root.querySelector('.sheet'), h=sh.querySelector('.sheet-h h3'); if(h){ h.id='sheet-title'; h.tabIndex=-1; sh.setAttribute('aria-labelledby','sheet-title'); }
  const app=$('#appRoot'); if(app) app.inert=true;
  const back=key&&sh.querySelector(key); try{ if(back) back.focus({preventScroll:true}); else if(!again||!sh.contains(document.activeElement)) (h||sh).focus({preventScroll:true}); }catch(e){} }
const sheetHead=t=>`<div class="sheet-h"><h3>${t}</h3><span class="spacer"></span><button class="iconbtn" data-close aria-label="Close">${CLOSE_ICON}</button></div>`;

function openAddMenu(){
  openSheet(sheetHead('Add clothes')+`
   <button class="btn primary" data-act="camBatch" style="justify-content:flex-start;padding:14px">Take photos <span class="hint" style="color:inherit;opacity:.8;margin-left:auto">many in a row</span></button>
   <button class="btn" data-act="bulk" style="justify-content:flex-start;padding:14px">Choose from gallery <span class="hint" style="margin-left:auto">select several</span></button>
   <button class="btn ghost" data-act="add" style="justify-content:flex-start;padding:14px">Enter one item by hand</button>
   <p class="hint">Tip: lay each piece flat on a bed or the floor, in daylight, one piece per photo.</p>`);
}

let ED=null;
function openEditor(id){
  const base=id?byId(id):null;
  ED={more:!base,id:base?base.id:null,it:base?Object.assign({},base):{name:'',cat:'top',colors:[],formality:2,occ:[],cond:4,bought:'',notes:''},blob:null,preview:'',ai:null,busy:false,confirmDel:false};
  drawEditor();
}
function drawEditor(){ setTimeout(()=>{ hydrateCuts(); if(ED&&ED.cc&&ED.cc.photo) ccLoadPhoto(); if(ED&&ED.adj) adjDraw(); },0);
  const it=ED.it; const pv=ED.cropChanged?ED.thumb:(ED.preview||thumbSrc(it)); const hasPic=!!(ED.blob||it.photo)&&!isEx(it); const cropped=ED.cropChanged?!!ED.newBox:!!it.box;
  const colorBtns=Object.entries(COLORS).map(([k,v])=>{ const ix=(it.colors||[]).indexOf(k); return `<button type="button" data-color="${k}" aria-pressed="${ix>=0}" aria-label="${colorName(k)}${ix>=0?', choice '+(ix+1):''}" title="${colorName(k)}" style="background:${ix>=0?shadeOf(it,k):v.hex}">${ix>=0?`<span class="ord">${ix+1}</span>`:''}</button>`; }).join('');
  const seg=(key,labels)=>`<div class="seg">${[1,2,3,4,5].map(n=>`<button type="button" data-seg="${key}" data-v="${n}" aria-pressed="${(it[key]??(key==='cond'?4:3))===n}"><b>${n}</b><span>${key==='cond'?labels[n]:labels[n].split(' ')[0]}</span></button>`).join('')}</div>`;
  const showCut=it.cut&&!ED.blob&&!ED.cropChanged&&!CUT.missing.has(it.id), saved=ED.id&&!ED.blob&&!ED.cropChanged&&!isEx(it);
  openSheet(sheetHead(ED.id?(it.review?'Review item':'Edit item'):'New item')+`
   ${isEx(it)?'<p class="hint"><span class="ex">Example</span> Changes to example items are not saved.</p>':''}
   <div class="gbody"><div class="gmedia">
   <div class="gpic ${pv||it.photo?'zoomable':''} ${showCut||!pv?'studio':''}" ${pv||it.photo?`data-view="${esc(ED.id||'')}" role="button" aria-label="See full size"`:''}>${pv?`<img ${showCut?`data-cut="${esc(it.id)}"`:''} ${saved&&!showCut?`data-pick="${esc(it.id)}"`:''} src="${esc(pv)}" alt="">`:glyph(it)}${pv?`<span class="zoomhint" aria-hidden="true">${ZOOM_ICON}</span>`:''}</div>
     <div class="gacts"><button type="button" class="btn sm" data-photo="cam">Take photo</button><button type="button" class="btn sm ghost" data-photo="gal">Choose photo</button>${hasPic?`<button type="button" class="btn sm ghost" data-adjopen="1" aria-expanded="${!!ED.adj}" aria-controls="adjpanel" ${ED.busy?'disabled':''}>Adjust photo</button>`:''}
     ${(ED.blob||(it.review&&it.photo&&!isEx(it)))&&claudeOn()?`<button type="button" class="btn sm primary" data-ai="tag" ${ED.busy?'disabled':''}>${ED.busy&&!ED.saving?'Reading photo…':'Fill in automatically'}</button>`:''}
     ${ED.id&&!ED.blob&&needsCut(it)?(CUT.queue.includes(it.id)?'<span class="hint">Cut-out in progress…</span>':`<button type="button" class="btn sm primary" data-cutmake="1">${it.cut?'Make cut-out again':'Make cut-out'}</button>${it.cut?'<span class="hint">The saved cut-out could not be loaded.</span>':''}${!it.photo?'<span class="hint">Only a small preview of this photo is saved, so the cut-out will be soft. Choose the photo again for a sharper one.</span>':''}${CUT.failed[it.id]?`<span class="hint">Last try failed: ${esc(CUT.failed[it.id].slice(0,80))}</span>`:''}`):(ED.id&&!ED.blob&&it.cut&&!isEx(it)?`<button type="button" class="btn sm" data-cutredo="1" ${CUT.busy?'disabled':''}>Redo cut-out</button>`:'')}
</div>${ED.adj&&hasPic?adjPanel():''}</div><div class="gside">
   ${ED.ai?`<div class="ai">${ED.ai}</div>`:''}
   ${ED.id&&!ED.blob&&it.cat!=='socks'?`<button type="button" class="btn sm" data-pinsee="${esc(it.id)}" style="align-self:flex-start;margin:0 0 10px">See outfits with this</button>`:''}
   <div class="field"><label for="f-name">Name</label><input type="text" id="f-name" value="${esc(it.name)}" placeholder="e.g. White oxford shirt" maxlength="60"></div>
   <div class="field"><label for="f-cat">Category</label><select id="f-cat">${CATS.map(c=>`<option value="${c.id}" ${it.cat===c.id?'selected':''}>${c.label}</option>`).join('')}</select></div>
   <div class="field"><span class="lab">Colors · tap in order, main color first</span><div class="colors">${colorBtns}<button type="button" class="ccadd" data-ccopen="1" aria-expanded="${!!ED.cc}" aria-controls="ccpanel" aria-label="Custom color" title="Custom color"><span aria-hidden="true">+</span></button></div>${ED.cc?ccPanel(it,hasPic):''}</div>
   <details class="more" ${ED.more?'open':''}><summary><b>More details</b><span>${esc([FORM[it.formality??3],COND[it.cond??4],(it.occ||[]).map(o=>OCC[o]?.label).filter(Boolean).join(', ')||'no occasions'].join(' · '))}</span></summary>
   <div class="field"><span class="lab">Dress level · ${FORM[it.formality??3]}</span>${seg('formality',FORM)}</div>
   <div class="field"><span class="lab">Warmth · ${['','Light','Medium','Warm'][warmthOf(it)]}${it.warmth?'':' (guessed)'}</span><div class="seg s3">${[[1,'Light','tee, shorts'],[2,'Medium','shirt, jeans'],[3,'Warm','sweater, coat']].map(([n,l,e])=>`<button type="button" data-seg="warmth" data-v="${n}" aria-pressed="${warmthOf(it)===n}"><b>${l}</b><span>${e}</span></button>`).join('')}</div>
     ${['outerwear','shoes','hat','bag'].includes(it.cat)?`<label class="row hint"><input type="checkbox" id="f-rain" ${rainReady(it)?'checked':''}> Made for rain or snow</label>`:''}
     ${it.cat==='bottom'?`<label class="row hint"><input type="checkbox" id="f-belt" ${needsBelt(it)?'checked':''}> Worn with a belt</label>`:''}
     ${it.cat==='top'?`<label class="row hint"><input type="checkbox" id="f-open" ${canOpen(it)?'checked':''}> Can be worn open over a t-shirt</label><label class="row hint"><input type="checkbox" id="f-inner" ${canUnder(it)?'checked':''}> Works as a t-shirt under an open shirt</label><label class="row hint"><input type="checkbox" id="f-base" ${needsBase(it)?'checked':''}> Worn over a t-shirt (hoodies, sweatshirts, sweaters)</label>`:''}</div>
   <div class="field"><span class="lab">Occasions</span><div class="chips" style="flex-wrap:wrap">${OCCASIONS.map(o=>{ const rule=o.id==='work'||o.id==='formal'; const on=rule?effectiveOccasions(Object.assign({},it,{cond:Math.max(4,it.cond??4)})).includes(o.id):(it.occ||[]).includes(o.id); const ov=o.id==='work'?it.workOverride:o.id==='formal'?it.formalOverride:null;
       return `<button type="button" class="chip" data-occt="${o.id}" aria-pressed="${on}">${o.label}${rule&&!ov?' <span class="n">auto</span>':''}</button>`; }).join('')}</div>
     <p class="hint">Work follows your dress code (${esc(DRESS_CODES[(S.settings.work&&S.settings.work.code)||'casual'].label)}) and Formal takes suits, dress shirts and dress shoes. Tap either to override this piece.</p>
     ${['top','outerwear','onepiece'].includes(it.cat)?`<label class="row hint"><input type="checkbox" id="f-graphic" ${it.graphic?'checked':''}> Big logo, text or print (left out of Work unless your dress code allows it)</label>`:''}</div>
   ${['top','bottom','onepiece','outerwear','shoes'].includes(it.cat)?`<div class="field"><span class="lab">Styles${Array.isArray(it.styles)&&it.styles.length?'':' (guessed)'}</span><div class="chips" style="flex-wrap:wrap">${STYLE_IDS.map(k=>`<button type="button" class="chip" data-pstyle="${k}" aria-pressed="${pieceStyles(it).includes(k)}">${STYLES[k].label}</button>`).join('')}</div></div>`:''}
   <div class="field"><div class="row"><span class="lab" style="flex:1">Condition · ${COND[it.cond??4]}</span><button type="button" class="btn sm" data-isnew="1">Brand new</button></div>${seg('cond',COND)}<p class="hint">5 like new · 4 good, no visible wear · 3 visible wear (pilling, fading), fine for home · 2 worn out (stains, small holes), chores only · 1 unusable.</p></div>
   <div class="row2"><div class="field"><label for="f-bought">Bought (optional)</label><input type="month" id="f-bought" value="${esc(it.bought||'')}"></div>
   <div class="field"><label for="f-price">Price paid (optional)</label><input type="number" inputmode="decimal" min="0" step="0.01" id="f-price" value="${it.price!=null?esc(it.price):''}" placeholder="0.00"></div></div>
   ${['top','bottom','onepiece','socks','outerwear'].includes(it.cat)?`<div class="field"><span class="lab">Needs washing after</span><div class="chips" style="flex-wrap:wrap">${[[1,'Every wear'],[2,'2 wears'],[3,'3'],[5,'5'],[10,'10'],[0,'Never']].map(([v,l])=>`<button type="button" class="chip" data-washev="${v}" aria-pressed="${washEvery(it)===v}">${l}</button>`).join('')}</div>
     <label class="row hint"><input type="checkbox" id="f-dirty" ${it.dirty?'checked':''}> In the wash now (left out of suggestions)</label></div>`:''}
   <div class="field"><label class="row hint"><input type="checkbox" id="f-repair" ${it.repair?'checked':''}> Needs repair</label>
     ${it.repair?`<input type="text" id="f-repairNote" value="${esc(it.repairNote||'')}" placeholder="What needs fixing, e.g. left pocket torn" maxlength="80" style="margin-top:8px">
     <label class="row hint" style="margin-top:8px"><input type="checkbox" id="f-repairOk" ${it.repairOk?'checked':''}> Fine to wear anywhere until then (otherwise only sport, home and chores)</label>`:''}</div>
   <div class="field"><label for="f-notes">Notes</label><textarea id="f-notes" maxlength="300" placeholder="Fit, care, where it came from">${esc(it.notes||'')}</textarea></div>
   ${hasPic||(ED.id&&ED.it.cut)?`<div class="field"><span class="lab">Photo tools</span><div class="row">
     ${hasPic?(cropped?`<button type="button" class="btn sm" data-uncrop="1" ${ED.busy?'disabled':''}>Show whole photo</button>`:`<button type="button" class="btn sm" data-ai="box" ${ED.busy?'disabled':''}>Crop to the clothes</button>`):''}
     ${ED.id&&ED.it.cut&&!ED.blob?`<button type="button" class="btn sm ghost" data-cutdel="1">Remove cut-out</button>`:''}</div></div>`:''}
   </details>
   ${ED.id&&!isEx(it)?`<p class="hint">Worn ${it.worn||0} time${it.worn===1?'':'s'}${it.lastWorn?', last on '+esc(it.lastWorn):''}.${it.price!=null?' '+(it.worn?money(it.price/it.worn)+' per wear so far.':'Not worn yet, so no cost per wear.'):''}${it.lastCheck?' Last condition check '+esc(it.lastCheck)+'.':''}</p>`:''}
   </div></div>
   <div class="row sheet-actions"><button type="button" class="btn primary" data-save ${ED.busy?'disabled':''}>${ED.saving?'Saving…':it.review?'Confirm and save':'Save'}</button><button type="button" class="btn ghost" data-close>Cancel</button><span class="spacer"></span>
   ${ED.id?`<button type="button" class="btn danger sm" data-del>${ED.confirmDel?'Tap again to delete':'Delete'}</button>`:''}</div>`,'gsheet');
  setTimeout(()=>{ const im=document.querySelector('#sheetRoot .gpic img[data-pick]'); if(im) upPic(im); },0);
}
function readEditorFields(){ if(!ED) return; const it=ED.it, g=s=>$(s); if(g('#f-rain')) it.rain=g('#f-rain').checked; if(g('#f-open')) it.open=g('#f-open').checked; if(g('#f-belt')) it.belt=g('#f-belt').checked; if(g('#f-graphic')) it.graphic=g('#f-graphic').checked; if(g('#f-dirty')){ const d=g('#f-dirty').checked; if(d!==!!it.dirty){ it.dirty=d; if(d) it.dirtyOn=todayISO(); else { it.wearsSinceWash=0; delete it.dirtyOn; } } } if(g('#f-repair')){ const r=g('#f-repair').checked; if(r&&!it.repair){ it.repair=true; it.repairOn=todayISO(); } if(!r&&it.repair){ delete it.repair; delete it.repairNote; delete it.repairOn; delete it.repairOk; } } if(it.repair&&g('#f-repairNote')) it.repairNote=g('#f-repairNote').value.trim(); if(it.repair&&g('#f-repairOk')) it.repairOk=g('#f-repairOk').checked; if(g('#f-inner')) it.inner=g('#f-inner').checked; if(g('#f-base')) it.base=g('#f-base').checked; if(g('#f-name')) it.name=g('#f-name').value.trim(); if(g('#f-cat')) it.cat=g('#f-cat').value; if(g('#f-bought')) it.bought=g('#f-bought').value; if(g('#f-notes')) it.notes=g('#f-notes').value.trim(); if(g('#f-price')){ const v=parseFloat(g('#f-price').value); if(isFinite(v)&&v>=0) it.price=Math.round(v*100)/100; else delete it.price; } }
async function editorSetPhoto(blob){
  try{ const p=await prepare(blob); if(!ED) return; ED.blob=p.full; ED.med=p.med; ED.thumb=p.thumb; ED.newBox=null; ED.cropChanged=false; if(ED.preview) URL.revokeObjectURL(ED.preview); ED.preview=URL.createObjectURL(p.full); ED.ai=null; ED.cutBlob=null; ED.adj=null; ED.adjusted=false;
    if(!claudeOn()&&!(ED.it.colors||[]).length){ const g=await guessColors(p.full).catch(()=>[]); if(ED&&g.length){ ED.it.colors=[g[0]]; ED.ai='Main color guessed on your phone: '+colorName(g[0])+(g.length>1?' (or maybe '+g.slice(1).map(colorName).join(', ')+')':'')+'. Check it, then set the category and occasions.'; } } }
  catch(e){ toast('That image could not be opened.'); }
  if(ED) drawEditor();
}
// Custom color (v1.74.0): the phone's color picker, or a spot of the photo; the shade counts as its nearest named color.
function ccNear(h){ return nearestColor(hexLab(h)); }
function ccCounts(h){ return I18N.tr('Counts as '+colorName(ccNear(h))+' in outfits.'); }
function ccPanel(it,hasPic){ const c=ED.cc, n=ccNear(c.hex), own=!!(it.shades&&it.shades[n]);
  return `<div class="ccpanel" id="ccpanel" role="group" aria-labelledby="cc-h">
    <div class="cc-top"><span class="cc-sw" id="cc-sw" style="background:${c.hex}" aria-hidden="true"></span><div class="cc-txt"><b id="cc-h">Custom color</b><span class="hint" id="cc-hex" data-notr>${c.hex.toUpperCase()}</span><span id="cc-n" data-notr>${esc(ccCounts(c.hex))}</span></div></div>
    <div class="cc-acts"><label class="btn sm cc-in">Choose the shade<input type="color" id="cc-in" value="${c.hex}"></label>${hasPic?`<button type="button" class="btn sm ghost" data-ccphoto="1" aria-pressed="${!!c.photo}">Pick from the photo</button>`:''}</div>
    ${c.photo?`<div class="cc-photo"><canvas id="cc-cv" tabindex="0" aria-label="Your photo. Tap the fabric to take its color."></canvas><span class="cc-mark" id="cc-mark" hidden></span></div><p class="hint">Tap the fabric to take its color, then adjust the shade if the light changed it.</p>`:''}
    <div class="cc-acts"><button type="button" class="btn sm primary" data-ccuse="1">Use this color</button><button type="button" class="btn sm ghost" data-ccclose="1">Cancel</button>${own?`<button type="button" class="btn sm ghost" data-ccreset="1">Standard color</button>`:''}</div></div>`; }
function ccSet(h){ if(!ED||!ED.cc) return; ED.cc.hex=h.toLowerCase(); const g=id=>document.getElementById(id);
  if(g('cc-sw')) g('cc-sw').style.background=h; if(g('cc-hex')) g('cc-hex').textContent=h.toUpperCase(); if(g('cc-n')) g('cc-n').textContent=ccCounts(h);
  if(g('cc-in')&&g('cc-in').value!==h.toLowerCase()) g('cc-in').value=h.toLowerCase(); }
let CC_IMG=null;
/* Adjust photo (v1.80.0, owner 2026-12-20: "edit the photo ... brightness, contrast, saturation, hue ... to be able
   to adjust a bad photo"; chose these four plus Color warmth, and "Replace it"). A panel in the editor's photo column:
   a preview on a canvas and five sliders. The pixels are worked out by the app (adjPixels), not the canvas filter,
   which Safari does not support (MDN: CanvasRenderingContext2D.filter, not Baseline), so the preview and the saved
   photo match on every browser. "Use these changes" makes the edited photo the editor's new photo (as Choose photo
   does) with the crop kept, and the cut-out gets the same edit; Save stores them in place of the old files. */
const ADJ=[['b','Brightness',-100,100],['c','Contrast',-100,100],['s','Saturation',-100,100],['h','Hue',-180,180],['w','Color warmth',-100,100]];
const adjZero=()=>({b:0,c:0,s:0,h:0,w:0});
const adjSame=v=>ADJ.every(([k])=>!v[k]);
function adjPanel(){ const v=ED.adj.v;
  return `<div class="adjpanel" id="adjpanel" role="group" aria-labelledby="adjH"><b id="adjH">Adjust photo</b>
    <div class="adjview"><canvas id="adj-cv" role="img" aria-label="Preview"></canvas>${ED.adj.src?'':'<span class="hint">Loading the photo…</span>'}</div>
    <div class="adjgrid">${ADJ.map(([k,l,mn,mx])=>`<div class="adjrow"><label for="adj-${k}" id="adjl-${k}">${l}</label><div class="adjtrack"><input type="range" id="adj-${k}" data-adj="${k}" min="${mn}" max="${mx}" step="1" value="${v[k]}"></div><button type="button" class="adjzero" data-adjzero="${k}" aria-label="Back to 0" aria-describedby="adjl-${k}" ${v[k]?'':'disabled'}>${adjVal(v[k])}</button></div>`).join('')}</div>
    <div class="row"><button type="button" class="btn sm primary" data-adjuse="1" ${adjSame(v)||ED.busy||!ED.adj.src?'disabled':''}>Use these changes</button><button type="button" class="btn sm" data-adjreset="1" ${adjSame(v)?'disabled':''}>Reset</button><button type="button" class="btn sm ghost" data-adjcancel="1">Cancel</button></div>
    <p class="hint">${ED.it.cut&&!isEx(ED.it)&&(!ED.blob||ED.cutBlob)?'Save replaces the photo and its cut-out with the adjusted ones.':'Save replaces the photo with the adjusted one.'}</p></div>`; }
// The photo the panel edits: the one chosen in the editor, else the saved photo, else the small preview.
async function adjSource(){ if(ED.blob) return ED.blob;
  if(ED.it.photo){ try{ return await photoBlob(ED.it.photo); }catch(e){} }
  const t=ED.it.thumb; if(t) return await (await fetch(t)).blob(); throw new Error('no photo'); }
async function adjOpen(){ ED.adj={v:adjZero(),src:null}; drawEditor(); const a=ED.adj;
  try{ const bm=await decode(await adjSource()); const cv=drawScaled(bm,560); if(bm.close) bm.close();
    if(!ED||ED.adj!==a) return; a.src=cv.getContext('2d',{willReadFrequently:true}).getImageData(0,0,cv.width,cv.height); readEditorFields(); drawEditor(); }
  catch(e){ if(ED&&ED.adj===a){ ED.adj=null; readEditorFields(); drawEditor(); } toast('Could not load the photo.'); } }
function adjDraw(){ const cv=document.getElementById('adj-cv'), a=ED&&ED.adj; if(!cv||!a||!a.src) return;
  if(cv.width!==a.src.width){ cv.width=a.src.width; cv.height=a.src.height; }
  const out=new ImageData(new Uint8ClampedArray(a.src.data),a.src.width,a.src.height); adjPixels(out.data,a.v); cv.getContext('2d').putImageData(out,0,0); }
/* v1.80.2 (owner 2026-12-20: a tap while scrolling set Saturation to the highest and it "was really hard to put it
   back to 0"): the value at the end of each row is a button that puts that one slider back to 0; a value within 5% of
   the range from 0 snaps to 0; on touch the slider moves only when the drag starts on its knob, so a tap or a scroll
   across the track changes nothing (the input ignores touch, see .adjtrack; mouse and keyboard work as before). */
const adjVal=n=>n?`<span data-notr>${n>0?'+':''}${n}</span><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12a8 8 0 1 0 2.4-5.7M4 4v5h5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`:'<span data-notr>0</span>';
function adjSnap(t,n){ const r=(+t.max-+t.min)*0.025; return Math.abs(n)<=r?0:n; }
let adjRaf=0, adjDrag=null;
function adjSetVal(t,n){ t.value=n; t.dispatchEvent(new Event('input',{bubbles:true})); }
document.addEventListener('pointerdown',e=>{ const tr=e.target.closest&&e.target.closest('.adjtrack'); if(!tr||e.pointerType==='mouse'||!ED||!ED.adj) return;
  const t=tr.querySelector('input'), r=t.getBoundingClientRect(), half=14, mn=+t.min, mx=+t.max;
  const x=r.left+half+(+t.value-mn)/(mx-mn)*(r.width-2*half);
  if(Math.abs(e.clientX-x)>30) return; // not on the knob: a tap or a scroll, the value stays
  adjDrag={t,id:e.pointerId,start:+t.value,dx:e.clientX-x,r,half,mn,mx}; try{ tr.setPointerCapture(e.pointerId); }catch(_){}
});
document.addEventListener('pointermove',e=>{ const d=adjDrag; if(!d||e.pointerId!==d.id) return;
  const f=Math.min(1,Math.max(0,(e.clientX-d.dx-d.r.left-d.half)/(d.r.width-2*d.half))); const n=Math.round(d.mn+f*(d.mx-d.mn)); if(n!==+d.t.value) adjSetVal(d.t,n); });
document.addEventListener('pointerup',e=>{ if(adjDrag&&e.pointerId===adjDrag.id) adjDrag=null; });
document.addEventListener('pointercancel',e=>{ const d=adjDrag; if(!d||e.pointerId!==d.id) return; adjDrag=null; if(+d.t.value!==d.start) adjSetVal(d.t,d.start); }); // the page scrolled instead
document.addEventListener('input',e=>{ const t=e.target; if(!ED||!ED.adj||!t.dataset||!t.dataset.adj) return;
  const k=t.dataset.adj, n=adjSnap(t,Math.round(+t.value)||0); if(+t.value!==n) t.value=n; ED.adj.v[k]=n;
  const o=t.closest('.adjrow')?.querySelector('.adjzero'); if(o){ o.innerHTML=adjVal(n); o.disabled=!n; }
  const same=adjSame(ED.adj.v); const u=document.querySelector('[data-adjuse]'), r=document.querySelector('[data-adjreset]');
  if(u) u.disabled=same||ED.busy||!ED.adj.src; if(r) r.disabled=same;
  cancelAnimationFrame(adjRaf); adjRaf=requestAnimationFrame(adjDraw); });
// One pass per pixel: color warmth, brightness and contrast as a table per channel, then saturation and hue as one 3x3
// matrix (the Filter Effects saturate and hue-rotate matrices, which keep the brightness of each color). Alpha is kept,
// so a cut-out stays cut out.
function adjPixels(d,v){
  const C=v.c*1.28, f=(259*(C+255))/(255*(259-C)), wr=v.w*0.3, B=v.b*1.0;
  const lut=ch=>{ const t=new Uint8ClampedArray(256); for(let i=0;i<256;i++){ let x=i+(ch===0?wr:ch===2?-wr:0)+B; t[i]=f*(x-128)+128; } return t; };
  const L0=lut(0), L1=lut(1), L2=lut(2);
  const sv=1+v.s/100, a=v.h*Math.PI/180, co=Math.cos(a), si=Math.sin(a);
  const H=[.213+co*.787-si*.213,.715-co*.715-si*.715,.072-co*.072+si*.928,
           .213-co*.213+si*.143,.715+co*.285+si*.140,.072-co*.072-si*.283,
           .213-co*.213-si*.787,.715-co*.715+si*.715,.072+co*.928+si*.072];
  const S=[.213+.787*sv,.715-.715*sv,.072-.072*sv, .213-.213*sv,.715+.285*sv,.072-.072*sv, .213-.213*sv,.715-.715*sv,.072+.928*sv];
  const M=[0,1,2].flatMap(r=>[0,1,2].map(c=>S[r*3]*H[c]+S[r*3+1]*H[3+c]+S[r*3+2]*H[6+c]));
  const id=!v.s&&!v.h;
  for(let i=0;i<d.length;i+=4){ const r=L0[d[i]], g=L1[d[i+1]], b=L2[d[i+2]];
    if(id){ d[i]=r; d[i+1]=g; d[i+2]=b; continue; }
    d[i]=M[0]*r+M[1]*g+M[2]*b; d[i+1]=M[3]*r+M[4]*g+M[5]*b; d[i+2]=M[6]*r+M[7]*g+M[8]*b; } }
async function adjBlob(blob,v,type,q){ const bm=await decode(blob); const cv=drawScaled(bm,4096); if(bm.close) bm.close();
  const g=cv.getContext('2d',{willReadFrequently:true}), im=g.getImageData(0,0,cv.width,cv.height); adjPixels(im.data,v); g.putImageData(im,0,0);
  return await new Promise((res,rej)=>cv.toBlob(b=>b?res(b):rej(new Error('encode')),type,q)); }
// The saved cut-out as it is stored (not the display copy, which may be brightened for the screen).
async function adjCutSource(it){ if(ED.cutBlob) return ED.cutBlob;
  try{ const c=await caches.open('wearcycle-cutouts'); const hit=await c.match(cutKey(it.cut)); if(hit) return await hit.blob(); }catch(e){}
  const {data}=await sb.storage.from('photos').download(it.cut); if(!data) throw new Error('no cut-out'); return data; }
async function adjUse(quiet){ const a=ED.adj, v=Object.assign({},a.v), it=ED.it; ED.busy=true; drawEditor();
  try{ const src=await adjSource(); const out=await adjBlob(src,v,'image/jpeg',0.9);
    let cut=null; if(it.cut&&!isEx(it)&&(!ED.blob||ED.cutBlob)){ try{ const cb=await adjCutSource(it); cut=await adjBlob(cb,v,cb.type==='image/png'?'image/png':'image/webp',0.92); }catch(e){ cut=null; } }
    if(!ED) return; const box=ED.cropChanged?ED.newBox:it.box; const p=await prepare(out); if(!ED) return;
    ED.blob=p.full; ED.med=p.med; ED.thumb=p.thumb; ED.newBox=null; ED.cropChanged=false;
    if(validBox(box)){ try{ ED.thumb=await cropThumb(p.full,box); ED.newBox=box; }catch(e){} }
    ED.cutBlob=cut; ED.adjusted=true; if(ED.preview) URL.revokeObjectURL(ED.preview); ED.preview=URL.createObjectURL(p.full);
    ED.adj=null; ED.busy=false; if(quiet) return true; drawEditor(); toast('Photo adjusted. Save to keep it.'); document.querySelector('[data-adjopen]')?.focus(); return true; }
  catch(e){ if(ED){ ED.busy=false; drawEditor(); } toast('Could not adjust the photo.'); return false; } }
async function adjUploadCut(it,blob){ const ext=blob.type==='image/png'?'png':'webp', path=UID+'/'+it.id+'-cut-'+Date.now().toString(36)+'.'+ext;
  const {error}=await sb.storage.from('photos').upload(path,blob,{contentType:blob.type,upsert:false}); if(error) return null;
  try{ const c=await caches.open('wearcycle-cutouts'); await c.put(cutKey(path),new Response(blob,{headers:{'Content-Type':blob.type,'X-Clean':'2'}})); }catch(e){}
  return path; }
async function ccLoadPhoto(){ const cv=document.getElementById('cc-cv'); if(!cv) return;
  const img=document.querySelector('#sheetRoot .gpic img'); const src=img&&img.src; if(!src){ toast('Could not load the photo.'); return; }
  try{ if(!CC_IMG||CC_IMG.src!==src){ const b=await (await fetch(src)).blob(); CC_IMG={src,bm:await createImageBitmap(b)}; }
    const bm=CC_IMG.bm, box=cv.parentElement.getBoundingClientRect(), sc=Math.min(box.width/bm.width,300/bm.height,1.5);
    cv.width=Math.round(bm.width*sc); cv.height=Math.round(bm.height*sc); cv.getContext('2d',{willReadFrequently:true}).drawImage(bm,0,0,cv.width,cv.height);
  }catch(e){ toast('Could not load the photo.'); } }
function ccSample(cv,x,y){ const g=cv.getContext('2d',{willReadFrequently:true}), r=Math.max(3,Math.round(Math.min(cv.width,cv.height)/40));
  const x0=Math.max(0,Math.round(x)-r), y0=Math.max(0,Math.round(y)-r), w=Math.min(cv.width-x0,2*r+1), h=Math.min(cv.height-y0,2*r+1); if(w<1||h<1) return;
  const d=g.getImageData(x0,y0,w,h).data; let R=0,G=0,B=0,n=0; for(let i=0;i<d.length;i+=4){ if(d[i+3]<128) continue; R+=d[i];G+=d[i+1];B+=d[i+2];n++; }
  if(!n){ toast('That spot is empty. Tap the fabric.'); return; }
  const hx=v=>Math.round(v/n).toString(16).padStart(2,'0'); ccSet('#'+hx(R)+hx(G)+hx(B));
  const m=document.getElementById('cc-mark'); if(m){ m.hidden=false; m.style.left=(cv.offsetLeft+x*cv.clientWidth/cv.width)+'px'; m.style.top=(cv.offsetTop+y*cv.clientHeight/cv.height)+'px'; m.style.background=ED.cc.hex; ED.cc.at=[x/cv.width,y/cv.height]; } }
document.addEventListener('input',e=>{ if(e.target&&e.target.id==='cc-in') ccSet(e.target.value); });
document.addEventListener('pointerdown',e=>{ const cv=e.target; if(!cv||cv.id!=='cc-cv') return; const r=cv.getBoundingClientRect(); ccSample(cv,(e.clientX-r.left)*cv.width/r.width,(e.clientY-r.top)*cv.height/r.height); });
document.addEventListener('keydown',e=>{ const cv=e.target; if(!cv||cv.id!=='cc-cv'||!ED||!ED.cc) return; const k={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[e.key]; if(!k) return;
  e.preventDefault(); const a=ED.cc.at||[.5,.5]; const at=[Math.min(1,Math.max(0,a[0]+k[0]*.03)),Math.min(1,Math.max(0,a[1]+k[1]*.03))]; ccSample(cv,at[0]*cv.width,at[1]*cv.height); });
async function saveEditor(){
  readEditorFields(); const it=ED.it;
  if(!it.name){ toast('Give the item a name.'); $('#f-name')?.focus(); return; }
  if(!it.colors||!it.colors.length){ toast('Pick at least one color.'); return; }
  if(it.shades){ for(const k of Object.keys(it.shades)) if(!it.colors.includes(k)) delete it.shades[k]; if(!Object.keys(it.shades).length) delete it.shades; }
  if(!isEx(it)&&!canWrite()){ toast('You are offline. Changes need a connection.'); return; }
  // v1.80.1 (owner 2026-12-20: "the changes aren't saved"): Save with the Adjust photo panel still open used to drop
  // the sliders' changes unless "Use these changes" was tapped first; Save now applies them.
  if(ED.adj&&!adjSame(ED.adj.v)){ if(!await adjUse(true)) return; }
  else if(ED.adj) ED.adj=null;
  ED.busy=true; ED.saving=true; const ED_hadBlob=!!ED.blob; drawEditor();
  const now=todayISO(); let oldPhoto=null;
  if(!ED.id){ it.id=uuid(); it.created=now; it.status='active'; it.worn=0; it.wearsSinceCheck=0; it.lastCheck=now; }
  let oldCut=null;
  if(ED.blob&&it.cut&&ED.cutBlob&&!isEx(it)){ const nc=await adjUploadCut(it,ED.cutBlob); if(nc){ oldCut=it.cut; it.cut=nc; } else { removePhoto(it.cut); it.cut=null; } }
  else if(ED.blob&&it.cut){ removePhoto(it.cut); it.cut=null; }
  if(ED.blob||ED.cropChanged){ it.thumb=ED.thumb; if(ED.newBox) it.box=ED.newBox; else delete it.box; }
  if(ED.blob){ if(ED.adjusted) it.adjusted=true; else delete it.adjusted; // v1.80.2: shown without "Enhance how photos look"
    if(!isEx(it)){ const u=await uploadPhotoMed(ED.blob,ED.med); if(u.path){ oldPhoto=it.photo; it.photo=u.path; if(u.med) it.med=u.med; else delete it.med; } }
    else it._localUrl=ED.preview;
  } else if(ED.id){ const cur=byId(ED.id); if(cur&&cur.med&&cur.photo===it.photo) it.med=cur.med; } // stored by another job while the editor was open
  delete it.review;
  const ok=await writeItem(it);
  if(ok){ const need=ED.need; if(oldPhoto) removePhotoFiles(oldPhoto); if(oldCut) removePhoto(oldCut); closeSheet(); toast('Saved'); if(ED_hadBlob) autoCuts([byId(it.id)].filter(Boolean)); if(need) needAfterSave(need,it); }
  else if(ED){ ED.busy=false; ED.saving=false; drawEditor(); }
}
async function deleteItem(){
  const it=ED.it; closeSheet();
  if(isEx(it)){ S.examples=S.examples.filter(e=>e.id!==it.id); renderAll(); return; }
  if(!canWrite()){ toast('You are offline. Deleting needs a connection.'); return; }
  // Taken out of the closet first, so a background job (cut-out, Claude scan) finishing meanwhile cannot save it back.
  const had=S.items.get(it.id); S.items.delete(it.id); renderAll();
  const {error}=await sb.from('items').delete().eq('id',it.id);
  if(error){ if(had) S.items.set(it.id,had); renderAll(); toast('Could not delete: '+error.message,4500); return; }
  removePhotoFiles(it.photo); if(it.cut) removePhoto(it.cut); saveCache(); toast('Deleted');
}

let CK=null;
function openCheck(id){ const it=byId(id); if(!it) return; CK={id,blob:null,thumb:'',preview:'',res:null,busy:false,err:'',cond:it.cond??4,usePhoto:false}; drawCheck(); }
function drawCheck(){
  const it=byId(CK.id); const r=CK.res;
  openSheet(sheetHead('Condition check')+`
   <p class="hint">${esc(it.name)} · currently ${COND[it.cond??4].toLowerCase()} (${it.cond??4}/5). Photograph the most worn area in good light: collar, cuffs, knees or soles.</p>
   <div class="photo"><div class="pv">${CK.preview?`<img src="${esc(CK.preview)}" alt="">`:(thumbSrc(it)?`<img src="${esc(thumbSrc(it))}" alt="">`:glyph(it))}</div>
    <div class="col"><button type="button" class="btn sm" data-cphoto="cam">Take photo</button><button type="button" class="btn sm ghost" data-cphoto="gal">Choose photo</button>
    <button type="button" class="btn sm primary" data-ai="check" ${!CK.blob||CK.busy?'disabled':''}>${CK.busy?'Assessing…':'Check condition from the photo'}</button>${CK.blob?'':'<span class="hint">Take or choose a photo first.</span>'}</div></div>
   ${CK.err?`<p class="err">${esc(CK.err)}</p>`:''}
   ${r?`<div class="ai"><span class="k">AI's read · ${esc(r.confidence||'')} confidence</span><div><b>${esc(COND[r.condition]||'')} (${esc(r.condition)}/5)</b>, recommends ${esc(r.recommendation||'')}. ${esc(r.summary||'')}</div>${(r.issues||[]).length?`<ul>${r.issues.map(x=>`<li>${esc(x)}</li>`).join('')}</ul>`:''}<span class="hint">A photo can miss odors, fit and fabric thinning. Adjust the rating if you know better.</span></div>`:''}
   <div class="field"><span class="lab">Your rating · ${COND[CK.cond]}</span><div class="seg">${[1,2,3,4,5].map(n=>`<button type="button" data-ckc="${n}" aria-pressed="${CK.cond===n}"><b>${n}</b><span>${COND[n]}</span></button>`).join('')}</div></div>
   ${CK.blob&&!isEx(it)?`<label class="row hint"><input type="checkbox" id="ck-use" ${CK.usePhoto?'checked':''}> Use this photo as the item photo</label>`:''}
   <div class="row sheet-actions"><button type="button" class="btn primary" data-cksave ${CK.busy||CK.saving?'disabled':''}>${CK.saving?'Saving…':'Save check'}</button><button type="button" class="btn ghost" data-close>Cancel</button></div>`);
}
async function checkSetPhoto(blob){
  try{ const p=await prepare(blob); if(!CK) return; CK.blob=p.full; CK.med=p.med; CK.thumb=p.thumb; if(CK.preview) URL.revokeObjectURL(CK.preview); CK.preview=URL.createObjectURL(p.full); CK.res=null; CK.err=''; }
  catch(e){ if(CK) CK.err='That image could not be opened.'; }
  if(CK) drawCheck();
}
async function saveCheck(){
  const it=byId(CK.id); const patch={cond:CK.cond,lastCheck:todayISO(),wearsSinceCheck:0};
  if(CK.res) patch.ai={date:todayISO(),cond:CK.res.condition,rec:CK.res.recommendation||'',summary:String(CK.res.summary||'').slice(0,300),issues:(CK.res.issues||[]).slice(0,8).map(x=>String(x).slice(0,120))};
  const use=$('#ck-use')?.checked; let old=null;
  if(use&&CK.blob&&canWrite()&&!isEx(it)){ CK.saving=true; drawCheck(); const u=await uploadPhotoMed(CK.blob,CK.med); if(!CK){ if(u.path) removePhotoFiles(u.path); return; } /* closed while uploading */ if(u.path){ old=it.photo; patch.photo=u.path; patch.med=u.med||undefined; patch.thumb=CK.thumb; patch.box=null; if(it.cut){ removePhoto(it.cut); patch.cut=null; } } }
  const cond=CK.cond; closeSheet();
  if(await patchItem(it.id,patch)){ if(old) removePhotoFiles(old); toast(cond<=1?'Saved. It is now on the donate list.':'Check saved'); }
}

// Settings use steppers and presets instead of typed numbers; months instead of days.
const MONTH=30.42;
// Defaults from research (2026-10): a garment kept by one owner lasts about 5.3 years and 94 wears, and is worn about
// 30 times a year while under 2 years old (Laitala & Klepp 2021); UK clothing lasts 3.3 years on average (WRAP).
// So: check condition after 30 wears or 12 months; suggest donating after 2 years unworn (3 for coats and formal wear).
function settingsLoaded(){
  const st=S.settings;
  if(!st.v2){ if(st.checkEvery===25&&st.checkDays===180&&st.unusedDays===365){ st.checkEvery=30; st.checkDays=365; st.unusedDays=730; if(UID&&sb&&S.online) queueSettingsSave(); } st.v2=true; }
  setDressCode(st.work); setDept(st.dept);
}
const SETDEF={
  checkEvery:{label:'Check condition after',unit:v=>v+' wears',min:5,max:200,step:5,presets:[20,30,50,80],get:s=>s.checkEvery,set:(s,v)=>{s.checkEvery=v;}},
  checkDays:{label:'…or after',unit:v=>v+(v===1?' month':' months'),min:1,max:36,step:1,presets:[6,12,18,24],get:s=>Math.max(1,Math.round(s.checkDays/MONTH)),set:(s,v)=>{s.checkDays=Math.round(v*MONTH);}},
  washDays:{label:'Expect clothes back from the wash after',unit:v=>v+(v===1?' day':' days'),min:1,max:30,step:1,presets:[3,7,10,14],get:s=>s.washDays||7,set:(s,v)=>{s.washDays=v;}},
  unusedDays:{label:'Suggest donating clothes not worn for',unit:v=>v+' months',min:3,max:60,step:1,presets:[12,18,24,36],get:s=>Math.max(3,Math.round(s.unusedDays/MONTH)),set:(s,v)=>{s.unusedDays=Math.round(v*MONTH);}}};
function settingRow(k){
  const d=SETDEF[k], v=d.get(S.settings);
  return `<div class="setting"><span class="lab">${d.label}</span>
    <div class="stepper"><button type="button" class="stepbtn" data-step="${k}" data-d="-1" aria-label="Decrease">&minus;</button>
    <output id="out-${k}" aria-live="polite">${d.unit(v)}</output>
    <button type="button" class="stepbtn" data-step="${k}" data-d="1" aria-label="Increase">+</button></div>
    <div class="presets">${d.presets.map(p=>`<button type="button" class="chip" data-preset="${k}" data-v="${p}" aria-pressed="${p===v}">${d.unit(p)}</button>`).join('')}</div></div>`;
}
function langSelect(id){ return `<select id="${id}" class="langsel" data-notr aria-label="Language">${I18N.langs.map(([c,n])=>`<option value="${c}" ${c===I18N.lang?'selected':''}>${n}</option>`).join('')}</select>`; }
function themeGet(){ try{ return localStorage.getItem('wearcycle.theme')||'auto'; }catch(e){ return 'auto'; } }
function themeSet(t){ try{ localStorage.setItem('wearcycle.theme',t); }catch(e){}
  const r=document.documentElement; if(t==='auto') r.removeAttribute('data-theme'); else r.setAttribute('data-theme',t);
  const dark=t==='dark'||(t==='auto'&&matchMedia('(prefers-color-scheme: dark)').matches);
  document.querySelectorAll('meta[name="theme-color"]').forEach(m=>{ m.removeAttribute('media'); m.setAttribute('content',dark?'#12161e':'#f6f4f1'); }); }
function styleSummary(){ const st=styleSet(), l=learned();
  const main=st.pick.length?st.pick.map(styleName).filter(Boolean).join(', ')
    :(l.ids.length?'Auto, learned from what you wear: '+l.ids.map(k=>STYLES[k].label).join(', '):'Auto: log '+Math.max(1,5-l.days)+' more outfits to learn it, or pick one.');
  return main+(st.work.length?' · '+'Work: '+st.work.map(styleName).filter(Boolean).join(', '):''); }
// Small original flat-lay for each style card: the style's typical pieces in its usual colors and patterns.
const STYLE_ART={
  classic:[['outerwear','#1f2e57'],['top','#9bbfe5'],['bottom','#b3a477'],['shoes','#6a4a2e']],
  heritage:[['outerwear','#b07a4a'],['top','#b9322e','plaid'],['bottom','#4b6589'],['shoes','#6a4a2e']],
  minimal:[['top','#f6f6f3'],['bottom','#1c1d20'],['shoes','#f6f6f3']],
  street:[['hat','#1c1d20'],['top','#8b9097'],['bottom','#1c1d20'],['shoes','#f6f6f3']],
  sporty:[['top','#2e8987'],['bottom','#1c1d20'],['shoes','#d6742a']],
  preppy:[['top','#e29ab0'],['top','#1f2e57','stripe'],['bottom','#b3a477'],['shoes','#6a4a2e']]};
function styleArt(k){
  const look=STYLES[k]?null:looks().find(l=>l.id===k); const hex=c=>COLORS[c]?COLORS[c].hex:'#9aa3ad';
  const parts=STYLES[k]?STYLE_ART[k]:[['top',hex((look.colors||[])[0])],['bottom',hex((look.colors||[])[1]||'denim')],['shoes',hex((look.colors||[])[2]||'brown')]];
  const id='sa-'+String(k).replace(/[^a-z0-9]/gi,''), pc=(parts.find(p=>p[2])||[])[1]||'#b9322e';
  const gap=4, sz=Math.min(56,(192-(parts.length-1)*gap)/parts.length), total=parts.length*sz+(parts.length-1)*gap, x0=(200-total)/2;
  const items=parts.map(([key,c,pat],n)=>`<g transform="translate(${x0+n*(sz+gap)},${(64-sz)/2}) scale(${sz/48})"><g fill="${pat?`url(#${id}-${pat})`:c}" stroke="rgba(120,130,140,.6)" stroke-width="1.2" stroke-linejoin="round">${GLYPH[key]}</g></g>`).join('');
  return `<svg class="styleart" viewBox="0 0 200 64" aria-hidden="true"><defs>
    <pattern id="${id}-plaid" width="8" height="8" patternUnits="userSpaceOnUse"><rect width="8" height="8" fill="${pc}"/><path d="M0 2h8M2 0v8" stroke="#1c1d20" stroke-width="2" opacity=".75"/></pattern>
    <pattern id="${id}-stripe" width="6" height="6" patternUnits="userSpaceOnUse"><rect width="6" height="6" fill="#f6f6f3"/><rect width="6" height="3" fill="${pc}"/></pattern></defs>${items}</svg>`;
}
function styleCount(k){ return allItems().filter(i=>isActive(i)&&['top','bottom','onepiece','outerwear','shoes'].includes(i.cat)&&(STYLES[k]?pieceStyles(i).includes(k):WardrobeLogic.lookMatch(i,looks().find(l=>l.id===k)||{}))).length; }
function openStyles(){
  const st=styleSet(); const l=learned();
  const card=(k,label,desc,extra)=>`<button class="stylecard" data-style-tog="${esc(k)}" aria-pressed="${st.pick.includes(k)}">${styleArt(k)}<b ${extra?'data-notr':''}>${esc(label)}</b><span ${extra?'data-notr':''}>${esc(desc)}</span><em>${styleCount(k)===1?'You own 1 piece':'You own '+styleCount(k)+' pieces'}</em>${extra||''}</button>`;
  openSheet(sheetHead('Your style')+`
   <p class="hint">Pick any styles you like. Outfits for work and going out favor pieces in these styles, and the Shop tab shows what would build them. The fewer you pick, the more they shape the ranking. With none picked, Wearcycle learns from what you wear${l.ids.length?' (now: '+esc(l.ids.map(k=>STYLES[k].label).join(', '))+')':''}.</p>
   <div class="stylegrid">${STYLE_IDS.map(k=>card(k,STYLES[k].label,styleDesc(k))).join('')}
   ${looks().map(x=>card(x.id,x.label,(x.summary||'')+(x.pieces&&x.pieces.length?' · '+x.pieces.join(', '):''),`<span class="lookdel" role="button" data-look-del="${esc(x.id)}">Remove</span>`)).join('')}</div>
   <button class="btn" data-act="inspo">Inspiration from a photo</button>
   <p class="hint">Use a photo of an outfit you like: yours, a colleague's or one from Instagram or a store. AI describes only the clothes and saves that description as a style. The photo itself is not kept.</p>
   <div class="field"><span class="lab">For work</span><div class="chips" style="flex-wrap:wrap">${[['','Same as above'],...STYLE_IDS.map(k=>[k,STYLES[k].label]),...looks().map(x=>[x.id,x.label])].map(([k,lb])=>`<button class="chip" data-style-work="${esc(k)}" aria-pressed="${k?st.work.includes(k):!st.work.length}" ${looks().some(x=>x.id===k)?'data-notr':''}>${esc(lb)}</button>`).join('')}</div>
   <p class="hint">Pick one or more, or keep it the same as above. Your work dress code still decides which pieces count for Work.</p></div>`);
}
// Inspiration from a photo (v1.58.3, owner 2026-10-28): take or choose a photo of an outfit; Claude describes only the
// clothes; the person sees what they own and what is missing, then saves it as a new style or merges it into one of
// their photo styles. The photo is not kept.
let INSPO=null;
function openInspo(){
  openSheet(sheetHead('Inspiration from a photo')+`<p class="hint">Use a photo of an outfit you like: yours, a colleague's or one from Instagram or a store. AI describes only the clothes and saves that description as a style. The photo itself is not kept.</p>
   <div class="inspobtns"><button class="btn primary" data-act="inspoCam">Take a photo</button><button class="btn" data-act="inspoPick">Choose a photo</button></div>`); }
async function inspoFrom(src){
  if(!canWrite()){ toast('You are offline. This needs a connection.'); return; }
  closeSheet(); const [f]=src==='cam'?await openCamera('look'):await pickFiles(false); if(!f) return;
  job('Reading the look…',40);
  try{ const r=await callClaude('look',{image:await blobToBase64(await shrink(f,1024))}); job('');
    if(!r||r.error||!Array.isArray(r.pieces)){ toast(r&&r.error?String(r.error):'No clothes found in that photo.',5000); return; }
    INSPO={look:{label:String(r.name||'My look').slice(0,40),base:(r.styles||[]).filter(x=>STYLES[x]).slice(0,3),pieces:r.pieces.map(String).slice(0,10),colors:(r.colors||[]).filter(c=>COLORS[c]).slice(0,5),summary:String(r.summary||'').slice(0,160)},saved:null};
    openInspoResult();
  }catch(e){ job(''); toast(aiMsg(e),6000); }
}
function openInspoResult(){
  const L=INSPO.look, ess=essentials(L,allItems()), have=ess.filter(e=>e.have), miss=ess.filter(e=>!e.have);
  const sv=new Set((S.settings.savedIdeas||[]).map(x=>String(x.item).toLowerCase()));
  const pairs=have.slice(0,3).map(e=>e.have.name);
  const done=INSPO.saved&&looks().find(l=>l.id===INSPO.saved);
  openSheet(sheetHead('Inspiration from a photo')+`<div class="inspo">
   <div class="inspo-h"><b data-notr>${esc(L.label)}</b>${L.summary?`<span data-notr>${esc(L.summary)}</span>`:''}
    <div class="inspo-c">${L.colors.map(c=>`<span class="cdot"><i style="background:${COLORS[c].hex}"></i><span>${esc(colorName(c))}</span></span>`).join('')}</div>
    ${L.base.length?`<span class="hint"><span>Close to</span> ${L.base.map(b=>`<span>${STYLES[b].label}</span>`).join(', ')}</span>`:''}</div>
   <h4>In your closet <span class="n">${have.length}</span></h4>
   ${have.length?`<div class="inspo-l">${have.map(e=>`<div class="inspo-r"><i>${smallPic(e.have)}</i><span><span data-notr>${esc(e.label)}</span> → <b data-notr>${esc(e.have.name)}</b></span></div>`).join('')}</div>`:'<p class="hint">Nothing in your closet matches yet.</p>'}
   <h4>To complete it <span class="n">${miss.length}</span></h4>
   ${miss.length?`<div class="inspo-l">${miss.map((e,k)=>{ const on=sv.has(String(e.label).toLowerCase()); return `<div class="inspo-r"><span class="t" data-notr>${esc(e.label)}</span><a class="btn sm ghost" href="${shopUrl(shopQ(e.label))}" target="_blank" rel="noopener">${shopBtn()}</a><button type="button" class="btn sm" data-inspo-wish="${k}" aria-pressed="${on}">${on?'On your wish list':'Add to wish list'}</button></div>`; }).join('')}</div>`:'<p class="hint">You own every piece of this look.</p>'}
   ${done?`<div class="inspo-done" role="status"><b data-notr>${esc(I18N.t('Saved {a}.',{a:done.label}))}</b><div class="row"><button class="btn primary" data-act="inspoSee">See outfits in this style</button><button class="btn" data-close>Close</button></div></div>`
   :`<div class="inspo-acts"><button class="btn primary" data-act="inspoNew">Save as a new style</button>
     ${looks().length?`<div class="inspo-merge"><label for="inspo-into">Update a style</label><div class="row"><select id="inspo-into">${looks().map(l=>`<option value="${esc(l.id)}" data-notr>${esc(l.label)}</option>`).join('')}</select><button class="btn" data-act="inspoMerge">Update</button></div></div>`:''}
     <button class="btn ghost" data-act="inspoDiscard">Discard</button></div>`}</div>`);
  INSPO.miss=miss.map(e=>e.label); INSPO.pairs=pairs; setTimeout(hydrateCuts,0);
}
function inspoWish(k){ const label=INSPO&&INSPO.miss[k]; if(!label) return; const sv=S.settings.savedIdeas||[]; const i=sv.findIndex(x=>String(x.item).toLowerCase()===String(label).toLowerCase());
  S.settings.savedIdeas=i>=0?sv.filter((_,j)=>j!==i):[{id:Date.now().toString(36)+Math.random().toString(36).slice(2,6),item:label,color:'',occasion:'',pairsWith:INSPO.pairs||[],why:'',at:new Date().toISOString()}].concat(sv).slice(0,40);
  saveCache(); queueSettingsSave(); const b=document.querySelector(`[data-inspo-wish="${k}"]`); if(b){ const on=i<0; b.setAttribute('aria-pressed',String(on)); b.textContent=I18N.tr(on?'On your wish list':'Add to wish list'); } }
// Merge: pieces and colors both styles share first, then the new and the old in turn (10 pieces, 5 colors at most).
function mergeList(oldL,newL,cap){ const low=x=>String(x).toLowerCase(), o=oldL||[], n=newL||[], both=n.filter(x=>o.some(y=>low(y)===low(x)));
  const a=n.filter(x=>!both.includes(x)), b=o.filter(x=>!both.some(y=>low(y)===low(x))), out=[...both]; for(let i=0;out.length<cap&&(i<a.length||i<b.length);i++){ if(i<a.length) out.push(a[i]); if(out.length<cap&&i<b.length) out.push(b[i]); } return out.slice(0,cap); }
function inspoSave(intoId){ if(!INSPO) return; const L=INSPO.look; let look;
  if(intoId){ look=looks().find(l=>l.id===intoId); if(!look) return;
    look.pieces=mergeList(look.pieces,L.pieces,10); look.colors=mergeList(look.colors,L.colors,5); look.base=mergeList(look.base,L.base,3); }
  else { look=Object.assign({id:'look-'+uuid().slice(0,8)},L); looks().push(look); }
  const st=styleSet(); if(!st.pick.includes(look.id)) st.pick.push(look.id);
  saveCache(); queueSettingsSave(); S.fitKey=''; INSPO.saved=look.id; renderAll(); openInspoResult(); $('#sheetRoot [data-act="inspoSee"]')?.focus(); }
function inspoSee(){ const id=INSPO&&INSPO.saved; INSPO=null; closeSheet(); if(!id) return; const st=styleSet();
  if(!STYLE_OCC.includes(S.occ)||(S.occ==='work'&&st.work.length&&!st.work.includes(id))){ S.occ='out'; S.theme=undefined; }
  S.sel=0; S.seed=0; setStyleToday(id); goTab('outfits'); window.scrollTo(0,0); }
async function scanStyles(){
  if(S.busy) return; if(!canWrite()){ toast('You are offline.'); return; }
  const list=[...S.items.values()].filter(i=>isActive(i)&&i.photo&&!Array.isArray(i.styles));
  if(!list.length){ toast('Every piece with a photo has its type and styles.'); return; }
  closeSheet(); S.busy=true; let n=0;
  for(const it of list){ job('Recognizing pieces '+(n+1)+' of '+list.length,n/list.length*100);
    try{ const blob=await photoBlob(it.photo); const r=await callClaude('style',{image:await blobToBase64(await shrink(blob,768))});
      if(r&&!r.error){ const p={}; applyStyleFields(p,r); if(typeof r.graphic==='boolean'&&typeof it.graphic!=='boolean') p.graphic=r.graphic; if(!p.styles) p.styles=[]; await patchItem(it.id,p); } n++; }
    catch(e){ S.busy=false; job(''); toast(aiMsg(e),6000); return; } }
  S.busy=false; job(''); S.fitKey=''; renderAll(); toast('Recognized '+n+' pieces.',5000);
}
function applyStyleFields(it,r){
  if(r.kind) it.kind=String(r.kind).slice(0,40);
  if(['solid','check','stripe','print','graphic','other'].includes(r.pattern)) it.pattern=r.pattern;
  if(r.material) it.material=String(r.material).slice(0,20);
  if(Array.isArray(r.styles)){ const v=r.styles.filter(x=>STYLES[x]).slice(0,3); if(v.length) it.styles=v; }
}
// Settings index (Phase 12, from 1100px wide): one button per group, the group in view marked aria-current.
const SET_GROUPS=[['sg-lang','Language'],['sg-appearance','Appearance'],['sg-style','Style'],['sg-weather','Weather'],['sg-photos','Photos'],['sg-holidays','Holidays'],['sg-dress','Work dress code'],['sg-laundry','Laundry'],['sg-reminders','Reminders'],['sg-help','Help'],['sg-privacy','Privacy and your data']];
const CHEV_ICON='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 6 6 6-6 6"/></svg>';
function setIndex(){ const sh=$('#sheetRoot .sheet.settings'); if(!sh) return; const idx=sh.querySelector('.setidx'); if(!idx) return; // tracked at every width, so widening the window with Settings open shows a current index
  const mark=()=>{ const top=sh.getBoundingClientRect().top+90; let cur=SET_GROUPS[0][0]; for(const [k] of SET_GROUPS){ const el=sh.querySelector('#'+k); if(el&&el.getBoundingClientRect().top<=top) cur=k; }
    if(sh.scrollTop+sh.clientHeight>=sh.scrollHeight-2) cur=SET_GROUPS[SET_GROUPS.length-1][0];
    idx.querySelectorAll('button').forEach(b=>{ if(b.dataset.sjump===cur) b.setAttribute('aria-current','true'); else b.removeAttribute('aria-current'); }); };
  sh.addEventListener('scroll',mark,{passive:true}); mark(); }
function setJump(k,keys){ const sh=$('#sheetRoot .sheet.settings'), el=sh&&sh.querySelector('#'+k); if(!el) return; // keys: activated from the keyboard, so no animation
  const y=k==='sg-lang'?0:sh.scrollTop+el.getBoundingClientRect().top-sh.getBoundingClientRect().top-16;
  sh.scrollTo({top:y,behavior:keys||matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth'});
  const f=k==='sg-lang'?sh.querySelector('#langSel'):el.nextElementSibling&&el.nextElementSibling.querySelector('button,input,select,a[href]'); if(f) try{ f.focus({preventScroll:true}); }catch(e){} }
function openSettings(){
  openSheet(sheetHead('Settings')+`
   <p class="hint" id="set-status">Changes save automatically.</p>
   <div class="setwrap"><nav class="setidx" aria-label="Settings">${SET_GROUPS.map(([k,l])=>`<button type="button" data-sjump="${k}">${l}</button>`).join('')}</nav><div class="setbody">
   <div class="panel" id="sg-lang"><div class="li langrow"><span class="lgl" aria-hidden="true">${GLOBE_ICON}</span><div class="txt"><b>Language</b><span>Item names you typed stay as they are.</span></div><div class="acts">${langSelect('langSel')}</div></div></div>
   <div class="panel"><div class="li acct"><div class="txt"><b>${esc(EMAIL||'Signed in')}</b><span>Your closet syncs privately to your account.</span></div><div class="acts"><button class="btn sm" data-act="chpass">Change password</button><button class="btn sm" data-act="signout">Sign out</button></div></div>
   ${S.installEvt?'<div class="li"><div class="txt"><b>Install on this device</b><span>Adds Wearcycle to your home screen.</span></div><div class="acts"><button class="btn sm primary" data-act="install">Install</button></div></div>':''}</div>
   <h3 id="sg-appearance">Appearance</h3>
   <div class="panel"><div class="li"><div class="txt"><b>Light or dark</b><span>Auto follows your phone's setting.</span>
     <div class="chips" style="margin-top:8px">${[['auto','Auto'],['light','Light mode'],['dark','Dark mode']].map(([k,l])=>`<button type="button" class="chip" data-theme-set="${k}" aria-pressed="${themeGet()===k}">${l}</button>`).join('')}</div></div></div>
</div>
   <h3 id="sg-style">Style</h3>
   <div class="panel"><div class="li"><div class="txt"><b>Shopping department</b><span>${DEPT_HINT} Any: searches cover both; style lists use menswear pieces.</span>${deptChips()}</div></div>
   <button class="li lirow" data-act="styles"><div class="txt"><b>Your style</b><span>${esc(styleSummary())}</span></div><span class="chev" aria-hidden="true">${CHEV_ICON}</span></button>
   <div class="li"><div class="txt"><b>Recognize piece types</b><span>${(()=>{const n=[...S.items.values()].filter(i=>isActive(i)&&i.photo&&!Array.isArray(i.styles)).length;return n?'The app looks at '+n+' piece'+(n===1?'':'s')+' once to note the type, pattern, fabric and styles (one small request each). New photos get this when they are read.':'Every piece with a photo has its type and styles.';})()}</span></div><div class="acts"><button class="btn sm" data-act="scanStyles">Check</button></div></div></div>
   <div class="panel"><div class="li"><div class="txt"><b>Palette: ${esc(palNow().label)}</b><span>${esc(palDesc(palNow()))}</span></div><div class="acts"><button class="btn sm" data-act="palettes">Change</button></div></div></div>
   <h3 id="sg-weather">Weather</h3>
   <div class="panel"><div class="li"><div class="txt"><b>${wxOn()?esc(wxSet().label||'Your location'):'Off'}</b><span>${wxOn()?'Outfits follow today\u2019s forecast.':'Outfits ignore the weather.'}</span></div><div class="acts"><button class="btn sm" data-wx="edit">${wxOn()?'Change':'Set up'}</button></div></div></div>
   <h3 id="sg-photos">Photos</h3>
   <div class="panel"><div class="li"><div class="txt"><b>Crop photos to the clothes</b><span>${(()=>{const n=[...S.items.values()].filter(i=>isActive(i)&&i.photo&&!i.box).length;return n?n+(n===1?' photo shows':' photos show')+' the background. The app finds each piece and crops around it (one small request per photo).':'All photos are cropped. New photos are cropped when they are read.';})()}</span></div><div class="acts"><button class="btn sm" data-act="cropAll">Crop</button></div></div>
   <div class="li"><div class="txt"><b>Flat-lay cut-outs</b><span>${(()=>{const n=[...S.items.values()].filter(needsCut).length;return n?n+' piece'+(n===1?'':'s')+' without a cut-out. Made on this phone (no AI cost); the first time downloads about 100 MB, then about 20 to 60 seconds per piece.':'Every piece with a photo has a cut-out.';})()}</span></div><div class="acts"><button class="btn sm" data-act="cutAll" ${CUT.busy?'disabled':''}>Make</button></div></div>
   <label class="li"><div class="txt"><b>Enhance how photos look</b><span>Brighter, clearer photos on screen, with each piece's brightness matched to its main color. Your saved photos are not changed.</span></div><input type="checkbox" id="enhanceT" ${enhanceOn()?'checked':''}></label>
   <label class="li"><div class="txt"><b>Make cut-outs automatically</b><span>Right after you add or re-photograph clothes.</span></div><input type="checkbox" id="autoCutT" ${S.settings.autoCut===false?'':'checked'}></label></div>
   <h3 id="sg-holidays">Holidays</h3>
   <div class="panel"><div class="li"><div class="txt"><b>Themed outfits</b><span>Two weeks before each holiday you keep on, the Outfits screen suggests looks in its colors.</span>
     <div class="chips" style="flex-wrap:wrap;margin-top:8px">${Object.entries(HOLIDAYS).filter(([k,h])=>!h.region||h.region===region()).map(([k,h])=>`<button type="button" class="chip" data-hol-tog="${k}" aria-pressed="${!holidaysOff().includes(k)}">${h.label}</button>`).join('')}</div></div></div>
   <label class="li"><div class="txt"><b>Holiday look</b><span>A few days before each holiday you keep on, the app shows a small greeting and its icon on the logo.</span></div><input type="checkbox" id="holiLookT" ${S.settings.holidayLook===false?'':'checked'}></label></div>
   <h3 id="sg-dress">Work dress code</h3>
   <div class="panel dresspanel"><div class="li" style="flex-direction:column;align-items:stretch;gap:10px">
     <div class="chips" style="flex-wrap:wrap">${Object.entries(DRESS_CODES).map(([k,d])=>`<button class="chip" data-wcode="${k}" aria-pressed="${((S.settings.work||{}).code||'casual')===k}">${esc(d.label)}</button>`).join('')}</div>
     <span class="hint">${esc(DRESS_CODES[(S.settings.work||{}).code||'casual'].desc)} Pieces are sorted into Work automatically from these rules.</span>
     ${[['tees','T-shirts allowed'],['hoodies','Hoodies allowed'],['shorts','Shorts allowed'],['graphics','Big logos, text or prints allowed']].map(([k,l])=>`<label class="row"><input type="checkbox" data-wflag="${k}" ${(Object.assign({},DRESS_CODES[(S.settings.work||{}).code||'casual'],S.settings.work||{}))[k]?'checked':''}> ${l}</label>`).join('')}
   </div>
   <div class="li"><div class="txt"><b>Find logos and prints</b><span>${(()=>{const n=[...S.items.values()].filter(i=>isActive(i)&&i.photo&&['top','outerwear','onepiece'].includes(i.cat)&&typeof i.graphic!=='boolean').length;return n?'The app looks at '+n+(n===1?' top or jacket':' tops and jackets')+' once (one small request each). New photos are checked when they are read.':'All tops and jackets are checked.';})()}</span></div><div class="acts"><button class="btn sm" data-act="scanGraphics">Check</button></div></div></div>
   <h3 id="sg-laundry">Laundry</h3>
   <div class="panel"><label class="li"><div class="txt"><b>Track what's in the wash</b><span>Pieces go to the wash after their set number of wears and leave suggestions until you mark them clean.</span></div><input type="checkbox" id="laundryT" ${laundryOn()?'checked':''}></label>
    <label class="li"><div class="txt"><b>Put them back automatically</b><span>Off: Wearcycle asks on the Outfits screen. On: pieces return to suggestions after the days below, even if you have not washed them yet.</span></div><input type="checkbox" id="washAutoT" ${S.settings.washAuto?'checked':''}></label>
   ${settingRow('washDays')}</div>
   <h3 id="sg-reminders">Reminders</h3>
   <div class="panel">${settingRow('checkEvery')}${settingRow('checkDays')}${settingRow('unusedDays')}</div>
   <h3 id="sg-help">Help</h3>
   <div class="panel"><button class="li lirow" data-act="help"><div class="txt"><b>How Wearcycle decides</b><span>The rules behind outfits, weather, socks, belts, palettes and donations.</span></div><span class="chev" aria-hidden="true">${CHEV_ICON}</span></button>
   <a class="li lirow" href="${pageUrl('whats-new.html')}" target="_blank" rel="noopener" data-wn><div class="txt"><b>What's new</b><span>Changes to the app, newest first.</span></div><span class="chev" aria-hidden="true">${CHEV_ICON}</span></a></div>
   <h3 id="sg-privacy">Privacy and your data</h3>
   <div class="panel"><a class="li lirow" href="${pageUrl('privacy.html')}" target="_blank" rel="noopener"><div class="txt"><b>Privacy notice</b><span>What is stored, where, who processes it, and your rights.</span></div><span class="chev" aria-hidden="true">${CHEV_ICON}</span></a>
   <label class="li"><div class="txt"><b>AI features</b><span>An AI service (Claude by Anthropic) reads the photos you add, checks condition and suggests what to buy. Those photos, or a text list of your clothes, go to Anthropic in the United States, which deletes them within 30 days and does not train on them. Off: you set each piece's category, colors and occasions yourself (Wearcycle guesses the color on your phone). Outfits are only as good as those details.</span></div><input type="checkbox" id="claudeT" ${claudeOn()?'checked':''}></label>
   <button class="li lirow" data-act="export"><div class="txt"><b>Download my data</b><span>Your clothes, outfit log and settings as a file, plus your photos, in one .zip.</span></div><span class="chev" aria-hidden="true">${CHEV_ICON}</span></button>
   <button class="li lirow" data-act="wipe"><div class="txt"><b style="color:var(--bad)">Delete my data and account</b><span>Removes your clothes, photos, outfit log and settings from the server, and closes your account.</span></div><span class="chev" aria-hidden="true">${CHEV_ICON}</span></button></div>
   <div class="row">${FIXED_SERVER?'':'<button class="linkbtn" data-act="server" style="margin:0">Server settings</button>'}<span class="spacer"></span><span class="hint">Version ${APP_VERSION}</span></div></div></div>`,'settings');
  setIndex();
}
function openHelp(){ openSheet(sheetHead('How Wearcycle decides')+`<div class="rules helpdoc">    <p><b>Outfit score.</b> +2 for an all-neutral palette or neutrals plus one accent color, +1 for two analogous or complementary accents, -2 or -3 for accents that compete. +1 when all pieces sit within one dress level, minus a point for each extra level apart. Up to +1.5 for pieces that have rested two weeks, -1 if something was worn yesterday (shoes worn today or yesterday: -3, so they get a day to dry out, as the NHS advises; the list also spreads your other pairs across the picks), -2 if the same top and bottom were worn together this week.</p>
    <p><b>Weather.</b> Uses the feels-like temperature from now until 9 pm, shifted by your "I usually feel" choice. Below 10° shorts are not suggested, except for Sport. Light bottoms lose 2 points below 12° (3 below 5°) and 1 below 16°. Below 5° an outfit without an outer layer loses 2; a warm layer earns +1. Below 0° a fleece, softshell, overshirt, vest or zip hoodie alone loses 2 (wind goes through it); worn under a coat or shell it earns +1.5, and a coat over a layer loses 2 above 5°. Above 24° each warm piece loses 2 and an all-light outfit earns +1. With 50%+ rain or snow, a waterproof layer earns +1, open shoes lose 1.5, shoes made for rain or snow earn +1, and dress shoes and other delicate shoes lose 4, or 2.5 for Formal (smooth soles slip on wet ground and the leather stains). Sneakers or boots worn for the rain do not count as a dress-level clash. Tick "Made for rain or snow" on shoes with grippy rubber soles to keep them in play. Hats are added only when it feels 8° or colder, when it snows, in the rain (a rain hat or a cap, never a beanie) or above 25°; gloves only at 8° or colder and scarves at 10° or colder. In Auto, an outer layer is added below 15° or when it is wet. These thresholds are practical rules of thumb, not standards.</p>
    <p><b>Layered look.</b> Shirts that can be worn open (button-ups, flannels, overshirts, cardigans) are also suggested over a t-shirt, using the t-shirt that scores best. Worn open, the shirt counts as casual (dress level 2 at most) and the t-shirt is left out of the dress-level check. With weather on, the t-shirt adds +0.5 below 16° and costs 1 point above 24°. An open shirt is not layered under a blazer or suit jacket (three layers): that costs 3 points. Only light pieces go underneath (t-shirts, tanks, short-sleeve henleys); long-sleeve or thick tops are left out, and dress shirts are not worn open. Under a jacket, the open shirt and the layer beneath it must both be light; a flannel or a long-sleeve top doubled up costs 3 points. Which items count is guessed from their names; change it in each item's editor.</p>
    <p>Hoodies, sweatshirts and sweaters always get the best-matching t-shirt underneath when you have one. Change it per piece with \u201cWorn over a t-shirt\u201d in its More details.</p>
    <p><b>Belts.</b> Jeans, chinos, trousers and casual shorts always get a belt if you own one, even one not tagged for the occasion; joggers and athletic wear don't. With leather dress shoes the belt should match them (black with black, brown with brown) and a casual belt is flagged; with sneakers any belt that keeps the colors in harmony. If your only belt doesn't fit the rule it is still shown, with a warning. Change whether a bottom takes a belt in its editor.</p>
    <p><b>Socks.</b> One pair is suggested whenever the outfit has closed shoes. For work and going out: socks the color of the trousers first (it lengthens the leg line), then a shade darker than pale trousers, then socks matching the shoes; white socks with dress shoes are avoided. For casual days, any socks that keep the colors in harmony. Socks don't change an outfit's rank; tap them to swap.</p>
    <p><b>Style palette.</b> Optional. When set, an outfit whose main pieces all use palette colors gets +1, and each piece outside it -0.5. Palettes: muted classics, earth tones, monochrome, navy and white, or a custom set of colors you pick. A custom palette applies to every option, not only the first.</p>
    <p><b>Custom colors.</b> A piece can keep its exact shade: tap + after its colors, then use the color picker or tap the fabric in its photo. Your shade is shown wherever the piece is drawn; the outfit rules count it as the nearest of the 19 named colors.</p>
    <p><b>Colors that suit you.</b> Optional, from Style palette. You try each color under your chin in a selfie that stays on your device and is never saved; only the colors you keep are saved. When every piece near your face (top, the shirt under, outerwear, one-piece, hat, scarf) is in your colors: +0.75; each one outside: -0.25. Trousers and shoes never count. The order you see the colors in comes from your photo (the white paper corrects the light) and is only a starting point.</p>
    <p><b>Match label.</b> Excellent (score 4+), Great (3+), Good (2+), Fair (0.5+), Weak. Each warning, shown with a red dot, lowers the label one step. Options are listed from highest score down.</p>
    <p><b>Work dress code.</b> Casual: t-shirts, hoodies, jeans and casual jackets (dress levels 2 to 3), no shorts, no big logos. Business casual: shirts, polos, knits and chinos (levels 3 to 4), no t-shirts or hoodies. Suits: levels 4 to 5, and a jacket is added automatically. Each rule can be switched in Settings, and any piece can be overridden in its editor. Formal (interviews, weddings, graduations) takes pieces at level 4 or above and always adds a jacket.</p>
    <p><b>Reminders.</b> A garment kept by one owner lasts about 5.3 years and 94 wears, and is worn about 30 times a year while under 2 years old (Laitala and Klepp, Oslo Metropolitan University, 2021); UK clothing lasts 3.3 years on average (WRAP). So condition is checked after 30 wears or 12 months, and donating is suggested after 2 years unworn, 3 years for coats and formal wear, which can sit out a whole season or wait for the next wedding.</p>
    <p><b>Laundry.</b> Each wear counts toward a piece's wash point; when it is reached the piece goes to the wash and leaves suggestions until you mark it clean. Defaults follow laundry experts quoted by Reviewed and Scripps/KSHB: t-shirts, tank tops and socks after every wear; other shirts after 2; sweaters and knits after 5; jeans after 5; smart trousers after 4; shorts and joggers after 2. Anything worn for Sport goes straight to the wash. Jackets, shoes and accessories never go on their own. Change any piece in its More details. Wearcycle cannot tell when you do laundry, so after 7 days (a weekly wash; change it in Settings) the Outfits screen asks whether the wash is done. Returning pieces automatically is optional and off by default, because a wrong guess would suggest clothes that are still dirty.</p>
    <p><b>Neutrals.</b> Black, white, grey, navy, beige, khaki, brown, denim and olive pair with anything. This follows common menswear color guidance; it is a convention, not a law.</p>
    <p><b>Repairs.</b> Mark a piece \u201cNeeds repair\u201d in its More details and note what to fix. Until it is fixed it is suggested only for sport, home and chores, unless you say it is fine anywhere. The Care tab lists it with a link to tailors (or cobblers for shoes, belts and bags, watch repair for watches) near you. Repair pays off: wearing clothes nine months longer cuts their carbon, water and waste footprints by about 20 to 30% each (WRAP, 2015).</p>
    <p><b>Styles.</b> A style is a consistent set of piece types, fabrics and patterns: Classic, Heritage, Minimal, Street, Sporty and Preppy (common menswear conventions, not rules). Each piece's styles come from the AI's photo reading or, until then, from its name. For work and going out, an outfit gets up to +1.5 when all its main pieces fit your style and -0.5 when none do; with no style picked, Wearcycle learns it from what you logged (5+ outfits in 120 days) at half weight. Mixing street or sporty pieces with classic or preppy ones costs 1 point and shows a note. Looks added from a photo keep only the AI's description of the clothes, never the photo.</p>
    <p><b>Where to donate.</b> The Donate list links to a Google Maps search for clothing drop-offs near your weather place, or near you. Worn-out pieces are worth taking too: Value Village pays charities for textiles even when damaged, and those become insulation, matting or underlay (CBC News, 2017).</p>
    <p><b>Condition bars.</b> Work and going out need 4/5, sport and home 3/5, chores 2/5. A casual garment that drops to 3/5 or 2/5 moves to home and chores automatically. 1/5 goes to the donate list.</p>
    <p><b>Shopping targets.</b> Work: 5 tops (one per weekday), 3 bottoms, 3 pairs of shoes. Going out: 3, 2, 2. Sport and home: 3, 2, 1. Chores: 2, 1, 1. Shoes need a day to air out between wears, so a pair worn on more than half of the last 30 days asks for one more pair. Colors are ranked by how many good combinations a new piece would create with what you own.</p>
</div>`); }
function changeSetting(k,v){
  const d=SETDEF[k]; v=Math.max(d.min,Math.min(d.max,v));
  d.set(S.settings,v);
  const out=$('#out-'+k); if(out) out.textContent=d.unit(v);
  document.querySelectorAll(`[data-preset="${k}"]`).forEach(b=>b.setAttribute('aria-pressed',String(+b.dataset.v===v)));
  saveCache(); renderAll(); queueSettingsSave();
}
let setTimer=null;
function queueSettingsSave(){
  if(S.demo) return; // the example closet saves nothing
  const st=$('#set-status'); if(st) st.textContent='Saving…';
  clearTimeout(setTimer);
  setTimer=setTimeout(async()=>{
    const st2=$('#set-status');
    if(!canWrite()){ if(st2) st2.textContent='Offline: changes will not be saved until you reconnect.'; return; }
    const {error}=await sb.from('settings').upsert({user_id:UID,body:S.settings});
    if(st2) st2.textContent=error?'Could not save: '+error.message:'Saved.';
  },600);
}

/* ---------- delete my data ---------- */
function openWipe(){
  openSheet(sheetHead('Delete my data')+`<p>This permanently deletes your ${S.items.size} pieces, their photos and cut-outs, your outfit log and settings. It cannot be undone. To keep a copy, use Download my data first.</p>
   <label class="row" style="margin:0 0 12px"><input type="checkbox" id="wipe-acct" checked> Also close my account (your email and password are deleted)</label>
   <div class="field"><label for="wipe-t">Type DELETE to confirm</label><input type="text" id="wipe-t" autocomplete="off"></div><p class="err" id="wipe-err"></p>
   <div class="row sheet-actions"><button class="btn danger" id="wipe-go">Delete everything</button><button class="btn ghost" data-close>Cancel</button></div>`);
  $('#wipe-go').onclick=async()=>{ if($('#wipe-t').value.trim()!=='DELETE'){ $('#wipe-err').textContent='Type DELETE in capitals.'; return; }
    if(!canWrite()){ $('#wipe-err').textContent='You are offline.'; return; }
    $('#wipe-go').disabled=true; $('#wipe-err').textContent='Deleting…';
    const paths=[...S.items.values()].flatMap(i=>[i.photo,i.cut]).filter(Boolean);
    for(let k=0;k<paths.length;k+=100) await sb.storage.from('photos').remove(paths.slice(k,k+100));
    const r=await Promise.all([sb.from('items').delete().eq('user_id',UID),sb.from('wears').delete().eq('user_id',UID),sb.from('settings').delete().eq('user_id',UID)]);
    const err=r.find(x=>x.error); if(err){ $('#wipe-err').textContent='Could not finish: '+err.error.message; $('#wipe-go').disabled=false; return; }
    try{ await caches.delete('wearcycle-cutouts'); }catch(e){}
    let closed=false;
    if($('#wipe-acct').checked){ $('#wipe-err').textContent='Closing your account…';
      try{ const {data,error}=await sb.functions.invoke('claude',{body:{task:'delete_account'}}); closed=!error&&data&&data.result&&data.result.deleted; }catch(e){} }
    LS.del(cacheKey()); try{ localStorage.removeItem('wearcycle.consent'); }catch(e){}
    if($('#wipe-acct').checked&&!closed){ $('#wipe-err').textContent='Your data is deleted, but the account could not be closed automatically. Email wearcycle.app@gmail.com from your account address and it will be closed.'; $('#wipe-go').hidden=true; return; }
    closeSheet(); await sb.auth.signOut().catch(()=>{}); if(closed) toast('Your data and account are deleted.',5000); };
}

/* ---------- privacy: consent record and data download ----------
   PIPEDA asks for meaningful consent that names what is collected, who it is shared with (Supabase, Anthropic),
   and that it may be processed outside Canada. Consent is recorded once per notice version in settings. */
function privacyCheck(){
  const c=S.settings.consent; if(c&&c.v===PRIVACY_V) return;
  let at=null; try{ at=localStorage.getItem('wearcycle.consent'); }catch(e){}
  if(at){ S.settings.consent={v:PRIVACY_V,at,how:'sign-up'}; saveCache(); queueSettingsSave(); return; }
  if($('#sheetRoot').innerHTML) return; // ask on a later open rather than over another screen
  openSheet(sheetHead('Your data and privacy')+`<ul class="plist">
    <li>Your clothes, photos, outfit log and settings are kept in your private Wearcycle account, hosted by Supabase. Only you can read them.</li>
    <li>When an AI service (Claude by Anthropic) reads a photo, checks condition or suggests what to buy, the photo or a text list of your clothes goes to Anthropic in the United States. Anthropic deletes it within 30 days and does not train on it.</li>
    <li>Data processed in another country can be accessed by that country's courts and authorities under its laws.</li>
    <li>You can download or delete everything, or turn AI features off, at any time in Settings.</li></ul>
   <p class="hint"><a href="${pageUrl('privacy.html')}" target="_blank" rel="noopener">Read the full privacy notice</a></p>
   <p class="hint">Without AI features, you set each piece's category, colors and occasions yourself, about 20 seconds per piece. Outfits are only as good as those details.</p>
   <div class="row sheet-actions" style="flex-direction:column;align-items:stretch"><button class="btn primary" data-act="privacyOk">I agree</button><button class="btn" data-act="privacyNoClaude">Agree, but turn AI features off</button></div>`);
}
function privacyAgree(claude){ S.settings.consent={v:PRIVACY_V,at:new Date().toISOString(),how:'notice'}; if(!claude) S.settings.claude=false;
  saveCache(); queueSettingsSave(); closeSheet(); toast(claude?'Thanks. You can change this in Settings.':'AI features are off. When you add clothes, you will set their category, colors and occasions. Turn them on any time in Settings.',6000); }

// A plain .zip (stored, not compressed: photos are already JPEG/PNG) so no library is needed.
const CRC_T=(()=>{ const t=new Uint32Array(256); for(let n=0;n<256;n++){ let c=n; for(let k=0;k<8;k++) c=c&1?0xEDB88320^(c>>>1):c>>>1; t[n]=c>>>0; } return t; })();
function crc32(u8){ let c=0xFFFFFFFF; for(let i=0;i<u8.length;i++) c=CRC_T[(c^u8[i])&255]^(c>>>8); return (c^0xFFFFFFFF)>>>0; }
function makeZip(files){ // files: [{name, data:Uint8Array}]
  const enc=new TextEncoder(), parts=[], central=[]; let off=0;
  const d=new Date(), dt=((d.getHours()<<11)|(d.getMinutes()<<5)|(d.getSeconds()>>1)), dd=(((d.getFullYear()-1980)<<9)|((d.getMonth()+1)<<5)|d.getDate());
  for(const f of files){ const nm=enc.encode(f.name), crc=crc32(f.data), n=f.data.length;
    const h=new DataView(new ArrayBuffer(30)); h.setUint32(0,0x04034b50,true); h.setUint16(4,20,true); h.setUint16(6,0x0800,true); h.setUint16(8,0,true);
    h.setUint16(10,dt,true); h.setUint16(12,dd,true); h.setUint32(14,crc,true); h.setUint32(18,n,true); h.setUint32(22,n,true); h.setUint16(26,nm.length,true); h.setUint16(28,0,true);
    parts.push(new Uint8Array(h.buffer),nm,f.data);
    const c=new DataView(new ArrayBuffer(46)); c.setUint32(0,0x02014b50,true); c.setUint16(4,20,true); c.setUint16(6,20,true); c.setUint16(8,0x0800,true); c.setUint16(10,0,true);
    c.setUint16(12,dt,true); c.setUint16(14,dd,true); c.setUint32(16,crc,true); c.setUint32(20,n,true); c.setUint32(24,n,true); c.setUint16(28,nm.length,true); c.setUint32(42,off,true);
    central.push(new Uint8Array(c.buffer),nm); off+=30+nm.length+n; }
  const csize=central.reduce((a,b)=>a+b.length,0), e=new DataView(new ArrayBuffer(22));
  e.setUint32(0,0x06054b50,true); e.setUint16(8,files.length,true); e.setUint16(10,files.length,true); e.setUint32(12,csize,true); e.setUint32(16,off,true);
  return new Blob([...parts,...central,new Uint8Array(e.buffer)],{type:'application/zip'}); }
async function exportData(){
  if(!canWrite()){ toast('You are offline. Downloading your data needs a connection.'); return; }
  job('Gathering your data…',5);
  try{
    const items=await sb.from('items').select('id,body,updated_at'); if(items.error) throw items.error;
    const wears=[]; for(let from=0;;from+=1000){ const r=await sb.from('wears').select('date,occ,items,created_at').order('date',{ascending:true}).range(from,from+999); if(r.error) throw r.error; wears.push(...r.data); if(r.data.length<1000) break; }
    const se=await sb.from('settings').select('body').maybeSingle(); if(se.error) throw se.error;
    const files=[], enc=new TextEncoder(), paths=[...new Set(items.data.flatMap(r=>[r.body.photo,r.body.med,r.body.cut]).filter(Boolean))]; let miss=0;
    // v1.69.2: six downloads at a time (was one after another); files keep their order in the zip
    const got=new Array(paths.length); let fin=0, next=0;
    const worker=async()=>{ while(next<paths.length){ const k=next++;
      const {data}=await sb.storage.from('photos').download(paths[k]); got[k]=data?new Uint8Array(await data.arrayBuffer()):null;
      fin++; job('Adding photos '+fin+' of '+paths.length,10+85*fin/Math.max(1,paths.length)); } };
    await Promise.all(Array.from({length:Math.min(6,paths.length)},worker));
    paths.forEach((pth,k)=>{ if(got[k]) files.push({name:'photos/'+pth.split('/').pop(),data:got[k]}); else miss++; });
    const doc={app:'Wearcycle',version:APP_VERSION,exported:new Date().toISOString(),account:{email:EMAIL,id:UID},
      note:'Photo paths in items point to files in the photos folder of this zip (same file name).',
      items:items.data.map(r=>Object.assign({id:r.id,updated_at:r.updated_at},r.body)),outfitLog:wears,settings:se.data?se.data.body:{}};
    files.unshift({name:'wearcycle-data.json',data:enc.encode(JSON.stringify(doc,null,1))});
    const blob=makeZip(files), a=document.createElement('a'); a.href=URL.createObjectURL(blob); a.download='wearcycle-data-'+todayISO()+'.zip';
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(()=>URL.revokeObjectURL(a.href),60000);
    job(''); toast('Downloaded: '+items.data.length+' pieces, '+wears.length+' outfits, '+(paths.length-miss)+' photos.'+(miss?' '+miss+' photos could not be read.':''),6000);
  }catch(e){ job(''); toast('Could not download your data: '+(e&&e.message||'unknown error'),5000); }
}

/* ---------- without Claude: color guess on the phone and quick details ----------
   Colors: the middle of the photo (where the piece usually is) at 48 px, pixels close to the border color
   (the background) left out, each remaining pixel matched to the nearest app color in CIELAB.
   Returns up to 3 candidates (8%+ of the piece), most pixels first. Tested on 9 of the owner's photos: the first
   guess matched the piece's name for 3, and the right color was among the 3 for 6, so only the first is
   preselected and the others are offered as one-tap suggestions. Shadows on dark pieces often read as black. */
function rgb2lab(r,g,b){ const f=c=>{ c/=255; return c<=0.04045?c/12.92:Math.pow((c+0.055)/1.055,2.4); };
  const R=f(r),G=f(g),B=f(b); let x=(R*0.4124+G*0.3576+B*0.1805)/0.95047, y=R*0.2126+G*0.7152+B*0.0722, z=(R*0.0193+G*0.1192+B*0.9505)/1.08883;
  const h=t=>t>0.008856?Math.cbrt(t):7.787*t+16/116; x=h(x); y=h(y); z=h(z); return [116*y-16,500*(x-y),200*(y-z)]; }
let COLOR_LAB=null;
function nearestColor(lab){ if(!COLOR_LAB) COLOR_LAB=Object.entries(COLORS).map(([k,v])=>[k,rgb2lab(parseInt(v.hex.slice(1,3),16),parseInt(v.hex.slice(3,5),16),parseInt(v.hex.slice(5,7),16))]);
  let best=null,bd=Infinity; for(const [k,c] of COLOR_LAB){ const d=(c[0]-lab[0])**2+(c[1]-lab[1])**2+(c[2]-lab[2])**2; if(d<bd){bd=d;best=k;} } return best; }
async function guessColors(blob){
  const src=await decode(blob); const N=48, c=document.createElement('canvas'); c.width=N; c.height=N; const x=c.getContext('2d',{willReadFrequently:true});
  x.drawImage(src,0,0,N,N); if(src.close) src.close(); const d=x.getImageData(0,0,N,N).data;
  const px=(i,j)=>{ const o=(j*N+i)*4; return [d[o],d[o+1],d[o+2]]; };
  const border=[]; for(let k=0;k<N;k++){ border.push(px(k,0),px(k,N-1),px(0,k),px(N-1,k)); }
  const bl=border.map(p=>rgb2lab(...p)); const bg=[0,1,2].map(q=>bl.map(v=>v[q]).sort((a,b)=>a-b)[bl.length>>1]);
  const counts={}; let total=0;
  for(let j=Math.round(N*0.15);j<Math.round(N*0.85);j++) for(let i=Math.round(N*0.2);i<Math.round(N*0.8);i++){
    const lab=rgb2lab(...px(i,j)); if((lab[0]-bg[0])**2+(lab[1]-bg[1])**2+(lab[2]-bg[2])**2<15*15) continue;
    const k=nearestColor(lab); counts[k]=(counts[k]||0)+1; total++; }
  if(total<40) return [];
  const top=Object.entries(counts).sort((a,b)=>b[1]-a[1]);
  return top.filter(([k,n])=>n/total>=0.08).slice(0,3).map(([k])=>k);
}
const QD={ids:[],i:0,it:null};
const QD_CATS=['top','bottom','outerwear','onepiece','shoes','socks','belt','watch','hat','bag','other'];
function openQuick(ids){ QD.ids=ids; QD.i=0; quickStep(); }
function quickStep(){
  const id=QD.ids[QD.i]; const src=id&&byId(id); if(!src){ closeSheet(); toast('Done. Open any piece in Closet to add more details, like dress level and condition.',5000); return; }
  if(!(QD.it&&QD.it.id===id)){ QD.it=JSON.parse(JSON.stringify(src)); if(/^New item \d+$/.test(QD.it.name||'')) QD.it.cat=null; } const it=QD.it;
  const garment=!it.cat||GARMENT.includes(it.cat);
  const cols=it.colors||[];
  openSheet(sheetHead('What is this?')+`<p class="hint" style="margin-top:-4px">${QD.i+1} of ${QD.ids.length} · AI features are off, so these details come from you. Outfits use them to pick and match pieces.</p>
   <div class="qd"><div class="qdpic">${carePic(it)}</div><div class="qdfields"><div class="field qdname"><label for="qd-name">Name (optional)</label><input type="text" id="qd-name" value="${/^New item \d+$/.test(it.name)?'':esc(it.name)}" placeholder="e.g. Navy flannel shirt" maxlength="60">${I18N.lang==='en'?'<span class="hint">Words like flannel, hoodie or linen help Wearcycle guess style and warmth.</span>':''}</div>
   <div class="field"><span class="lab">Category</span><div class="chips" style="flex-wrap:wrap">${QD_CATS.map(c=>`<button type="button" class="chip" data-qdcat="${c}" aria-pressed="${it.cat===c}">${CAT[c].label}</button>`).join('')}</div></div>
   <div class="field"><span class="lab">Colors · main color first</span>${(it.colorGuess||[]).length?`<div class="chips" style="flex-wrap:wrap;margin:0 0 8px"><span class="hint" style="align-self:center">Looks like:</span>${it.colorGuess.map(k=>`<button type="button" class="chip" data-qdcol="${k}" aria-pressed="${(it.colors||[]).includes(k)}"><span class="sw" style="background:${COLORS[k].hex}"></span>${colorName(k)}</button>`).join('')}</div>`:''}<div class="colors">${Object.entries(COLORS).map(([k,v])=>{ const ix=(it.colors||[]).indexOf(k); return `<button type="button" data-qdcol="${k}" aria-pressed="${ix>=0}" aria-label="${colorName(k)}${ix>=0?', choice '+(ix+1):''}" title="${colorName(k)}" style="background:${v.hex}">${ix>=0?`<span class="ord">${ix+1}</span>`:''}</button>`; }).join('')}</div>${cols.length?`<p class="qdcols">${cols.map((k,i)=>`<span class="qdc"><span class="sw" style="background:${COLORS[k].hex}"></span><b>${i+1}</b><span>${colorName(k)}</span></span>`).join('')}</p>`:''}</div>
   ${garment||['belt','watch','hat','bag','socks'].includes(it.cat)?`<div class="field"><span class="lab">Where would you wear it?</span><div class="chips" style="flex-wrap:wrap">${OCCASIONS.filter(o=>o.id!=='work'&&o.id!=='formal').map(o=>`<button type="button" class="chip" data-qdocc="${o.id}" aria-pressed="${(it.occ||[]).includes(o.id)}">${o.label}</button>`).join('')}</div>
     <p class="hint">Work and Formal follow your dress code automatically; change them in the piece's details.</p></div>`:''}</div></div>
   <p class="err" id="qd-err"></p>
   <div class="row sheet-actions"><button class="btn primary" data-qd="save">${QD.i+1<QD.ids.length?'Save and next':'Save'}</button><button class="btn ghost" data-qd="skip">Skip for now</button></div>`,'qdsheet');
  lazyPics($('#sheetRoot')); setTimeout(hydrateCuts,0);
}
async function quickSave(){
  const it=QD.it; if(!it.cat){ $('#qd-err').textContent='Pick a category.'; return; }
  const nm=($('#qd-name')||{}).value; const c0=(it.colors||[])[0]; it.name=(nm||'').trim()||(I18N.lang==='en'?(colorName(c0)+' '+CAT[it.cat].label.toLowerCase()).replace(/^./,c=>c.toUpperCase()):I18N.tr(CAT[it.cat].label)+' ('+I18N.tr(colorName(c0))+')');
  if(!(it.colors||[]).length){ $('#qd-err').textContent='Pick at least one color.'; return; }
  if(GARMENT.includes(it.cat)&&!(it.occ||[]).length&&!$('#qd-err').dataset.warned){ $('#qd-err').dataset.warned='1'; $('#qd-err').textContent='No occasion picked: this piece will only be suggested for Work, if your dress code allows it. Tap Save again to keep it that way.'; return; }
  delete it._typed; delete it.colorGuess; it.review=false;
  if(!isEx(it)&&!canWrite()){ toast('You are offline. Changes need a connection.'); return; }
  // v1.69.2: the next piece shows at once; a save that fails puts this one back for review and says so (writeItem)
  const w=writeItem(it); QD.i++; QD.it=null; quickStep(); await w;
}
document.addEventListener('click',e=>{ const b=e.target.closest('[data-qdcat],[data-qdcol],[data-qdocc],[data-qd]'); if(!b||!QD.it) return;
  const it=QD.it, keepName=()=>{ const n=$('#qd-name'); if(n) it._typed=n.value; };
  if(b.dataset.qd==='save'){ quickSave(); return; }
  if(b.dataset.qd==='skip'){ QD.i++; QD.it=null; quickStep(); return; }
  keepName();
  if(b.dataset.qdcat) it.cat=b.dataset.qdcat;
  if(b.dataset.qdcol){ const k=b.dataset.qdcol, c=it.colors||(it.colors=[]); const ix=c.indexOf(k); if(ix>=0) c.splice(ix,1); else if(c.length<3) c.push(k); }
  if(b.dataset.qdocc){ const o=b.dataset.qdocc, c=it.occ||(it.occ=[]); const ix=c.indexOf(o); if(ix>=0) c.splice(ix,1); else c.push(o); }
  const y=$('.sheet')?$('.sheet').scrollTop:0; quickStep(); const n=$('#qd-name'); if(n&&it._typed!=null) n.value=it._typed; if($('.sheet')) $('.sheet').scrollTop=y; });

/* ---------- money ---------- */
const REGION_CUR={CA:'CAD',US:'USD',GB:'GBP',AU:'AUD',NZ:'NZD',MX:'MXN',BR:'BRL',IN:'INR',JP:'JPY',CH:'CHF',FR:'EUR',DE:'EUR',ES:'EUR',IT:'EUR',PT:'EUR',NL:'EUR',BE:'EUR',IE:'EUR',AT:'EUR',FI:'EUR'};
function laundryOn(){ return S.settings.laundry!==false; }
function currency(){ return S.settings.currency||REGION_CUR[((navigator.language||'').split('-')[1]||'').toUpperCase()]||'USD'; }
function money(v){ try{ return new Intl.NumberFormat(I18N.locale,{style:'currency',currency:currency(),maximumFractionDigits:v<10?2:0}).format(v); }catch(e){ return '$'+v.toFixed(2); } }

/* ---------- outfit diary: calendar of logged outfits, with undo ---------- */
let DI=null;
function outfitFromIds(ids){
  const o={acc:[]}; for(const it of ids.map(byId).filter(Boolean)){
    if(it.cat==='top'){ if(!o.top) o.top=it; else if(!o.under) o.under=canUnder(it)?it:(o.under||it); }
    else if(it.cat==='outerwear'&&!o.outer) o.outer=it;
    else if(it.cat==='outerwear'&&!o.coat){ if(midLayer(it)&&!midLayer(o.outer)){ o.coat=o.outer; o.outer=it; } else o.coat=it; } // a fleece under a coat
    else if(it.cat==='bottom'&&!o.bottom) o.bottom=it;
    else if(it.cat==='onepiece'&&!o.onepiece) o.onepiece=it; else if(it.cat==='shoes'&&!o.shoes) o.shoes=it;
    else if(ACCESSORY.includes(it.cat)) o.acc.push(it); }
  if(o.under&&o.top&&canUnder(o.top)&&!canUnder(o.under)){ const t=o.top; o.top=o.under; o.under=t; }
  return o;
}
function miniBoard(o){ return `<span class="flatlay mini">${flCells(o).map(c=>`<span class="fl ${c.small?'small':''}" style="left:${c.x}%;top:${c.y}%;width:${c.w}%;height:${c.h}%">${flVisual(c.it)}</span>`).join('')}</span>`; }
function openDiary(y,m){
  const now=new Date(); DI={y:y??(DI?DI.y:now.getFullYear()),m:m??(DI?DI.m:now.getMonth()),day:DI&&DI.day||todayISO()}; drawDiary();
}
function drawDiary(){
  const {y,m}=DI; const first=new Date(y,m,1), days=new Date(y,m+1,0).getDate(), lead=(first.getDay()+6)%7;
  const key=d=>y+'-'+String(m+1).padStart(2,'0')+'-'+String(d).padStart(2,'0');
  const log=allLog(); const byDay={}; for(const e of log){ (byDay[e.date]=byDay[e.date]||[]).push(e); }
  const monthCount=log.filter(e=>e.date.startsWith(key(1).slice(0,7))).length;
  const cells=[]; for(let k=0;k<lead;k++) cells.push('<span></span>');
  for(let d=1;d<=days;d++){ const k=key(d), n=(byDay[k]||[]).length; cells.push(`<button class="cal-d ${k===todayISO()?'today':''}" data-dday="${k}" aria-pressed="${DI.day===k}" aria-label="${k}${n?', '+n+' outfit'+(n>1?'s':''):''}">${d}${n?'<i></i>':''}</button>`); }
  const es=byDay[DI.day]||[];
  const title=first.toLocaleDateString(I18N.locale,{month:'long',year:'numeric'});
  openSheet(sheetHead('Outfit diary')+`
   <div class="cal-h"><button class="iconbtn" data-dmonth="-1" aria-label="Previous month">‹</button><b>${esc(title)}</b><button class="iconbtn" data-dmonth="1" aria-label="Next month">›</button></div>
   <p class="hint" style="text-align:center">${monthCount} outfit${monthCount===1?'':'s'} logged this month</p>${recapReady(y,m)?`<p class="cal-r"><button class="btn" data-recap="${y}-${m}" data-notr>${esc(I18N.t('See your {A}',{A:monthName(y,m)}))}</button></p>`:''}
   <div class="cal">${['Mo','Tu','We','Th','Fr','Sa','Su'].map(w=>`<span class="cal-w">${w}</span>`).join('')}${cells.join('')}</div>
   <h3>${esc(new Date(DI.day+'T12:00').toLocaleDateString(I18N.locale,{weekday:'long',month:'long',day:'numeric'}))}</h3>
   ${es.length?es.map((e,k)=>{ const o=outfitFromIds(e.items||[]); return `<div class="dentry">${miniBoard(o)}<div class="dtxt"><b>${esc(OCC[e.occ]?.label||e.occ)}</b><span>${esc(coreOf(o).map(i=>i.name).join(', '))}</span><div class="row" style="gap:6px;flex-wrap:wrap"><button class="btn sm" data-dedit="${k}">Correct</button><button class="btn sm ghost" data-dremove="${k}">Remove this log</button></div></div></div>`; }).join('')
     :'<p class="hint">Nothing logged on this day.</p>'}`);
  setTimeout(hydrateCuts,0);
}
/* v1.69.2: the outfit leaves the diary at once and comes back if the server refuses; then each piece gets one save
   (was two, one after another, each redrawing the app: 13 requests in a row for a 6-piece outfit). */
async function removeWear(e){
  const real=(e.items||[]).some(id=>!String(id).startsWith('ex-'));
  if(real&&!canWrite()){ toast('You are offline.'); return; }
  const log0=S.log, ex0=S.exLog; S.log=S.log.filter(x=>x!==e); S.exLog=S.exLog.filter(x=>x!==e); if(DI) drawDiary();
  if(real){ let q=sb.from('wears').delete(); q=e.id!=null?q.eq('id',e.id):q.eq('date',e.date).eq('occ',e.occ);
    const {error}=await q; if(error){ S.log=log0; S.exLog=ex0; if(DI) drawDiary(); toast('Could not remove: '+error.message,4500); return; } }
  const jobs=[];
  for(const id of e.items||[]){ const it=byId(id); if(!it) continue;
    const wsw=Math.max(0,(it.wearsSinceWash||0)-1); const undirty=it.dirty&&wsw<washEvery(it);
    const last=allLog().filter(x=>(x.items||[]).includes(id)).map(x=>x.date).sort().pop();
    jobs.push(patchItem(id,Object.assign({wearsSinceWash:wsw,worn:Math.max(0,(it.worn||0)-1),wearsSinceCheck:Math.max(0,(it.wearsSinceCheck||0)-1),lastWorn:last||null},undirty?{dirty:false,dirtyOn:undefined}:{}),true)); }
  S.fitKey=''; for(const f of S.fits) if(f.worn&&e.date===todayISO()) f.worn=false; renderAll(); if(DI) drawDiary(); toast('Log removed.');
  await Promise.all(jobs); saveCache();
}

/* ---------- closet stats: wear counts and cost per wear ---------- */
function openStats(){
  const items=allItems().filter(isActive), now=Date.now();
  const priced=items.filter(i=>i.price!=null), spent=priced.reduce((a,i)=>a+i.price,0);
  const cpw=priced.filter(i=>i.worn>0).map(i=>({it:i,v:i.price/i.worn})).sort((a,b)=>a.v-b.v);
  const most=items.filter(i=>i.worn>0).sort((a,b)=>b.worn-a.worn).slice(0,5);
  const idle=items.filter(i=>daysSince(i.lastWorn||i.created,now)>=90);
  const row=(it,right)=>`<div class="li">${carePic(it)}<div class="txt"><b${isEx(it)?'':' data-notr'}>${esc(it.name)}</b><span>${right}</span></div></div>`; // the Care picture: cut-out first, keyboard reachable (Phase 12)
  openSheet(sheetHead('Closet stats')+`
   <div class="statgrid"><div><b>${items.length}</b><span>pieces</span></div><div><b>${allLog().length}</b><span>outfit${allLog().length===1?'':'s'} logged</span></div><div><b>${priced.length?money(spent):'–'}</b><span>spent${priced.length<items.length&&priced.length?' ('+priced.length+' priced)':''}</span></div></div>
   <div class="panel"><div class="panel-h"><h3>Most worn</h3></div>${most.length?most.map(i=>row(i,i.worn+' wear'+(i.worn>1?'s':'')+(i.price!=null?' · '+money(i.price/i.worn)+' per wear':''))).join(''):'<div class="li"><span class="hint">Log outfits to see your favourites.</span></div>'}</div>
   <div class="panel"><div class="panel-h"><h3>Cost per wear</h3></div>${cpw.length?cpw.slice(0,3).map(x=>row(x.it,'Best value: '+money(x.v)+' per wear')).join('')+cpw.slice(-2).reverse().filter(x=>!cpw.slice(0,3).includes(x)).map(x=>row(x.it,'Highest: '+money(x.v)+' per wear')).join(''):'<div class="li"><span class="hint">Add the price you paid in an item’s More details to see this. Price divided by times worn.</span></div>'}</div>
   <div class="panel"><div class="panel-h"><h3>Not worn in 90+ days</h3><span class="count">${idle.length}</span></div>${idle.slice(0,6).map(i=>row(i,i.lastWorn?'Last worn '+esc(i.lastWorn):'Never worn')).join('')||'<div class="li"><span class="done">Everything is in rotation.</span></div>'}</div>`);
  lazyPics($('#sheetRoot')); setTimeout(hydrateCuts,0);
}

/* ---------- share: the outfit as a 1080x1920 Story image (Phase 14) ---------- */
function loadImg(src){ return new Promise(res=>{ if(!src){ res(null); return; } const im=new Image(); im.onload=()=>res(im); im.onerror=()=>res(null); im.src=src; }); }
// The picture leaves the app, so it always uses the light palette: the token values in styles.css, in both themes.
const SHARE={W:1080,H:1920,M:72,bg:'#f6f4f1',ink:'#1b2433',muted:'#5b6270',onInk:'#f6f4f1',mutedOnInk:'#9aa2b0',c1:'#f7f4ef',c2:'#ebe4d9',disp:'"Big Shoulders Display","Arial Narrow",Impact,sans-serif',body:'Figtree,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif'};
// A piece's picture by its drawn size, as on screen: the cut-out wherever there is one, the stored 1024px copy of a photo
// when the thumbnail would be soft (examples and offline keep the thumbnail), the garment glyph when there is no picture.
async function pieceImage(it,need){
  const cu=it.cut?await cutUrl(it):''; if(cu){ const im=await loadImg(cu); if(im) return {im,kind:'cut'}; }
  if(it.photo&&!isEx(it)&&need>256){ const u=await medUrl(it,true,need).catch(()=>''); const im=u&&await loadImg(u); if(im) return {im,kind:'photo'}; }
  if(thumbSrc(it)){ const im=await loadImg(thumbSrc(it)); if(im) return {im,kind:'photo'}; }
  const svg=glyph(it).replace('<svg ','<svg xmlns="http://www.w3.org/2000/svg" width="480" height="480" ');
  const im=await loadImg('data:image/svg+xml;charset=utf-8,'+encodeURIComponent(svg)); return im?{im,kind:'glyph'}:null;
}
// Lines that fit maxW: breaks at spaces, and inside a word only when it is wider than the line or the script has no spaces.
// Whole graphemes, so a Hindi cluster or an emoji is never split. With maxLines, the last line ends in … (only piece names
// the person typed use it; translated text always keeps every line).
function shareLines(g,text,maxW,maxLines){
  const seg=window.Intl&&Intl.Segmenter?new Intl.Segmenter(I18N.locale,{granularity:'grapheme'}):null, chars=t=>seg?[...seg.segment(t)].map(x=>x.segment):[...t];
  const lines=[]; let cur=''; const put=()=>{ if(cur) lines.push(cur); cur=''; };
  for(const word of String(text).trim().split(/\s+/)){ const t=cur?cur+' '+word:word;
    if(g.measureText(t).width<=maxW){ cur=t; continue; }
    if(g.measureText(word).width<=maxW){ put(); cur=word; continue; }
    if(/[぀-ヿ㐀-鿿가-힯]/.test(word)){ if(cur) cur+=' '; for(const c of chars(word)){ if(g.measureText(cur+c).width>maxW&&cur.trim()){
      // no spaces in the script: break anywhere, except before closing punctuation or a small kana, or after an opening
      // bracket (Japanese line breaking rules; "トップス（ / 前開き）", Phase 15): those characters move to the next line
      const cs=chars(cur); let carry=''; if(/^[）」』】〕］｝〉》)\]、。，．・：；？！ー…”’ぁぃぅぇぉっゃゅょァィゥェォッャュョ]/u.test(c)&&cs.length>1) carry=cs.pop();
      while(cs.length>1&&/[（「『【〔［｛〈《(\[“‘]$/u.test(cs[cs.length-1])) carry=cs.pop()+carry; cur=cs.join(''); put(); cur=carry; } cur+=c; } continue; }
    // A word wider than the column (owner's picture, 2026-11-07: "Chronog / raph"): break it with a hyphen, after a hyphen it
    // already has when one fits, keeping at least 2 letters on each side.
    put(); let gs=chars(word);
    while(g.measureText(gs.join('')).width>maxW&&gs.length>3){ let n=2; while(n<gs.length-2&&g.measureText(gs.slice(0,n+1).join('')+'-').width<=maxW) n++;
      const h=gs.slice(0,n).lastIndexOf('-'); if(h>=1) n=h+1; const head=gs.slice(0,n).join('');
      lines.push(head.endsWith('-')||!/\p{L}\p{M}*$/u.test(head)||!/^\p{L}/u.test(gs[n])?head:head+'-'); gs=gs.slice(n); } // a hyphen only between letters (not inside emoji)
    cur=gs.join(''); }
  put(); if(!maxLines||lines.length<=maxLines) return lines;
  const out=lines.slice(0,maxLines); let l=out[maxLines-1]; while(l&&g.measureText(l+'…').width>maxW) l=chars(l).slice(0,-1).join(''); out[maxLines-1]=l.trimEnd()+'…'; return out; }
function shareCanvas(g,x,y,w,h,r){ const c=g.createRadialGradient(x+w/2,y+h*.4,0,x+w/2,y+h*.4,Math.max(w,h)*.75); c.addColorStop(0,SHARE.c1); c.addColorStop(1,SHARE.c2); g.fillStyle=c; g.beginPath(); g.roundRect?g.roundRect(x,y,w,h,r):g.rect(x,y,w,h); g.fill(); }
function shareDraw(g,p,x,y,w,h,r){ if(!p) return; const fit=p.kind!=='photo'||!!p.fitted, pad=p.kind==='cut'?Math.round(Math.min(w,h)*.08):p.kind==='glyph'?Math.round(Math.min(w,h)*.21):0;
  const bw=w-2*pad,bh=h-2*pad,k=fit?Math.min(bw/p.im.width,bh/p.im.height):Math.max(bw/p.im.width,bh/p.im.height),dw=p.im.width*k,dh=p.im.height*k,dx=x+(w-dw)/2,dy=y+(h-dh)/2;
  g.save(); if(p.kind==='photo'){ g.beginPath(); g.roundRect?g.roundRect(x,y,w,h,r):g.rect(x,y,w,h); g.clip(); } else { g.shadowColor='rgba(50,35,20,.18)'; g.shadowBlur=18; g.shadowOffsetY=8; }
  g.drawImage(p.im,dx,dy,dw,dh); g.restore(); }
// The kit (direction A, what a phone shows and what a Story is seen on): the main garments as 4:5 pictures with their kind
// and name, then shoes and accessories, every piece named in ink. Every text is 36px or more: 12px where the picture is
// seen 360px wide (Phase 15). Shoes and accessories sit in one row when each word of their names fits a column; else (5 or
// more, owner's picture, 2026-11-07: "Chrono- / graph") in two columns, a name beside each picture, up to 168px, for which
// the main pictures give up height. Room the main pictures leave makes the row's pictures larger, up to 288px and three
// quarters of a main picture's width (owner, 2026-11-07: the empty band used for larger accessories).
async function shareKit(g,o,top,bottom){ const {W,M}=SHARE, cw=W-2*M, gap=24;
  const main=[o.coat&&['coat',o.coat],o.outer&&['outer',o.outer],o.onepiece?['onepiece',o.onepiece]:o.top&&['top',o.top],o.under&&['under',o.under],!o.onepiece&&o.bottom&&['bottom',o.bottom]].filter(Boolean);
  const small=(o.shoes?[['shoes',o.shoes]]:[]).concat(o.acc.map((a,k)=>['acc'+k,a]));
  if(main.length<2&&small.length&&small[0][0]==='shoes') main.push(small.shift());
  const kind=(slot,it)=>I18N.tr(slot==='coat'?'Coat':slot==='outer'?'Layer':slot==='under'?'Underneath':(slot==='top'&&o.under&&canOpen(o.top))?'Top, worn open':CAT[it.cat].label);
  const nm=it=>isEx(it)?I18N.tr(it.name):it.name;
  const n=Math.max(1,main.length), mw=Math.floor((cw-(n-1)*gap)/n), nameS=n>2?36:40, nameF=`600 ${nameS}px `, nameL=Math.round(nameS*1.2), kindF='500 36px ', kindL=41;
  g.font=kindF+SHARE.body; const kinds=main.map(([s,it])=>shareLines(g,kind(s,it),mw)), kindLines=Math.max(1,...kinds.map(l=>l.length)); // a translated kind keeps every line
  g.font=nameF+SHARE.body; const mainNames=main.map(([,it])=>shareLines(g,nm(it),mw,4)), mainLines=Math.max(1,...mainNames.map(l=>l.length)); // 4 lines, then "…" (owner's picture, 2026-11-07: "Grey / Quarter-Zip / Rates…")
  const kindH=kindLines*kindL, nameH=12+kindH+6+mainLines*nameL, full=Math.round(mw*(n>2?1.7:1.35)), room=bottom-top-nameH-full; // room for the shoes and accessories
  // Shoes and accessories: names 36px, 43px a line; 32px between the outfit and them.
  const k=small.length, sF='500 36px '+SHARE.body, sL=43, colW=k?Math.floor((cw-(k-1)*gap)/k):0, listW=Math.floor((cw-gap)/2); g.font=sF;
  const row=!k||small.every(([,it])=>String(nm(it)).trim().split(/\s+/).every(w=>{ const x=g.measureText(w).width; return x<=colW||x>listW-140; })); // a word too long both ways breaks anyway
  let sw=0, smallNames=[], smallH=0, rowsH=[], rg=16;
  if(k&&row){ smallNames=small.map(([,it])=>shareLines(g,nm(it),colW,4)); const fixed=12+Math.max(1,...smallNames.map(l=>l.length))*sL+32, base=Math.min(168,colW);
    sw=Math.min(Math.max(base,Math.min(colW,288,Math.round(mw*.75))),Math.max(base,room-fixed)); smallH=sw+fixed; }
  else if(k){ const lay=s=>{ const names=small.map(([,it])=>shareLines(g,nm(it),listW-s-16,4)), hs=[];
      for(let r=0;r<k;r+=2) hs.push(Math.max(s,...names.slice(r,r+2).map(l=>l.length*sL))); return {s,names,hs,h:32+hs.reduce((a,b)=>a+b,0)+(hs.length-1)*rg}; };
    const keep=Math.min(full,Math.round(mw*(n>2?1.3:1.1))), space=bottom-top-nameH-keep; // main pictures give up height down to 1.3 (1.1) times their width
    let L=lay(168); for(let s=164;s>=124&&L.h>space;s-=4) L=lay(s); // then the largest that fit, at least 124px (a garment glyph 72px)
    sw=L.s; smallNames=L.names; rowsH=L.hs; smallH=L.h; }
  const avail=bottom-top-smallH-nameH, mh=Math.min(avail,full);
  let y=top+Math.max(0,Math.floor((avail-mh)/2)); // room left over goes above and below the outfit, not into one band over the palette (owner's picture, 2026-11-07)
  const pics=await Promise.all(main.map(([,it])=>pieceImage(it,Math.max(mw,mh)))); 
  main.forEach(([s,it],k)=>{ const x=M+k*(mw+gap), p=pics[k]; shareCanvas(g,x,y,mw,mh,16); if(p) p.fitted=!!it.box; shareDraw(g,p,x,y,mw,mh,16);
    g.textBaseline='alphabetic'; g.font=kindF+SHARE.body; g.fillStyle=SHARE.muted; kinds[k].forEach((l,j)=>g.fillText(l,x,y+mh+12+kindL*(j+.8)));
    g.font=nameF+SHARE.body; g.fillStyle=SHARE.ink; mainNames[k].forEach((l,j)=>g.fillText(l,x,y+mh+12+kindH+6+nameL*(j+.8))); });
  y+=mh+nameH;
  if(k){ const y0=y+32, sp=await Promise.all(small.map(([,it])=>pieceImage(it,sw))); g.font=sF; g.fillStyle=SHARE.ink;
    small.forEach(([,it],i)=>{ let x,py,tx,ty;
      if(row){ x=M+i*(colW+gap); py=y0; tx=x; ty=y0+sw+12; }
      else { const r=Math.floor(i/2), rt=y0+rowsH.slice(0,r).reduce((a,b)=>a+b,0)+r*rg; x=M+(i%2)*(listW+gap); py=rt+Math.round((rowsH[r]-sw)/2); tx=x+sw+16; ty=rt+Math.round((rowsH[r]-smallNames[i].length*sL)/2); }
      const p=sp[i]; shareCanvas(g,x,py,sw,sw,12); if(p) p.fitted=!!it.box; shareDraw(g,p,x,py,sw,sw,12);
      g.font=sF; g.fillStyle=SHARE.ink; smallNames[i].forEach((l,j)=>g.fillText(l,tx,ty+sL*(j+.8))); });
    y+=smallH; }
  return y;
}
async function shareImage(o){ const {W,H,M}=SHARE, cv=document.createElement('canvas'); cv.width=W; cv.height=H; const g=cv.getContext('2d'), cw=W-2*M;
  const occ=I18N.tr(OCC[S.occ].label).toLocaleUpperCase(I18N.locale), date=new Date().toLocaleDateString(I18N.locale,{weekday:'long',month:'long',day:'numeric'});
  const colP=coreOf(o).filter(i=>COLORS[primary(i)]), cols=colP.map(primary), why=I18N.tr(WardrobeLogic.harmony(cols).why);
  try{ await Promise.race([Promise.all([document.fonts.load('800 120px "Big Shoulders Display"',occ),document.fonts.load('600 34px Figtree'),document.fonts.load('500 28px Figtree')]),new Promise(r=>setTimeout(r,2000))]); }catch(e){} // never hold the picture back for a font
  g.fillStyle=SHARE.bg; g.fillRect(0,0,W,H);
  // Ink above and below: social apps draw their own controls over those edges (about the top 14%), so text starts at 269px.
  let size=128; g.font=`800 ${size}px ${SHARE.disp}`; while(size>64&&g.measureText(occ).width>cw){ size-=4; g.font=`800 ${size}px ${SHARE.disp}`; }
  const mo=g.measureText(occ), occY=276+Math.ceil(mo.actualBoundingBoxAscent), dateY=occY+Math.ceil(mo.actualBoundingBoxDescent)+54, headEnd=dateY+36, footStart=1660;
  g.fillStyle=SHARE.ink; g.fillRect(0,0,W,headEnd); g.fillRect(0,footStart,W,H-footStart);
  g.textBaseline='alphabetic'; g.fillStyle=SHARE.onInk; g.fillText(occ,M,occY);
  g.font='500 40px '+SHARE.body; g.fillStyle=SHARE.mutedOnInk; g.fillText(date,M,dateY);
  // The palette and why it works, above the footer; every line of a translation is kept.
  g.font='600 36px '+SHARE.body; const whyL=shareLines(g,why,cw-(cols.length?cols.length*44+28:0)), swY=footStart-40-Math.max(44,whyL.length*46)/2;
  let x=M; for(const pc of colP){ g.beginPath(); g.arc(x+18,swY,18,0,7); g.fillStyle=shadeOf(pc,primary(pc)); g.fill(); g.lineWidth=2; g.strokeStyle='rgba(27,36,51,.25)'; g.stroke(); x+=44; } if(cols.length) x+=28;
  g.fillStyle=SHARE.ink; const y0=swY-(whyL.length-1)*23+13; whyL.forEach((l,k)=>g.fillText(l,x,y0+k*46));
  const areaEnd=swY-Math.max(22,whyL.length*23)-32;
  await shareKit(g,o,headEnd+40,areaEnd);
  const logo=await loadImg('icons/logo-icon.svg'); if(logo) g.drawImage(logo,M,footStart+36,72,72);
  g.font=`800 56px ${SHARE.disp}`; g.fillStyle=SHARE.onInk; g.fillText('WEARCYCLE',M+92,footStart+92);
  return new Promise(r=>cv.toBlob(r,'image/png'));
}
// Makes a picture and hands it to the phone's share sheet, or saves it where files cannot be shared.
async function sharePng(make,name,title){
  toast('Preparing the image…',0);
  const blob=await make().catch(()=>null);
  $('#toastRoot').innerHTML='';
  if(!blob){ toast('Could not make the image.'); return; }
  const file=new File([blob],name,{type:'image/png'});
  try{ if(navigator.canShare&&navigator.canShare({files:[file]})){ await navigator.share({files:[file],title}); return; } }catch(e){ if(e&&e.name==='AbortError') return; }
  saveBlob(blob,name); toast('Image saved to your downloads.');
}
async function shareOutfit(){ const f=S.fits[S.sel]; if(!f) return; const o=hydrate(f.ids); return sharePng(()=>shareImage(o),'wearcycle-outfit.png',I18N.tr('My outfit')); }

// Wish list picture (v1.58.8): the same list as the text, drawn on the cream canvas with color swatches, sizes and
// measurements; shared together with the text where the phone allows files, otherwise saved.
function wrapText(g,t,maxW){ const words=String(t).split(/(\s+)/), lines=[]; let cur='';
  const cjk=/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/.test(t); const parts=cjk?[...String(t)]:words;
  for(const w of parts){ const tryL=cur+w; if(g.measureText(tryL).width>maxW&&cur.trim()){ lines.push(cur.trim()); cur=w.trimStart(); } else cur=tryL; }
  if(cur.trim()) lines.push(cur.trim()); return lines; }
async function wishCard(){ const D=WL.data; if(!D) return null; try{ await document.fonts.ready; }catch(e){}
  const W=1080, pad=72, cv=document.createElement('canvas'), g=cv.getContext('2d'); cv.width=W; cv.height=10;
  // every text 36px or more: 12px where the picture is seen 360px wide (Phase 15; labels and numbers were 30px)
  const body='600 44px Figtree, system-ui, sans-serif', small='500 36px Figtree, system-ui, sans-serif', head='800 96px "Big Shoulders Display", Impact, sans-serif';
  // measure
  g.font=body; const rows=D.items.map(x=>wrapText(g,x.name,W-pad*2-150));
  g.font=small; const info=[D.sizeLine?[D.sizesLabel,wrapText(g,D.sizeLine,W-pad*2)]:null,D.measLine?[D.measLabel,wrapText(g,D.measLine,W-pad*2)]:null].filter(Boolean);
  const noteL=D.note?wrapText(g,D.note,W-pad*2):[];
  let H=260+info.reduce((a,[,l])=>a+48+l.length*48+18,0)+(info.length?30:0)+rows.reduce((a,l)=>a+Math.max(1,l.length)*56+50,0)+(noteL.length?noteL.length*46+40:0)+190;
  cv.height=H;
  const bg=g.createLinearGradient(0,0,0,H); bg.addColorStop(0,'#f7f4ef'); bg.addColorStop(1,'#ebe4d9'); g.fillStyle=bg; g.fillRect(0,0,W,H);
  let y=170; g.fillStyle='#1b2433'; g.font=head; g.textBaseline='alphabetic'; g.fillText(D.title.toUpperCase(),pad,y);
  g.fillStyle='#ff7a59'; g.fillRect(pad,y+28,120,8); y+=110;
  for(const [lab,lines] of info){ g.font='700 36px Figtree, system-ui, sans-serif'; g.fillStyle='#5b6270'; g.fillText(lab.toUpperCase(),pad,y); y+=52;
    g.font=small; g.fillStyle='#1b2433'; for(const l of lines){ g.fillText(l,pad,y); y+=48; } y+=18; }
  if(info.length){ g.fillStyle='rgba(27,36,51,.14)'; g.fillRect(pad,y-10,W-pad*2,2); y+=40; }
  D.items.forEach((x,i)=>{ const lines=rows[i], top=y-40;
    g.beginPath(); g.arc(pad+30,top+28,30,0,7); g.fillStyle='#1b2433'; g.fill(); g.fillStyle='#f7f4ef'; g.font='700 36px Figtree, system-ui, sans-serif'; g.textAlign='center'; g.fillText(String(i+1),pad+30,top+41); g.textAlign='left';
    g.fillStyle='#1b2433'; g.font=body; lines.forEach((l,k)=>g.fillText(l,pad+88,y+k*56));
    if(x.color&&COLORS[x.color]){ g.beginPath(); g.arc(W-pad-30,top+28,30,0,7); g.fillStyle=COLORS[x.color].hex; g.fill(); g.lineWidth=3; g.strokeStyle='rgba(27,36,51,.25)'; g.stroke(); }
    y+=Math.max(1,lines.length)*56+50; });
  if(noteL.length){ g.font='italic 500 36px Figtree, system-ui, sans-serif'; g.fillStyle='#5b6270'; for(const l of noteL){ g.fillText(l,pad,y); y+=46; } y+=40; }
  const logo=await loadImg('icons/logo-icon.svg'); if(logo) g.drawImage(logo,pad,H-130,64,64);
  g.fillStyle='#1b2433'; g.font='800 46px "Big Shoulders Display", Impact, sans-serif'; g.fillText('WEARCYCLE',pad+84,H-82);
  return await new Promise(r=>cv.toBlob(r,'image/png')); }
async function saveBlob(blob,name){ const a=document.createElement('a'); a.href=URL.createObjectURL(blob); a.download=name; document.body.appendChild(a); a.click(); a.remove(); }

/* ---------- style palette ---------- */
function openPalettes(){
  const cur=S.settings.palette||'any';
  openSheet(sheetHead('Style palette')+suitsEntry()+`<p class="hint">Outfits whose main colors all sit in your palette rank higher (+1); each piece outside it costs half a point. Color harmony still applies to every palette.</p>
   ${Object.entries(PALETTES).map(([k,p])=>`<button class="palopt" data-pal="${k}" aria-pressed="${cur===k}"><span class="sws">${(p.colors||['black','white','navy','olive','burgundy','khaki','lightblue']).map(c=>`<span class="sw" style="background:${COLORS[c].hex}"></span>`).join('')}</span><span class="pl"><b>${esc(p.label)}</b><span>${esc(p.desc)}</span></span></button>`).join('')}
   ${(()=>{ const p=paletteOf('custom',S.settings.paletteCustom); return `<button class="palopt" data-act="palcustom" aria-pressed="${cur==='custom'}"><span class="sws">${(p.colors||[]).map(c=>`<span class="sw" style="background:${COLORS[c].hex}"></span>`).join('')||'<span class="sw sw-empty"></span>'}</span><span class="pl"><b>${esc(p.label)}</b><span>${esc(p.colors?p.colors.join(', '):p.desc)}</span></span></button>`; })()}`);
}
/* ---------- Colors that suit you (v1.71.0, owner approved 2026-11-22: measure + you judge, near the face only) ----------
   A selfie in daylight with a white sheet of paper; the person taps cheek, hair, eyes and paper. The paper corrects the
   light, and the measured skin and hair only ORDER the app's colors (evidence is thin: one 2021 study found blue preferred
   on fair skin and orange-red on tanned skin); the person keeps or drops each color with it shown under the chin, as an
   analyst's draping does. The photo never leaves the device and is not saved (it lives in SU while the sheet is open);
   only the kept colors are saved, as settings.suits. Scoring: logic.js scoreOutfit (near-face pieces only). */
let SU=null;
const SU_SPOTS=[['cheek','Cheek'],['hair','Hair'],['eyes','Eyes'],['paper','Paper']];
function suitsEntry(){ const c=S.settings.suits||[];
  return `<div class="suitcard"><div class="suit-h">${PERSON_ICON}<span><b>Colors that suit you</b><span>${c.length?'Tops, outerwear and scarves in your colors rank a little higher.':'Try each color next to your face in a selfie and keep the ones you like.'}</span></span></div>
   ${c.length?`<span class="sws">${c.map(k=>`<span class="sw" style="background:${COLORS[k].hex}" title="${esc(colorName(k))}"></span>`).join('')}</span>
   <div class="row"><button class="btn" data-act="suitsGo">Find my colors again</button><button class="btn ghost" data-act="suitsOff">Turn off</button></div>`
   :`<button class="btn primary" data-act="suitsGo">Find my colors</button>`}</div>`; }
const LOCK_ICON='<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>';
const PERSON_ICON='<svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><circle cx="12" cy="9" r="4"/><path d="M4.5 20c1.2-3.6 4.2-5.5 7.5-5.5s6.3 1.9 7.5 5.5"/></svg>';
function suitsStart(){ SU={step:1,img:null,spots:{},cur:'cheek',order:null,i:0,keep:{}}; suitsDraw(); }
function suitsHead(t,n){ return `<div class="sheet-h"><button class="iconbtn" data-act="${n>1?'suitsBack':'palettes'}" aria-label="Back">${CHEV_L}</button><h3>${t}</h3><span class="spacer"></span><button class="iconbtn" data-close aria-label="Close">${CLOSE_ICON}</button></div>${n?`<p class="hint suit-step">Step ${n} of 3</p>`:''}`; }
function suitsDraw(){ if(!SU) return; const st=SU.step;
  if(st===1) openSheet(suitsHead('Colors that suit you',1)+`<h4 class="suit-sub">For true colors</h4>
    <ul class="suit-tips"><li>Face a window in daylight. No lamps, flash or filters.</li><li>Hold a white sheet of paper next to your face.</li><li>Hair pulled back from the face; little or no makeup.</li></ul>
    <p class="suit-safe">${LOCK_ICON}<span>The photo stays on this device and is not saved. Only the colors you keep are saved.</span></p>
    <div class="row"><label class="btn primary suit-file">Take a selfie<input type="file" accept="image/*" capture="user" data-suitfile hidden></label><label class="btn suit-file">Choose a photo<input type="file" accept="image/*" data-suitfile hidden></label></div>
    <p class="err" id="su-err" role="alert"></p>`,'suits');
  else if(st===2){ const all=SU_SPOTS.every(([k])=>SU.spots[k]);
    openSheet(suitsHead('Tap four spots',2)+`<p class="hint">Pick a spot below, then tap it on the photo. Arrow keys move the spot.</p>
    <div class="suit-photo" id="su-photo"><canvas id="su-cv" tabindex="0" aria-label="Your photo. Tap to place the chosen spot."></canvas>${SU_SPOTS.map(([k])=>SU.spots[k]?`<span class="suit-mark${k===SU.cur?' cur':''}" style="left:${SU.spots[k].x*100}%;top:${SU.spots[k].y*100}%;background:${SU.spots[k].hex}"></span>`:'').join('')}</div>
    <div class="suit-spots" role="group" aria-label="Spot">${SU_SPOTS.map(([k,l])=>`<button type="button" class="chip" data-suspot="${k}" aria-pressed="${k===SU.cur}"><span class="sw" style="background:${SU.spots[k]?SU.spots[k].hex:'transparent'}"></span>${l}</button>`).join('')}</div>
    <p class="hint">${all?'All four placed. The white paper corrects the light before measuring.':'Place all four spots to go on.'}</p>
    <button class="btn primary" data-act="suitsTry" ${all?'':'disabled'}>Next: try the colors</button>`,'suits');
    suitsPaint(); }
  else if(st===3){ const k=SU.order[SU.i], n=SU.order.length, kept=Object.keys(SU.keep).filter(x=>SU.keep[x]).length;
    openSheet(suitsHead('Try each color',3)+`<div class="suit-try"><div class="suit-photo try"><canvas id="su-cv" aria-label="Your photo with ${esc(colorName(k))} under your chin"></canvas><span class="suit-pos">${SU.i+1} of ${n}</span></div>
     <div class="suit-side"><p class="suit-now"><span class="sw lg" style="background:${COLORS[k].hex}"></span><b><span class="cw">${colorName(k)}</span></b>${SU.i<8?'<span class="hint">Likely good</span>':''}</p>
      <div class="row"><button class="btn" data-suit="0">Not for me</button><button class="btn primary" data-suit="1">Suits me</button></div>
      <div class="suit-all" role="group" aria-label="Colors">${SU.order.map((c,j)=>`<button type="button" class="chip suit-c${SU.keep[c]===false?' off':''}" data-suitgo="${j}" aria-pressed="${j===SU.i}"><span class="sw" style="background:${COLORS[c].hex}"></span><span class="cw">${colorName(c)}</span>${SU.keep[c]?' ✓':''}</button>`).join('')}</div>
      <p class="hint">Ordered from your photo: likely good colors first. It is a starting order; your eye decides.</p>
      <button class="btn ghost" data-act="suitsDone" ${kept?'':'disabled'}>See my colors</button></div></div>`,'suits suitwide');
    suitsPaint(); }
  else if(st===4){ const keep=Object.keys(COLORS).filter(c=>SU.keep[c]);
    openSheet(suitsHead('Your colors',0)+`<p>You kept ${keep.length} of ${Object.keys(COLORS).length} colors. Tap a color to add or remove it.</p>
     <div class="chips pcols">${Object.keys(COLORS).map(c=>`<button type="button" class="chip pcol" data-suitkeep="${c}" aria-pressed="${!!SU.keep[c]}"><span class="sw" style="background:${COLORS[c].hex}"></span><span class="cw">${colorName(c)}</span></button>`).join('')}</div>
     <div class="suit-how"><b>How outfits use them</b><span>Tops, outerwear and scarves in your colors rank a little higher. Trousers and shoes are not affected.</span></div>
     <div class="row"><button class="btn primary" data-act="suitsSave" ${keep.length?'':'disabled'}>Save my colors</button><button class="btn" data-act="suitsAgain">Try again</button></div>
     <p class="hint">Change or turn them off any time in Style palette.</p>`,'suits'); } }
// The photo, scaled to at most 1024 px, kept only in memory.
async function suitsLoad(file){ if(!file) return; try{
  const bmp=await createImageBitmap(file,{imageOrientation:'from-image'}); const s=Math.min(1,1024/Math.max(bmp.width,bmp.height));
  const c=document.createElement('canvas'); c.width=Math.round(bmp.width*s); c.height=Math.round(bmp.height*s); c.getContext('2d').drawImage(bmp,0,0,c.width,c.height); bmp.close&&bmp.close();
  SU.img=c; SU.spots={}; SU.cur='cheek'; SU.step=2; suitsDraw();
 }catch(e){ const er=$('#su-err'); if(er) er.textContent='Could not open that photo. Try another one.'; } }
function suitsSample(x,y){ const c=SU.img, r=Math.max(3,Math.round(Math.min(c.width,c.height)/90)); const X=Math.round(x*c.width), Y=Math.round(y*c.height);
  const x0=Math.max(0,X-r), y0=Math.max(0,Y-r), w=Math.min(c.width,X+r+1)-x0, h=Math.min(c.height,Y+r+1)-y0; const d=c.getContext('2d').getImageData(x0,y0,w,h).data;
  let R=0,G=0,B=0,n=0; for(let i=0;i<d.length;i+=4){ R+=d[i]; G+=d[i+1]; B+=d[i+2]; n++; } return [R/n,G/n,B/n]; }
const hexOf=([r,g,b])=>'#'+[r,g,b].map(v=>Math.max(0,Math.min(255,Math.round(v))).toString(16).padStart(2,'0')).join('');
function labOf([r,g,b]){ const f=v=>{ v/=255; return v<=0.04045?v/12.92:Math.pow((v+0.055)/1.055,2.4); }; const R=f(r),G=f(g),B=f(b);
  const X=(R*0.4124+G*0.3576+B*0.1805)/0.95047, Y=R*0.2126+G*0.7152+B*0.0722, Z=(R*0.0193+G*0.1192+B*0.9505)/1.08883;
  const g3=t=>t>0.008856?Math.cbrt(t):7.787*t+16/116; const fx=g3(X),fy=g3(Y),fz=g3(Z); return [116*fy-16,500*(fx-fy),200*(fy-fz)]; }
// Starting order: the white paper sets the white balance; skin hue (warmer or cooler), skin lightness and the
// skin-hair contrast then score each color. Only an order; the person decides each color.
function suitsOrder(){ const P=SU.spots.paper.rgb, k=P.map(v=>Math.max(1,v)), m=(k[0]+k[1]+k[2])/3; const wb=rgb=>rgb.map((v,i)=>Math.min(255,v*m/k[i]));
  const skin=labOf(wb(SU.spots.cheek.rgb)), hair=labOf(wb(SU.spots.hair.rgb));
  const hue=Math.atan2(skin[2],skin[1])*180/Math.PI, warm=Math.max(-1,Math.min(1,(hue-55)/12)), con=Math.max(0,Math.min(1,Math.abs(skin[0]-hair[0])/50)), light=skin[0]>62;
  const sc={}; for(const [c,v] of Object.entries(COLORS)){ const L=labOf([1,3,5].map(i=>parseInt(v.hex.slice(i,i+2),16))), ch=Math.hypot(L[1],L[2]), h=Math.atan2(L[2],L[1]);
    let s=0; if(ch>18){ s+=warm*Math.cos(h-60*Math.PI/180); s+=(con-0.5)*0.6*(ch/60); }
    else if(c==='black') s=(con-0.5)*1.2; else if(c==='white') s=(con-0.5)*0.8+0.1; else if(c==='grey') s=(0.5-con)*0.8;
    else if(c==='navy') s=0.3-warm*0.3; else s=warm*0.5+(light?-0.1:0.1);
    sc[c]=s; }
  return Object.keys(COLORS).sort((a,b)=>sc[b]-sc[a]); }
// Draws the photo: whole (step 2) or framed on the face with the color under the chin (step 3).
function suitsPaint(){ const cv=$('#su-cv'); if(!cv||!SU||!SU.img) return; const I=SU.img, box=cv.parentNode.getBoundingClientRect(); const dpr=Math.min(2,devicePixelRatio||1);
  if(SU.step===2){ const w=box.width, h=w*I.height/I.width; cv.style.height=h+'px'; cv.width=Math.round(w*dpr); cv.height=Math.round(h*dpr); cv.getContext('2d').drawImage(I,0,0,cv.width,cv.height); return; }
  const E=SU.spots.eyes, C=SU.spots.cheek; const ex=E.x*I.width, ey=E.y*I.height, d=Math.max(I.height/40,Math.hypot((C.x-E.x)*I.width,(C.y-E.y)*I.height));
  const chin=ey+3.2*d, top=ey-3.6*d, bottom=chin+2.6*d, H=bottom-top, W=H*box.width/box.height, left=ex-W/2;
  cv.width=Math.round(box.width*dpr); cv.height=Math.round(box.height*dpr); const g=cv.getContext('2d'), sx=cv.width/W;
  g.fillStyle='#e9e2d6'; g.fillRect(0,0,cv.width,cv.height); g.drawImage(I,left,top,W,H,0,0,cv.width,cv.height);
  const cy=(chin-top)*sx, cx=(ex-left)*sx, rw=3.4*d*sx; g.fillStyle=COLORS[SU.order[SU.i]].hex;
  g.beginPath(); g.moveTo(cx-rw,cv.height); g.quadraticCurveTo(cx-rw*0.95,cy+0.35*d*sx,cx-0.9*d*sx,cy); g.lineTo(cx,cy+0.9*d*sx); g.lineTo(cx+0.9*d*sx,cy); g.quadraticCurveTo(cx+rw*0.95,cy+0.35*d*sx,cx+rw,cv.height); g.closePath(); g.fill();
  g.strokeStyle='rgba(0,0,0,.18)'; g.lineWidth=2*dpr; g.stroke(); }
function suitsPlace(x,y){ const k=SU.cur, rgb=suitsSample(x,y); SU.spots[k]={x,y,rgb,hex:hexOf(rgb)};
  const nx=SU_SPOTS.map(s=>s[0]).find(s=>!SU.spots[s]); if(nx) SU.cur=nx; suitsDraw(); const cv=$('#su-cv'); if(cv&&document.activeElement!==cv&&!nx) {} }
document.addEventListener('change',e=>{ if(e.target.matches&&e.target.matches('[data-suitfile]')) suitsLoad(e.target.files&&e.target.files[0]); });
document.addEventListener('click',e=>{ if(!SU) return; const t=e.target.closest&&e.target.closest('#su-cv,[data-suspot],[data-suit],[data-suitgo],[data-suitkeep]'); if(!t) return;
  if(t.id==='su-cv'&&SU.step===2){ const r=t.getBoundingClientRect(); suitsPlace((e.clientX-r.left)/r.width,(e.clientY-r.top)/r.height); return; }
  const ds=t.dataset;
  if(ds.suspot){ SU.cur=ds.suspot; suitsDraw(); const b=$(`[data-suspot="${ds.suspot}"]`); b&&b.focus(); return; }
  if(ds.suit!==undefined){ SU.keep[SU.order[SU.i]]=ds.suit==='1'; if(SU.i<SU.order.length-1) SU.i++; else SU.step=4; suitsDraw(); const b=$(`[data-suit="${ds.suit}"]`); b&&b.focus(); return; }
  if(ds.suitgo!==undefined){ SU.i=+ds.suitgo; suitsDraw(); const b=$(`[data-suitgo="${ds.suitgo}"]`); b&&b.focus(); return; }
  if(ds.suitkeep){ SU.keep[ds.suitkeep]=!SU.keep[ds.suitkeep]; suitsDraw(); const b=$(`[data-suitkeep="${ds.suitkeep}"]`); b&&b.focus(); return; } });
document.addEventListener('keydown',e=>{ if(!SU) return;
  if(SU.step===2&&e.target.id==='su-cv'&&/^Arrow/.test(e.key)){ e.preventDefault(); const p=SU.spots[SU.cur]||{x:.5,y:.5}, st=e.shiftKey?0.05:0.01;
    const x=Math.max(0,Math.min(1,p.x+(e.key==='ArrowRight'?st:e.key==='ArrowLeft'?-st:0))), y=Math.max(0,Math.min(1,p.y+(e.key==='ArrowDown'?st:e.key==='ArrowUp'?-st:0)));
    const k=SU.cur, rgb=suitsSample(x,y); SU.spots[k]={x,y,rgb,hex:hexOf(rgb)}; suitsDraw(); const cv=$('#su-cv'); cv&&cv.focus(); return; }
  if(SU.step===3&&!/INPUT|TEXTAREA|SELECT/.test(e.target.tagName)&&(e.key==='ArrowLeft'||e.key==='ArrowRight')){ e.preventDefault(); const b=$(`[data-suit="${e.key==='ArrowRight'?1:0}"]`); b&&b.click(); } });
addEventListener('resize',()=>{ if(SU&&SU.step>1&&SU.step<4) suitsPaint(); });
function suitsAction(a){
  if(a==='suitsGo'){ suitsStart(); return true; }
  if(a==='suitsBack'){ if(SU){ SU.step=SU.step===4?3:SU.step-1; if(SU.step===3&&!SU.order) SU.step=2; suitsDraw(); } return true; }
  if(a==='suitsTry'){ SU.order=suitsOrder(); SU.i=0; SU.keep={}; SU.step=3; suitsDraw(); return true; }
  if(a==='suitsDone'){ SU.step=4; suitsDraw(); return true; }
  if(a==='suitsAgain'){ SU.i=0; SU.step=3; suitsDraw(); return true; }
  if(a==='suitsSave'){ const keep=Object.keys(COLORS).filter(c=>SU.keep[c]); if(!keep.length) return true;
    S.settings.suits=keep; SU=null; saveCache(); queueSettingsSave(); S.fitKey=''; closeSheet(); renderOutfits(); toast('Your colors are saved. Outfits now favor them near your face.',4000); return true; }
  if(a==='suitsOff'){ delete S.settings.suits; saveCache(); queueSettingsSave(); S.fitKey=''; renderOutfits(); openPalettes(); toast('Your colors are off.'); return true; }
  return false; }
// Custom palette: the person ticks any of the app's colors; saved as settings.paletteCustom.
let PCOL=null;
function openPaletteCustom(){
  PCOL=new Set(S.settings.paletteCustom||[]);
  openSheet(sheetHead('Custom palette')+`<p class="hint">Tick the colors to dress in, for example the colors a photographer suggests. Every outfit option is built from pieces in these colors; another color comes in only when you have nothing of that kind in them.</p>
   <div class="chips pcols">${Object.entries(COLORS).map(([k,v])=>`<button type="button" class="chip pcol" data-pcol="${k}" aria-pressed="${PCOL.has(k)}"><span class="sw" style="background:${v.hex}"></span>${colorName(k)}</button>`).join('')}</div>
   <p class="err" id="pc-err" role="alert"></p>
   <div class="row"><button class="btn primary" data-act="palsave">Use these colors</button><button class="btn ghost" data-act="palettes">Back</button></div>`);
}

/* ---------- weather sheet ---------- */
function openWxSheet(msg){
  const w=wxSet(); const cc=w.cc||((navigator.language||'').split('-')[1]||'CA').toUpperCase();
  const off=w.off||0;
  openSheet(sheetHead('Weather')+`
   <p class="hint">${wxOn()?'Now using: <b>'+esc(w.label||'your location')+'</b>.':'Pick where to check the forecast.'} <span>Outfits use the feels-like temperature and rain chance from now until 9 pm.</span></p>
   <button class="btn primary" data-wx="gps" style="justify-content:flex-start;padding:14px">Use my current location <span class="hint" style="color:inherit;opacity:.8;margin-left:auto">approximate</span></button>
   <div class="field"><label for="wx-q">Or postal code or city</label><div class="row" style="flex-wrap:nowrap"><input type="text" id="wx-q" value="${esc(w.mode==='place'?w.q||'':'')}" placeholder="e.g. M5V 3L9 or Toronto" autocomplete="postal-code" style="flex:1">
     <select id="wx-cc" aria-label="Country" style="width:auto">${COUNTRIES.map(([k,n])=>`<option value="${k}" ${k===cc?'selected':''}>${k}</option>`).join('')}</select></div>
     <button class="btn" data-wx="lookup">Use this place</button>
     <p class="hint">Canadian postal codes resolve to the first three characters (your neighbourhood area).</p></div>
   ${msg?`<p class="err">${esc(msg)}</p>`:''}
   <div class="field"><span class="lab">Temperature</span><div class="chips"><button class="chip" data-wx="units-C" aria-pressed="${!unitsF()}">°C</button><button class="chip" data-wx="units-F" aria-pressed="${unitsF()}">°F</button></div></div>
   <div class="field"><span class="lab">I usually feel</span><div class="chips" style="flex-wrap:wrap">${[[-3,'The cold'],[0,'Average'],[3,'Warm']].map(([v,l])=>`<button class="chip" data-wx="off${v}" aria-pressed="${off===v}">${l}</button>`).join('')}</div>
     <p class="hint">"The cold" treats the day as 3° colder when choosing layers; "Warm" as 3° warmer.</p></div>
   ${wxOn()?'<button class="btn ghost danger" data-wx="disable">Turn off weather advice</button>':''}
   <p class="hint">Forecast from <a href="https://open-meteo.com/" target="_blank" rel="noopener">Open-Meteo.com</a> (CC BY 4.0). Postal codes via Zippopotam.us. Saved in your own database: the place name and coordinates rounded to about 1 km. Canadian postal codes keep only the first three characters.</p>`);
}
async function wxAction(k){
  if(k==='edit'){ openWxSheet(); return; }
  if(k==='dismiss'){ saveWx({dismissed:true}); renderOutfits(); toast('Weather advice is off. Turn it on any time in Settings.',4500); return; }
  if(k==='disable'){ saveWx({on:false,dismissed:true}); WXC.data=null; closeSheet(); renderOutfits(); toast('Weather advice turned off.'); return; }
  if(k==='units-C'||k==='units-F'){ saveWx({units:k.slice(-1)}); openWxSheet(); renderOutfits(); return; }
  if(k.startsWith('off')){ saveWx({off:+k.slice(3)}); openWxSheet(); renderOutfits(); return; }
  if(k==='gps'){
    toast('Finding your area…',0);
    try{ const p=await getPosition(); saveWx(Object.assign({on:true,mode:'gps',label:'Your location',dismissed:false},p)); closeSheet(); toast('Checking the forecast…',0); await loadWeather(true); toast(WXC.err||'Outfits now follow today’s weather.'); }
    catch(e){ toast(''); $('#toastRoot').innerHTML=''; openWxSheet(e.friendly||'Location failed.'); }
    return;
  }
  if(k==='lookup'){
    const q=$('#wx-q')?.value||'', cc=$('#wx-cc')?.value||'CA';
    if(!q.trim()){ openWxSheet('Type a postal code or a city.'); return; }
    if(!S.online){ openWxSheet('You are offline.'); return; }
    toast('Looking it up…',0); const g=await geocode(q,cc); $('#toastRoot').innerHTML='';
    if(!g){ openWxSheet('Could not find "'+q.trim()+'" in '+cc+'. Try the city name instead.'); return; }
    saveWx({on:true,mode:'place',q:cc==='CA'&&/\d/.test(q)?q.replace(/\s/g,'').slice(0,3).toUpperCase():q.trim(),cc,lat:r2(g.lat),lon:r2(g.lon),label:g.label,dismissed:false}); closeSheet();
    toast('Checking the forecast…',0); await loadWeather(true); toast(WXC.err||'Using '+g.label+'.'); return;
  }
}
async function photoBlob(path){ const {data,error}=await sb.storage.from('photos').download(path); if(error||!data) throw {friendly:'Could not load the photo.'}; return data; }
async function aiBox(blob){ return callClaude('box',{image:await blobToBase64(await shrink(blob,768))}); }
async function scanGraphics(){
  if(S.busy) return; if(!canWrite()){ toast('You are offline.'); return; }
  const list=[...S.items.values()].filter(i=>isActive(i)&&i.photo&&['top','outerwear','onepiece'].includes(i.cat)&&typeof i.graphic!=='boolean');
  if(!list.length){ toast('All tops and jackets are already checked.'); return; }
  closeSheet(); S.busy=true; let n=0, found=0;
  for(const it of list){ job('Checking for logos '+(n+1)+' of '+list.length,n/list.length*100);
    try{ const blob=await photoBlob(it.photo); const r=await callClaude('graphic',{image:await blobToBase64(await shrink(blob,768))});
      if(r&&typeof r.graphic==='boolean'){ await patchItem(it.id,{graphic:r.graphic}); if(r.graphic) found++; } n++; }
    catch(e){ S.busy=false; job(''); toast(aiMsg(e),6000); return; } }
  S.busy=false; job(''); S.fitKey=''; renderAll(); toast('Checked '+n+'. '+found+' with a big logo, text or print; they are left out of Work unless your dress code allows it.',7000);
}
async function cropAll(){
  if(S.busy) return; if(!canWrite()){ toast('You are offline.'); return; }
  const list=[...S.items.values()].filter(i=>isActive(i)&&i.photo&&!i.box); if(!list.length){ toast('All photos are already cropped.'); return; }
  closeSheet(); S.busy=true; let n=0, miss=0;
  for(const it of list){
    toast('Cropping '+(n+miss+1)+' of '+list.length+'…',0);
    try{ const blob=await photoBlob(it.photo); const r=await aiBox(blob); const tmp={}; if(r&&await applyBox(tmp,blob,r.box)){ if(await patchItem(it.id,{thumb:tmp.thumb,box:tmp.box})) n++; else miss++; } else miss++; }
    catch(e){ S.busy=false; toast(aiMsg(e)+(n?' Cropped '+n+' so far.':''),7000); return; }
  }
  S.busy=false; S.fitKey=''; renderAll(); toast('Cropped '+n+' photo'+(n===1?'':'s')+'.'+(miss?' '+miss+' could not be read; open them to crop by hand or leave them.':''),6000);
}

/* ---------- actions ---------- */
// Adds one wear to each piece (count, last worn, laundry); used when logging and when pieces are added to a log.
// Every piece is saved at once and the screen is drawn once, by logWear (v1.66.1; one render per piece froze phones).
// "Wear this" shows the laundry in the outfit itself (f.wash) instead of a toast (v1.82.0).
let WEARING=null;
/* Placeholders in capitals ({A}): i18n.js turns {a} keys into patterns that would also match names people type ("My ...").
   One true fact about the outfit being logged, worked out before this wear is counted (v1.82.0, owner approved 2026-12-29).
   Rarest kind first, and not the kind shown last time when there is another. The app loads the latest 400 logged outfits,
   so "first time" says nothing past that. No price, no cost per wear. */
// A very long name is cut, so the button and the laundry line stay in the first screen on a small phone.
const factName=it=>{ const n=[...(isEx(it)?I18N.tr(it.name):it.name)]; return `<b>${esc(n.length>32?n.slice(0,30).join('').trimEnd()+'…':n.join(''))}</b>`; };
function wearFacts(list,day){ const log=allLog(), at=Date.parse(day), out=[], add=(k,t,v)=>out.push({k,h:I18N.t(t,v)}), main=list.filter(x=>['top','bottom','onepiece','outerwear','shoes'].includes(x.cat)), has=(e,x)=>(e.items||[]).includes(x.id);
  const back=main.filter(x=>x.lastWorn&&daysSince(x.lastWorn,at)>=60).sort((a,b)=>a.lastWorn<b.lastWorn?-1:1)[0];
  if(back) add('back','Back after {0} days: {A}',{0:Math.round(daysSince(back.lastWorn,at)),A:factName(back)});
  const mile=main.find(x=>[10,25,50,100].includes((x.worn||0)+1));
  if(mile) add('mile','Worn {0} times now: {A}',{0:mile.worn+1,A:factName(mile)});
  const a=main.find(x=>x.cat==='top'), b=main.find(x=>x.cat==='bottom');
  if(a&&b&&S.log.length<400&&log.length>=5&&log.some(e=>has(e,a))&&log.some(e=>has(e,b))&&!log.some(e=>has(e,a)&&has(e,b))) add('first','First time logged together: {A} and {B}',{A:factName(a),B:factName(b)});
  const c=main.filter(x=>x.price>0&&x.worn>0&&money(x.price/x.worn)!==money(x.price/(x.worn+1))).sort((x,y)=>y.price/y.worn/(y.worn+1)-x.price/x.worn/(x.worn+1))[0];
  if(c) add('cpw','{A}: now {B} per wear, down from {C}',{A:factName(c),B:esc(money(c.price/(c.worn+1))),C:esc(money(c.price/c.worn))});
  const n=new Set(log.filter(e=>e.date.slice(0,7)===day.slice(0,7)).flatMap(e=>e.items||[]).concat(list.map(x=>x.id)).filter(byId)).size;
  if(n>=8) add('month','{0} different pieces worn this month',{0:n});
  return out; }
function pickFact(list,day){ const fs=wearFacts(list,day); let last=null; try{ last=localStorage.getItem('wearcycle.fact'); }catch(e){}
  const f=fs.find(x=>x.k!==last)||fs[0]||null; try{ if(f) localStorage.setItem('wearcycle.fact',f.k); }catch(e){} return f; }
// The log of today was corrected: the fact and the laundry line may no longer hold.
function factsOff(){ for(const f of S.fits) if(f.worn){ f.fact=null; f.wash=null; } }
/* Month recap (v1.82.0): read from the log and the closet; each line shows only when it has something to say. No money. */
const monthName=(y,m)=>new Date(y,m,1).toLocaleDateString(I18N.locale,{month:'long'});
const monthKey=(y,m)=>y+'-'+String(m+1).padStart(2,'0');
// 3 logged outfits or more, and the whole month loaded (only the latest 400 outfits are).
function recapReady(y,m){ const k=monthKey(y,m), L=allLog(); if(L.filter(e=>e.date.startsWith(k)).length<3) return false;
  return S.log.length<400||k>S.log.reduce((a,e)=>e.date<a?e.date:a,'9999').slice(0,7); }
function recapOf(y,m){ const key=monthKey(y,m), log=allLog(), mine=log.filter(e=>e.date.startsWith(key)), n={};
  for(const e of mine) for(const id of new Set(e.items||[])) n[id]=(n[id]||0)+1;
  const items=allItems(), worn=Object.keys(n).map(byId).filter(Boolean).sort((a,b)=>n[b.id]-n[a.id]), made=i=>{ const c=typeof i.created==='number'?new Date(i.created).toISOString():String(i.created||''); return c.slice(0,7)<=key; };
  const back=worn.filter(it=>{ const d=log.filter(e=>(e.items||[]).includes(it.id)).map(e=>e.date).sort(), k=d.findIndex(x=>x.startsWith(key)); return k>0&&daysSince(d[k-1],Date.parse(d[k]))>=60; });
  // "of your N pieces": the active ones that were there that month, and any worn that month
  const of=items.filter(i=>n[i.id]||(isActive(i)&&made(i))).length;
  return {mine,n,worn,back,of,fixed:items.filter(i=>String(i.fixedOn||'').startsWith(key)),
    gone:items.filter(i=>(i.status==='donated'&&String(i.donatedOn||'').startsWith(key))||(i.status==='recycled'&&String(i.recycledOn||'').startsWith(key)))}; }
const recapMain=r=>r.worn.filter(i=>i.cat!=='socks'&&i.cat!=='underwear');
function monthSeen(){ const p=prevMonth(); try{ localStorage.setItem('wearcycle.monthOff',monthKey(p.getFullYear(),p.getMonth())); }catch(e){} }
let RC=null;
function openRecap(y,m){ RC={y,m}; const p=prevMonth(); if(monthKey(y,m)===monthKey(p.getFullYear(),p.getMonth())) monthSeen();
  const r=recapOf(y,m), main=recapMain(r), top=main[0], T=I18N.t, nm=i=>isEx(i)?I18N.tr(i.name):i.name;
  const pic=it=>`<span class="rc-p">${smallPic(it)}</span>`, names=l=>l.length>4?T('{A} and {0} more',{A:l.slice(0,3).map(nm).join(', '),0:l.length-3}):l.map(nm).join(', ');
  const line=(l,items,t)=>`<li class="rc-l"><span class="rc-ps" aria-hidden="true">${items.slice(0,2).map(pic).join('')}</span><span><b>${l}</b><span data-notr>${esc(t)}</span></span></li>`;
  openSheet(`<div class="sheet-h"><h3 data-notr>${esc(T('Your {A}',{A:monthName(y,m)}))}</h3><span class="spacer"></span><button class="iconbtn" data-close aria-label="Close">${CLOSE_ICON}</button></div>
   <p class="rc-big" data-notr><b>${r.worn.length}</b><span>${esc(T('of your {0} pieces worn, in {1} outfits',{0:r.of,1:r.mine.length}))}</span></p>
   <div class="rc-wall" aria-hidden="true">${main.slice(0,12).map(pic).join('')}</div>
   <ul class="rc-list">${top&&r.n[top.id]>1?line('Most worn piece',[top],T('{A}, {0} times',{A:nm(top),0:r.n[top.id]})):''}
   ${r.back.length?line('Back in rotation',r.back,T('{A}, after 60 days or more',{A:names(r.back)})):''}
   ${r.fixed.length?line('Repaired',r.fixed,names(r.fixed)):''}
   ${r.gone.length?line('Passed on',r.gone,names(r.gone)):''}</ul>
   <div class="row sheet-actions rc-act"><button class="btn primary" data-act="shareMonth">${SHARE_ICON}Share my month</button><button class="btn ghost" data-close>Close</button></div>`); setTimeout(hydrateCuts,0); }
// The month as a 1080x1920 picture: light palette and fonts of the outfit picture; text starts under the top 14%.
async function monthImage(y,m){ const {W,H,M}=SHARE, cv=document.createElement('canvas'); cv.width=W; cv.height=H; const g=cv.getContext('2d'), cw=W-2*M, T=I18N.t;
  const r=recapOf(y,m), main=recapMain(r), top=main[0], title=T('My {A}',{A:monthName(y,m)}), num=String(r.worn.length);
  try{ await Promise.race([Promise.all([document.fonts.load('800 120px "Big Shoulders Display"',title+num),document.fonts.load('600 40px Figtree')]),new Promise(z=>setTimeout(z,2000))]); }catch(e){}
  g.fillStyle=SHARE.bg; g.fillRect(0,0,W,H); g.fillStyle=SHARE.ink; g.textBaseline='alphabetic';
  let size=128; g.font=`800 ${size}px ${SHARE.disp}`; while(size>64&&g.measureText(title).width>cw){ size-=4; g.font=`800 ${size}px ${SHARE.disp}`; }
  const ty=276+Math.ceil(g.measureText(title).actualBoundingBoxAscent); g.fillText(title,M,ty);
  g.font=`800 300px ${SHARE.disp}`; const mn=g.measureText(num), ny=ty+64+Math.ceil(mn.actualBoundingBoxAscent); g.fillText(num,M-Math.max(0,-Math.floor(mn.actualBoundingBoxLeft)),ny);
  g.font='600 40px '+SHARE.body; let yy=ny+72; const text=[T('of my {0} pieces worn, in {1} outfits',{0:r.of,1:r.mine.length})].concat(top&&r.n[top.id]>1?[T('Most worn: {A}',{A:isEx(top)?I18N.tr(top.name):top.name})]:[]);
  text.forEach((t,k)=>shareLines(g,t,cw,2).forEach(l=>{ g.fillText(l,M,yy); yy+=52; }));
  // 4 across; as many rows (up to 3) as there are pieces, no larger than the room above the logo
  const gap=20, top0=yy+8, foot=1690, l=main.slice(0,12), rows=Math.max(1,Math.ceil(l.length/4)), sz=Math.min(Math.floor((cw-3*gap)/4),Math.floor((foot-40-top0-(rows-1)*gap)/rows)), pics=await Promise.all(l.map(it=>pieceImage(it,sz)));
  l.forEach((it,k)=>{ const x=M+(k%4)*(sz+gap), y0=top0+Math.floor(k/4)*(sz+gap), p=pics[k]; shareCanvas(g,x,y0,sz,sz,24); if(p) p.fitted=!!it.box; shareDraw(g,p,x,y0,sz,sz,24); });
  const logo=await loadImg('icons/logo-icon.svg'); if(logo) g.drawImage(logo,M,foot,72,72);
  g.font=`800 56px ${SHARE.disp}`; g.fillStyle=SHARE.ink; g.fillText('WEARCYCLE',M+92,foot+56);
  return new Promise(z=>cv.toBlob(z,'image/png')); }
function shareMonth(){ if(RC) return sharePng(()=>monthImage(RC.y,RC.m),'wearcycle-month.png',I18N.t('My {A}',{A:monthName(RC.y,RC.m)})); }
async function countWears(list,day,occ){
  const washed=[], jobs=[];
  for(const it of list){ const p={worn:(it.worn||0)+1,lastWorn:(it.lastWorn&&it.lastWorn>day)?it.lastWorn:day,wearsSinceCheck:(it.wearsSinceCheck||0)+1,wearsSinceWash:(it.wearsSinceWash||0)+1};
    const we=washEvery(it);
    if(laundryOn()&&we>0&&!it.dirty&&(p.wearsSinceWash>=we||(occ==='sport'&&!NOWASH.includes(it.cat)))){ p.dirty=true; p.dirtyOn=day; washed.push(it.name); }
    jobs.push(patchItem(it.id,p,true)); }
  await Promise.all(jobs);
  if(WEARING) WEARING.wash=washed; else if(washed.length) setTimeout(()=>toast('To the wash: '+washed.join(', ')+'. They return to suggestions when you mark them clean in Closet.',6500),900);
}
// Takes one wear off a piece that was logged but not worn (count, last worn, laundry if that wear sent it to the wash).
async function uncountWear(it,day,quiet){
  const wsw=Math.max(0,(it.wearsSinceWash||0)-1); const undirty=it.dirty&&it.dirtyOn===day&&wsw<washEvery(it);
  const last=allLog().filter(x=>(x.items||[]).includes(it.id)).map(x=>x.date).sort().pop();
  await patchItem(it.id,Object.assign({worn:Math.max(0,(it.worn||0)-1),wearsSinceCheck:Math.max(0,(it.wearsSinceCheck||0)-1),wearsSinceWash:wsw,lastWorn:last||null},undirty?{dirty:false,dirtyOn:undefined}:{}),quiet);
}
async function logWear(list,day,occ){
  const ids=list.map(x=>x.id); const real=ids.filter(id=>!String(id).startsWith('ex-'));
  if(real.length&&!canWrite()){ toast('You are offline. Logging needs a connection.'); return false; }
  const entry={date:day,occ,items:ids};
  // The log row and the wear counts are saved side by side (v1.69.2); before, the row waited for the counts.
  const [ins]=await Promise.all([real.length?sb.from('wears').insert(entry).select('id'):null,countWears(list,day,occ)]);
  if(!real.length) S.exLog.unshift(entry);
  else { const {data,error}=ins; if(error){ toast('Could not log the outfit: '+error.message,4500); return false; }
    const row=Array.isArray(data)?data[0]:data; if(row&&row.id!=null) entry.id=row.id; S.log.unshift(entry); saveCache(); }
  S.fitKey=fitKeyNow(); renderAll(); return true;
}
async function wear(i){
  const f=S.fits[i]; if(!f||f.worn) return;
  const o=hydrate(f.ids), l=coreOf(o).concat(o.acc); f.fact=pickFact(l,todayISO()); f.wash=null; f.worn=true; WEARING=f; renderOutfits();
  const foc=()=>{ const b=document.querySelector('.fit.hero .worn-ok'); if(b&&(!document.activeElement||document.activeElement===document.body)) b.focus({preventScroll:true}); }; foc();
  let ok=false; try{ ok=await logWear(l,todayISO(),S.occ); } finally { WEARING=null; }
  if(!ok){ f.worn=false; f.fact=null; f.wash=null; renderOutfits(); return; }
  foc(); // each redraw replaces the button
  // said to screen readers only: the screen shows it in place of the toast
  $('#toastRoot').innerHTML=`<span class="sr" data-notr>${esc(I18N.tr('You’re set for today'))}. ${f.fact?f.fact.h:''}</span>`;
}
/* Log any combination: starts from the outfit on screen, then pick or unpick pieces from the closet. */
let LG=null;
function yesterdayISO(){ const d=new Date(Date.now()-DAY); return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0'); }
function openLog(empty,day){
  const f=S.fits[S.sel]; const o=f&&!empty?hydrate(f.ids):null; day=day||todayISO();
  LG={day,occ:day===todayISO()?S.occ:occForDay(new Date(Date.now()-DAY)),sel:new Set(o?coreOf(o).concat(o.acc).map(x=>x.id):[]),adding:!!empty}; LG.first=new Set(LG.sel); drawLog();
}
function drawLog(){ setTimeout(hydrateCuts,0); // the picks show cut-outs (Phase 12)
  const items=allItems().filter(isActive); const groups=CATS.map(c=>[c,items.filter(i=>i.cat===c.id)]).filter(([c,l])=>l.length);
  openSheet(sheetHead(LG.edit?'Correct what I wore':'What I wore')+`
   <p class="hint">${LG.edit?'Shows what you logged. Tap pieces to add or remove them, then save. Wear counts are corrected.':LG.day!==todayISO()?'Tap what you wore yesterday, then log it.':LG.adding?'Tap what else you are wearing today, then log it.':'Starts with the outfit on screen. Tap pieces to add or remove them, then log.'}</p>
   ${LG.edit?'':`<div class="field"><span class="lab">Day</span><div class="chips"><button class="chip" data-lgday="${todayISO()}" aria-pressed="${LG.day===todayISO()}">Today</button><button class="chip" data-lgday="${yesterdayISO()}" aria-pressed="${LG.day===yesterdayISO()}">Yesterday</button></div></div>`}
   <div class="field"><span class="lab">Occasion</span><div class="chips" style="flex-wrap:wrap">${OCCASIONS.map(o=>`<button class="chip" data-lgocc="${o.id}" aria-pressed="${LG.occ===o.id}">${o.label}</button>`).join('')}</div></div>
   ${groups.map(([c,l])=>`<div class="field"><span class="lab">${esc(c.label)}</span><div class="pickrow">${l.slice().sort((a,b)=>(LG.first.has(b.id)?1:0)-(LG.first.has(a.id)?1:0)).map(it=>`<button class="pick" data-lgit="${esc(it.id)}" aria-pressed="${LG.sel.has(it.id)}" aria-label="${esc(it.name)}"><span class="mini${it.cut||!thumbSrc(it)?' studio':''}">${smallPic(it)}</span><span class="pn">${esc(it.name)}</span></button>`).join('')}</div></div>`).join('')}
   <div class="row sheet-actions">${LG.edit?`<button class="btn primary" data-lgsave>${LG.sel.size?'Save changes':'Remove this log'}</button>`:`<button class="btn primary" data-lgsave ${LG.sel.size?'':'disabled'}>Log ${LG.sel.size} piece${LG.sel.size===1?'':'s'}</button>`}<button class="btn ghost" data-close>Cancel</button></div>`);
}
async function saveLog(){
  const list=[...LG.sel].map(byId).filter(Boolean); if(!list.length) return;
  const day=LG.day, occ=LG.occ; closeSheet();
  if(!await logWear(list,day,occ)) return;
  if(day===todayISO()){ toast('Logged '+list.length+' piece'+(list.length===1?'':'s')+' for today.'); return; }
  S.fitKey=''; FITS_SEEN.clear(); S.ideas=null; renderOutfits();
  toast(list.length===1?"Logged 1 piece for yesterday. Today's ideas updated.":"Logged "+list.length+" pieces for yesterday. Today's ideas updated.");
}
function todayLine(){
  const es=allLog().filter(e=>e.date===todayISO()); if(!es.length) return '';
  const names=[...new Set(es.flatMap(e=>e.items))].map(byId).filter(Boolean).filter(i=>!ACCESSORY.includes(i.cat)).map(i=>i.name);
  const all=[...new Set(es.flatMap(e=>e.items))].map(byId).filter(Boolean);
  return `<div class="todaystrip"><b>Wearing today</b><button class="tc-row" data-act="todaylog" aria-label="Logged today: ${esc(names.join(', ')||es.length+' outfit')}">${all.slice(0,8).map(it=>`<span class="tc-th">${smallPic(it)}</span>`).join('')}</button><button class="btn sm" data-act="todaylog">Edit</button></div>`;
}
// An edited outfit remembers the suggestion it came from, so it can go back.
function editedFit(f,o){ const r=scoreOutfit(o,S.occ,ctx()); return {ids:idsOf(o),score:r.score,reasons:r.reasons,style:r.style,rank:f.rank,edited:true,orig:f.orig||f}; }
// Tapping a piece shows it large with its name; swapping is an explicit button (it changes the outfit).
function pieceIn(o,slot){ return slot.startsWith('acc')?o.acc[+slot.slice(3)]:o[slot]; }
/* Browsing in the preview changes nothing (v1.81.0, owner 2026-12-29): the arrows step PV, a copy of the outfit, and
   "Use this piece" puts it in the outfit. Cancel, Close and Escape leave the outfit as it was. */
let PV=null; // {i,slot,ids}: the outfit with the piece on show, once an arrow was used
function openPiece(i,slot,again){
  if(!again) PV=null;
  const f0=S.fits[i]; if(!f0) return; const ids=PV?PV.ids:f0.ids, po=hydrate(ids), it=pieceIn(po,slot); if(!it) return;
  const src=thumbSrc(it), worn=it.worn||0;
  const big=it.cut?`<img data-cut="${esc(it.id)}" src="${esc(src)}" alt="${esc(it.name)}">`:(src?`<img ${it.photo&&!isEx(it)?`data-pick="${esc(it.id)}"`:''} src="${esc(src)}" alt="${esc(it.name)}">`:glyph(it));
  const pager=(()=>{ const opts=swapOpts(po,slot); if(opts.length<2) return ''; const k=opts.findIndex(x=>x.id===it.id);
     return `<div class="ppager"><button type="button" class="ppg" data-pstep="-1" data-pi="${i}" data-slot="${esc(slot)}" aria-label="Previous option">${CHEV_L}</button><span class="pcount" aria-live="polite">${k<0?'':(k+1)+' of '+opts.length}</span><button type="button" class="ppg" data-pstep="1" data-pi="${i}" data-slot="${esc(slot)}" aria-label="Next option">${CHEV_R}</button></div>`; })();
  const html=sheetHead(esc(it.name))+`<div class="gbody"><div class="gmedia">
   ${it.cut||it.photo||src?`<div class="gpic zoomable ${it.cut?'studio':''}" data-view="${esc(it.id)}" role="button" aria-label="See full size">${big}<span class="zoomhint" aria-hidden="true">${ZOOM_ICON}</span></div>`:`<div class="gpic studio">${big}</div>`}
   ${pager}</div><div class="gside">
   <p class="ginfo">${esc(CAT[it.cat].label)} · ${COND[it.cond??4]} · ${worn===1?'Worn 1 time':'Worn '+worn+' times'}${it.lastWorn?' · '+'Last worn '+esc(it.lastWorn):''}</p>
   ${it.notes?`<p class="hint" style="margin:0">${esc(it.notes)}</p>`:''}
   ${S.fits[i]&&S.fits[i].worn?(loggedToday(it.id)?`<button class="linkbtn" data-punlog="${esc(it.id)}">I did not wear it today: remove it from today's log</button>`:'')
     :`${slot==='outer'&&!po.coat&&swapOpts(po,'coat').length?`<button class="btn" data-pcoat="${i}">Add a coat over it</button>`:''}${DROPPABLE(slot,po)?`<button class="linkbtn" data-pdrop="${i}" data-slot="${esc(slot)}">Not wearing it: leave it out of this outfit</button>`:''}`}</div></div>
   ${pager||!isEx(it)?`<div class="row sheet-actions">${pager?`<button class="btn primary" data-puse="${i}" ${PV&&idsKey(ids)!==idsKey(f0.ids)?'':'disabled'}>Use this piece</button><button class="btn ghost" data-close>Cancel</button>`:''}${isEx(it)?'':`<button class="btn${pager?' ghost':''}" data-edit="${esc(it.id)}">Open item</button>`}</div>`:''}`;
  const sh=again&&$('#sheetRoot').innerHTML?document.querySelector('#sheetRoot .sheet'):null;
  if(sh) sh.innerHTML=html; else openSheet(html,'gsheet');
  setTimeout(()=>{ hydrateCuts(); const im=document.querySelector('#sheetRoot .gpic img[data-pick]'); if(im) upPic(im); },0);
}
// Pieces that can be left out of an outfit: accessories (bag, scarf, hat, watch, belt, socks), the outer layer and
// the t-shirt underneath. Top, bottom and shoes are the outfit itself; swap those instead.
// The shirt worn open over a t-shirt (or a hoodie over one) can be left out too: the t-shirt then becomes the top.
const DROPPABLE=(slot,o)=>slot.startsWith('acc')||slot==='outer'||slot==='coat'||slot==='under'||(slot==='top'&&!!(o&&o.under));
function dropPiece(i,slot){
  const f=S.fits[i]; if(!f||f.worn) return; const o=hydrate(f.ids); let gone=null;
  if(slot.startsWith('acc')){ const k=+slot.slice(3); gone=o.acc[k]; o.acc.splice(k,1); }
  else if(slot==='top'&&o.under){ gone=o.top; o.top=o.under; delete o.under; }
  else if(slot==='outer'&&o.coat){ gone=o.outer; o.outer=o.coat; delete o.coat; } // the coat alone stays
  else { gone=o[slot]; delete o[slot]; }
  if(!gone) return; S.fits[i]=editedFit(f,o); closeSheet(); renderOutfits();
  toast(gone.name+' left out. Wear this logs only the pieces shown; Back to suggestion brings it back.',5500);
}
// Today's log as a list: tap Remove on anything you did not actually wear (a bag, a scarf...).
// Today's log opens the "What I wore" picker with what was logged: tap to add or remove, then save.
function openTodayLog(){ const e=allLog().find(x=>x.date===todayISO()); if(e) openLogEdit(e); else closeSheet(); }
function openLogEdit(e){ LG={day:e.date,occ:e.occ,sel:new Set(e.items||[]),first:new Set(e.items||[]),edit:e}; drawLog(); }
async function saveLogEdit(){
  const e=LG.edit, items=[...LG.sel].filter(id=>byId(id)), before=new Set(e.items||[]);
  const added=items.filter(id=>!before.has(id)).map(byId), removed=[...before].filter(id=>!LG.sel.has(id)).map(byId).filter(Boolean);
  const real=items.concat([...before]).some(id=>!String(id).startsWith('ex-'));
  if(real&&!canWrite()){ toast('You are offline.'); return; }
  // v1.69.2: the sheet closes and the screen changes at once; if the server refuses, the log goes back as it was.
  // The pieces' counts are saved after the server accepts, side by side.
  const day=e.date, occ=LG.occ, was={items:e.items,occ:e.occ}, log0=S.log, ex0=S.exLog, worn0=S.fits.map(f=>f.worn); if(day===todayISO()) factsOff(); closeSheet();
  if(items.length){ e.items=items; e.occ=occ; } else { S.log=S.log.filter(x=>x!==e); S.exLog=S.exLog.filter(x=>x!==e); for(const f of S.fits) if(f.worn&&day===todayISO()) f.worn=false; }
  S.fitKey=fitKeyNow(); renderAll(); toast('Saving…',0);
  if(real){ let q=items.length?sb.from('wears').update({items,occ}):sb.from('wears').delete(); q=e.id!=null?q.eq('id',e.id):q.eq('date',e.date).eq('occ',was.occ);
    const {error}=await q; if(error){ e.items=was.items; e.occ=was.occ; S.log=log0; S.exLog=ex0; S.fits.forEach((f,i)=>{ f.worn=worn0[i]; }); S.fitKey=fitKeyNow(); renderAll(); toast('Could not change the log: '+error.message,4500); return; } }
  await Promise.all(removed.map(it=>uncountWear(byId(it.id),day,true)).concat(added.length?[countWears(added,day,occ)]:[]));
  saveCache(); S.fitKey=fitKeyNow(); renderAll();
  toast(items.length?'Log updated: '+items.length+' piece'+(items.length===1?'':'s')+'.':'Log removed.');
}
function loggedToday(id){ return allLog().some(e=>e.date===todayISO()&&(e.items||[]).includes(id)); }
document.addEventListener('click',e=>{ if(!UNDO||!e.target.closest||!e.target.closest('[data-undo]')) return; const f=UNDO; UNDO=null; clearTimeout(toast.t); $('#toastRoot').innerHTML=''; f(); });
// Takes one piece out of today's log (it was suggested and logged, but not worn): fixes the entry and the piece's counts.
async function unlogPiece(id){
  const e=allLog().find(x=>x.date===todayISO()&&(x.items||[]).includes(id)); const it=byId(id); if(!e||!it) return;
  const items=e.items.filter(x=>x!==id), real=!String(id).startsWith('ex-');
  if(real){ if(!canWrite()){ toast('You are offline.'); return; }
    let q=items.length?sb.from('wears').update({items}):sb.from('wears').delete(); q=e.id!=null?q.eq('id',e.id):q.eq('date',e.date).eq('occ',e.occ);
    const {error}=await q; if(error){ toast('Could not change the log: '+error.message,4500); return; } }
  if(items.length) e.items=items; else { S.log=S.log.filter(x=>x!==e); S.exLog=S.exLog.filter(x=>x!==e); }
  factsOff();
  await uncountWear(it,todayISO());
  saveCache(); renderAll(); if(document.querySelector('#sheetRoot [data-punlog]')&&allLog().some(x=>x.date===todayISO())) openTodayLog(); else closeSheet(); toast(it.name+' removed from today\u2019s log.');
}
// The pieces that can take this spot, in the order the preview steps through them.
// Every belt you could wear today (available, in good enough condition): those set for the occasion first, each group
// best match first. Outfits still pick from the occasion's belts; stepping and adding can reach any of them.
function beltOpts(o){ const L=WardrobeLogic, min=Math.min(3,OCC[S.occ].min);
  const all=allItems().filter(i=>i.cat==='belt'&&L.available(i,S.occ)&&(i.cond??4)>=min);
  const fit=a=>L.beltFit(o,a,S.occ).s, by=(a,b)=>fit(b)-fit(a);
  const set=all.filter(i=>effectiveOccasions(i).includes(S.occ)).sort(by); return set.concat(all.filter(i=>!set.includes(i)).sort(by)); }
function swapOpts(o,slot){
  if(slot.startsWith('acc')){ const cur=o.acc[+slot.slice(3)]; if(!cur) return []; return cur.cat==='belt'?beltOpts(o):eligible(allItems(),S.occ).filter(x=>x.cat===cur.cat); }
  // Tops are listed as if worn without the layer underneath, so the list stays the same while stepping
  // (otherwise a sweater that brings a t-shirt would narrow it to tops worn over one).
  if(slot==='top'){ const o0=Object.assign({},o); delete o0.under; return swapCandidates(o0,'top',allItems(),S.occ,ctx()); }
  return swapCandidates(o,slot,allItems(),S.occ,ctx());
}
// The outfit with the next or previous piece in this spot; null when there is no other.
function stepPiece(ids,slot,dir){
  dir=dir===-1?-1:1; const step=(list,id)=>{ const n=list.length, k=list.findIndex(x=>x.id===id); return list[((k<0?(dir>0?-1:0):k)+dir+n)%n]; };
  const o=hydrate(ids), cur=pieceIn(o,slot); if(!cur) return null;
  const opts=swapOpts(o,slot); if(opts.length<2) return null;
  const nx=step(opts,cur.id);
  if(slot.startsWith('acc')){ o.acc[+slot.slice(3)]=nx; return o; }
  o[slot]=nx;
  if(slot==='top'&&o.under&&(!layeredOver(o.top)||o.under.id===o.top.id)) delete o.under; // a plain top is worn on its own
  if(slot==='top'&&needsBase(o.top)&&!o.under){ const u=swapCandidates(o,'under',allItems(),S.occ,ctx())[0]; if(u) o.under=u; }
  return o;
}
function usePiece(i){ const f=S.fits[i]; if(!f||!PV||PV.i!==i) return; const {ids,slot}=PV; PV=null;
  const nf=editedFit(f,hydrate(ids)); S.fits[i]=nf; closeSheet(); renderOutfits();
  const at=document.querySelector(`#fits [data-swap="${i}"][data-slot="${slot}"]`); if(at) at.focus({preventScroll:true});
  toast('Outfit changed.',6000,()=>{ if(S.fits[i]===nf){ S.fits[i]=f; renderOutfits(); } }); }
function loadExamples(){
  const d=n=>new Date(Date.now()-n*DAY).toISOString().slice(0,10);
  const mk=(id,name,cat,colors,formality,occ,cond,lw,extra)=>Object.assign({id:'ex-'+id,name,cat,colors,formality,occ,cond,lastWorn:lw==null?undefined:d(lw),created:d(400),lastCheck:d(60),worn:12,wearsSinceCheck:4,status:'active'},extra||{});
  S.examples=[
    mk(1,'White oxford shirt','top',['white'],3,['work','out'],5,6), mk(2,'Light blue shirt','top',['lightblue'],3,['work'],4,2),
    mk(3,'Navy polo','top',['navy'],2,['work','out'],4,9), mk(4,'Burgundy knit','top',['burgundy'],3,['out','work'],5,20),
    mk(5,'Grey tee','top',['grey'],1,['home','sport'],3,1), mk(6,'Khaki chinos','bottom',['khaki'],3,['work','out'],4,3),
    mk(7,'Navy trousers','bottom',['navy'],3,['work'],5,8), mk(8,'Dark jeans','bottom',['denim'],2,['out'],4,5),
    mk(9,'Black joggers','bottom',['black'],1,['sport','home'],4,4), mk(10,'Brown leather shoes','shoes',['brown'],3,['work','out'],4,3),
    mk(11,'White sneakers','shoes',['white'],2,['out','work'],4,5), mk(12,'Running shoes','shoes',['grey','orange'],1,['sport'],3,4,{wearsSinceCheck:31}),
    mk(13,'Brown belt','belt',['brown'],3,['work','out'],4,3), mk(27,'Black leather belt','belt',['black'],3,['work'],5,9), mk(14,'Steel watch','watch',['grey'],3,['work','out'],5,1),
    mk(15,'Navy blazer','outerwear',['navy'],4,['work','out'],5,12), mk(16,'Old work jeans','bottom',['denim'],1,['chores'],2,30),
    mk(17,'Stained paint tee','top',['white'],1,['chores'],1,40), mk(18,'Green rain jacket','outerwear',['green'],2,['out','chores'],3,90,{lastCheck:d(250)}),
    mk(19,'Teal swim shorts','bottom',['teal'],1,['sport'],4,420), mk(20,'Plaid button-up shirt','top',['red','navy'],2,['out'],5,10),
    mk(21,'White t-shirt','top',['white'],1,['out','home'],5,7), mk(22,'Black t-shirt','top',['black'],1,['out','home'],4,4),
    mk(23,'Navy dress socks','socks',['navy'],3,['work','out'],4,3), mk(24,'Brown dress socks','socks',['brown'],3,['work','out'],4,6),
    mk(28,'White dress shirt','top',['white'],4,['formal'],5,40), mk(29,'Navy suit trousers','bottom',['navy'],5,['formal'],5,40), mk(30,'Black oxford shoes','shoes',['black'],5,['formal'],5,40),
    mk(25,'White athletic socks','socks',['white'],1,['sport','home','chores'],3,2), mk(26,'Burgundy patterned socks','socks',['burgundy','navy'],2,['out'],5,15)];
  renderAll(); if(!S.demo) toast('Example closet loaded. It is not saved.'); // the demo has its own bar, and the toast covered Wear this
}
async function confirmAll(){
  if(S.busy) return;
  if(!canWrite()){ toast('You are offline. Changes need a connection.'); return; }
  const list=allItems().filter(i=>i.review && isActive(i));
  const ready=list.filter(i=>(i.colors||[]).length && i.name);
  const skipped=list.length-ready.length;
  S.busy=true; renderCloset(); toast('Saving…',0);
  // v1.69.2: side by side, one redraw (was one piece after another, each redrawing the app)
  const n=(await Promise.all(ready.map(it=>patchItem(it.id,{review:false},true)))).filter(Boolean).length;
  S.busy=false; renderAll();
  toast('Confirmed '+n+' item'+(n===1?'':'s')+'.'+(skipped?' '+skipped+' still need a color or name; open them to finish.':''),6000);
}
function goTab(tab){
  const shopBack=tab==='shop'&&S.tab!=='shop'&&!shopWide()&&!!S.shopSec; if(shopBack) S.shopSec=null;
  S.tab=tab; if(tab!=='outfits') guard();
  for(const b of document.querySelectorAll('nav.tabs button')){ if(b.dataset.tab===tab) b.setAttribute('aria-current','page'); else b.removeAttribute('aria-current'); }
  if(STALE.has(tab)){ STALE.delete(tab); LAZYTAB[tab](); } else if(shopBack) renderShop();
  for(const s of document.querySelectorAll('section.tab')) s.hidden=s.id!=='tab-'+tab;
  renderStatus(); window.scrollTo(0,0);
  if(tab==='outfits'){ fitLooks(); fitKit(); } // sized again here: a resize or rotation while Outfits was hidden could not measure it
}

document.addEventListener('click',async e=>{
  const del=e.target.closest('[data-look-del]');
  if(del){ const id=del.dataset.lookDel, st=styleSet(); S.settings.looks=looks().filter(l=>l.id!==id); if(S.settings.haveFor) delete S.settings.haveFor[id]; st.pick=st.pick.filter(k=>k!==id); st.work=st.work.filter(k=>k!==id);
    saveCache(); queueSettingsSave(); S.fitKey=''; openStyles(); renderAll(); toast('Look removed.'); return; }
  // full-size viewer
  const vb=e.target.closest('[data-vclose],[data-vmode],[data-vzoom]');
  if(vb){ const d=vb.dataset; if(d.vclose!==undefined) history.back();
    else if(d.vmode){ VW.mode=d.vmode; document.querySelectorAll('[data-vmode]').forEach(b=>b.setAttribute('aria-pressed',b.dataset.vmode===VW.mode)); viewerLoad(); }
    else { const z=+d.vzoom; z===0?viewerSet(1,0,0):zoomAt(VW.s*(z>0?1.5:1/1.5),0,0); } return; }
  const vw=e.target.closest('[data-view]'); if(vw&&!e.target.closest('button')){ openViewer(vw.dataset.view); return; }
  const t=e.target.closest('button,[data-scrim]'); if(!t) return;
  if(t.dataset.sjump){ setJump(t.dataset.sjump,e.detail===0); return; }
  if(Date.now()-swiped<400 && t.closest('[data-swipe],.lb-track')) return;
  const ds=t.dataset;
  // camera overlay
  if(ds.cam){
    if(ds.cam==='shoot') shoot();
    else if(ds.cam==='done') closeCamera(CAM.shots);
    else if(ds.cam==='tipsok'){ LS.set('wearcycle.camTips',true); CAM.tips=false; drawCamera(); if(!CAM.stream) startStream(); }
    else if(ds.cam==='tips'){ CAM.tips=true; drawCamera(); }
    else if(ds.cam==='cancel') camCancel();
    else if(ds.cam==='discard') closeCamera([]);
    else if(ds.cam==='keep'){ CAM.ask=false; drawCamera(); }
    else if(ds.cam==='flip'){ CAM.facing=CAM.facing==='environment'?'user':'environment'; startStream(); }
    else if(ds.cam==='torch') setTorch(!CAM.torchOn);
    else if(ds.cam==='gallery'&&CAM.mode==='look'){ const r=CAM.resolve; CAM.resolve=null; stopStream(); $('#camRoot').innerHTML=''; r(await pickFiles(false)); }
    else if(ds.cam==='gallery'){ const mode=CAM.mode; closeCamera(CAM.shots); const files=await pickFiles(mode==='batch'); if(mode==='batch') addPhotos(files); else if(files[0]) (ED?editorSetPhoto:checkSetPhoto)(files[0]); }
    return;
  }
  if(ds.toastx){ clearTimeout(toast.t); $('#toastRoot').innerHTML=''; return; }
  if(ds.scrim && e.target===t){ closeSheet(); return; }
  if(ds.close!==undefined){ closeSheet(); return; }
  // Reminders: an action taken in the sheet closes it first; after Themed outfits or Not yet, focus returns to the line.
  if(t.closest('.remsheet')&&(ds.themeOcc||ds.laundryGo||ds.act==='allClean'||ds.act==='washSnooze')){ closeSheet(); if(!ds.laundryGo) setTimeout(()=>{ const r=$('.remline'); if(r) r.focus(); },0); }
  if(ds.tab){ goTab(ds.tab); return; }
  if(ds.tabGo){ goTab(ds.tabGo); return; }
  if(ds.laundryGo){ S.cat='laundry'; goTab('closet'); renderCloset(); return; }
  if(ds.themeOcc||ds.themeGo){ S.theme=ds.themeOcc||ds.themeGo; S.occ='out'; S.seed=0; S.fitKey=''; if(ds.themeGo) goTab('outfits'); renderOutfits(); window.scrollTo(0,0); return; }
  if(ds.holTog){ const off=holidaysOff(), k=ds.holTog; S.settings.holidaysOff=off.includes(k)?off.filter(x=>x!==k):off.concat([k]); saveCache(); queueSettingsSave(); S.fitKey=''; renderAll(); const b_=document.querySelector(`[data-hol-tog="${k}"]`); if(b_) b_.setAttribute('aria-pressed',String(!S.settings.holidaysOff.includes(k))); return; }
  if(ds.pinsee){ pinSee(ds.pinsee); return; }
  if(ds.unpin!==undefined){ S.pin=null; S.fitKey=''; renderOutfits(); return; }
  if(ds.occ){ if(t.closest('#sheetRoot')) closeSheet(); keepFits(); S.theme=undefined; S.occ=ds.occ; S.seed=0; if(!S.when) LS.set('wearcycle.occ',{day:todayISO(),occ:S.occ}); refit(); return; }
  if(t.id==='shuffleBtn'){ newIdeas(); return; }
  if(DI&&$('#sheetRoot').innerHTML){
    if(ds.dday){ DI.day=ds.dday; drawDiary(); return; }
    if(ds.dmonth){ let m=DI.m+(+ds.dmonth), y=DI.y; if(m<0){m=11;y--;} if(m>11){m=0;y++;} DI.y=y; DI.m=m; drawDiary(); return; }
    if(ds.dedit!==undefined){ const e=allLog().filter(x=>x.date===DI.day)[+ds.dedit]; if(e){ DI=null; openLogEdit(e); } return; }
    if(ds.dremove!==undefined){ const es=allLog().filter(e=>e.date===DI.day); const e=es[+ds.dremove]; if(e){ if(ds.confirm==='1'||t.dataset.armed){ removeWear(e); } else { t.dataset.armed='1'; t.textContent='Tap again to remove'; } } return; }
  }
  if(ds.dept){ S.settings.dept=ds.dept; setDept(ds.dept); saveCache(); queueSettingsSave(); ideasState.list=null; renderAll(); document.querySelectorAll('[data-dept]').forEach(b=>b.setAttribute('aria-pressed',b.dataset.dept===ds.dept)); return; }
  if(ds.wcode){ S.settings.work={code:ds.wcode}; setDressCode(S.settings.work); saveCache(); queueSettingsSave(); S.fitKey=''; renderAll(); if($('#sheetRoot').innerHTML&&document.querySelector('.dresspanel')) openSettings(); else closeSheet(); toast('Work dress code: '+DRESS_CODES[ds.wcode].label+'. Your closet was re-sorted.'); return; }
  if(ds.pcol&&PCOL){ if(PCOL.has(ds.pcol)) PCOL.delete(ds.pcol); else PCOL.add(ds.pcol); t.setAttribute('aria-pressed',PCOL.has(ds.pcol)); const er=$('#pc-err'); if(er) er.textContent=''; return; }
  if(ds.pal){ S.settings.palette=ds.pal; saveCache(); queueSettingsSave(); S.fitKey=''; closeSheet(); renderOutfits(); toast(ds.pal==='any'?'No palette preference.':'Ranking now favors '+PALETTES[ds.pal].label.toLowerCase()+'.'); return; }
  if(ds.view){ S.viewSet=ds.view; LS.set('wearcycle.outfitView',ds.view); renderOutfits(); if($('#sheetRoot').innerHTML) openAdjust(); return; }
  if(ds.layer){ S.layerMode=ds.layer; renderOutfits(); if($('#sheetRoot').innerHTML) openAdjust(); return; }
  if(ds.sel!==undefined){ const kb=e.detail===0; S.sel=+ds.sel; if(S.sel) guard(); renderOutfits();
    if(!dirB()) document.querySelector('.fit.hero')?.scrollIntoView({behavior:reduceMotion()?'auto':'smooth',block:'start'});
    if(kb) document.querySelector('.fit.hero [data-swap]')?.focus({preventScroll:dirB()}); return; }
  if(ds.addunder!==undefined){ const f=S.fits[+ds.addunder]; if(!f) return; const o=hydrate(f.ids); const c=swapCandidates(o,'under',allItems(),S.occ,ctx()); if(!c.length) return;
    o.under=c[0]; S.fits[+ds.addunder]=editedFit(f,o); renderOutfits(); return; }
  if(ds.addbelt!==undefined){ const k=+ds.addbelt, f=S.fits[k]; if(!f) return; const o=hydrate(f.ids); const c=beltOpts(o); if(!c.length) return;
    o.acc=(o.acc||[]).concat([c[0]]); S.fits[k]=editedFit(f,o); renderOutfits(); toast('Added '+c[0].name+'. Tap it to choose another belt.'); return; }
  if(ds.stepOpt&&pagerGo(S.sel+(+ds.stepOpt),e.detail===0)){ if(t.disabled) focusStep(ds.stepOpt); return; }
  if(ds.stepOpt){ S.sel=(S.sel+(+ds.stepOpt)+S.fits.length)%S.fits.length; if(S.sel) guard(); renderOutfits(); if(e.detail===0) focusStep(ds.stepOpt); return; }
  if(ds.wx){ wxAction(ds.wx); return; }
  if(t.id==='addBtn'){ if(S.busy) toast('Still adding the last batch…'); else openAddMenu(); return; }
  if(t.id==='rulesBtn'||t.id==='railSettings'){ openSettings(); return; }
  if(t.id==='langBtn'||t.id==='railLang'||t.id==='g-langbtn'){ openLangs(); return; }
  if(ds.ideaSave!=null){ const last=S.settings.ideas; const list=ideasState.list||(last&&last.list)||[]; const x=list[+ds.ideaSave]; if(!x) return;
    const sv=S.settings.savedIdeas||[]; const i=sv.findIndex(y=>ideaKey(y)===ideaKey(x));
    S.settings.savedIdeas=i>=0?sv.filter((_,j)=>j!==i):[{id:Date.now().toString(36)+Math.random().toString(36).slice(2,6),item:x.item,color:x.color||'',occasion:x.occasion||'',pairsWith:(x.pairsWith||[]).slice(0,3),why:x.why||'',at:new Date().toISOString()}].concat(sv).slice(0,40);
    saveCache(); queueSettingsSave(); renderShop(); const b=document.querySelector(`[data-idea-save="${ds.ideaSave}"]`); if(b) b.focus(); return; }
  if(ds.ideaOpen){ openIdea(ds.ideaOpen,!!ds.essAll); return; }
  if(ds.ideaHave!=null&&ds.idea){ ideaHave(ds.idea,ds.ideaHave); toast(ds.ideaHave?'Saved.':'Undone.'); return; }
  if(ds.ideaDel){ const hf=(S.settings.haveFor||{}).ideas; if(hf) delete hf[ds.ideaDel]; S.settings.savedIdeas=(S.settings.savedIdeas||[]).filter(y=>y.id!==ds.ideaDel); saveCache(); queueSettingsSave(); renderShop(); const n=document.querySelector('[data-idea-del],[data-act="ideas"]'); if(n) n.focus(); return; }
  if(ds.dupKeep){ const [k,d]=ds.dupKeep.split('|'); dupAsk(k,d); return; }
  if(ds.dupMerge){ const [k,d]=ds.dupMerge.split('|'); t.disabled=true; dupMerge(k,d); return; }
  if(ds.dupCancel!==undefined){ const b=t.closest('.dupask'); if(b){ b.hidden=true; b.innerHTML=''; } return; }
  if(ds.essUndo!=null){ essChoose(ds.essUndo,ds.essL,null); toast('Undone.'); return; }
  if(ds.ess!=null){ openEss(ds.ess,ds.essL,!!ds.essAll); return; }
  if(ds.dupOk){ dupNot(ds.dupOk); return; }
  if(ds.inspoWish!=null){ inspoWish(+ds.inspoWish); return; }
  if(ds.wlunit){ if(ds.wlunit!==WL.unit){ const f=ds.wlunit==='in'?1/2.54:2.54; WL.unit=ds.wlunit;
      document.querySelectorAll('#sheetRoot .wlmgrp input').forEach(i=>{ const n=measNum(i.value); if(typeof n!=='number') return;
        if(i.dataset.cm==null) i.dataset.cm=String(ds.wlunit==='in'?n:n*2.54); // cm before the switch
        const cm=Number(i.dataset.cm); i.value=String(Math.round((WL.unit==='in'?cm/2.54:cm)*10)/10); });
      document.querySelectorAll('#sheetRoot .wlmin .u').forEach(u=>u.textContent=WL.unit); document.querySelectorAll('#sheetRoot [data-wlunit]').forEach(b=>b.setAttribute('aria-pressed',b.dataset.wlunit===WL.unit)); }
    return; }
  if(ds.langUse){ LS.set('wearcycle.langAsked',true); if(ds.langUse===I18N.lang){ try{ localStorage.setItem('wearcycle.lang',ds.langUse); }catch(e){} closeSheet(); renderStatus(); return; } I18N.setLang(ds.langUse); return; }
  switch(ds.act){
    case 'camBatch': { closeSheet(); if(S.busy) return; const shots=await openCamera('batch'); addPhotos(shots); return; }
    case 'bulk': { closeSheet(); if(S.busy) return; const files=await pickFiles(true); addPhotos(files); return; }
    case 'add': closeSheet(); openEditor(null); return;
    case 'addmenu': if(S.busy) toast('Still adding the last batch…'); else openAddMenu(); return;
    case 'examples': loadExamples(); return;
    case 'confirmAll': confirmAll(); return;
    case 'clearEx': S.examples=[]; S.exLog=[]; renderAll(); return;
    case 'ideas': askIdeas(); return;
    case 'cropAll': cropAll(); return;
    case 'logOther': openLog(); return;
    case 'logYesterday': openLog(true,yesterdayISO()); return;
    case 'monthOff': monthSeen(); renderOutfits(); return;
    case 'shareMonth': shareMonth(); return;
    case 'ydayOff': try{ localStorage.setItem('wearcycle.ydayOff',yesterdayISO()); }catch(e){} renderOutfits(); return;
    case 'palettes': openPalettes(); return;
    case 'palcustom': openPaletteCustom(); return;
    case 'suitsGo': case 'suitsBack': case 'suitsTry': case 'suitsDone': case 'suitsAgain': case 'suitsSave': case 'suitsOff': suitsAction(ds.act); return;
    case 'wishlist': openWishlist(); return;
    case 'wlcopy': { const t=wishlistText(); if(t) await copyText(t); return; }
    case 'wlshare': { const t=wishlistText(); if(!t) return;
      if($('#wl-pic')?.checked){ const b=await wishCard(); if(b){ const file=new File([b],'wish-list.png',{type:'image/png'});
        try{ if(navigator.canShare&&navigator.canShare({files:[file],text:t})){ await navigator.share({files:[file],text:t,title:I18N.tr('My wish list')}); return; } }catch(e){ if(e&&e.name==='AbortError') return; } } }
      if(navigator.share){ try{ await navigator.share({title:I18N.tr('My wish list'),text:t}); return; }catch(e){ if(e&&e.name==='AbortError') return; } }
      await copyText(t); return; }
    case 'wlsave': { const t=wishlistText(); if(!t) return; const b=await wishCard(); if(!b){ toast('Could not make the image.'); return; } await saveBlob(b,'wish-list.png'); toast('Image saved to your downloads.'); return; }
    case 'palsave': { if(!PCOL||!PCOL.size){ const er=$('#pc-err'); if(er) er.textContent='Pick at least one color.'; return; }
      S.settings.paletteCustom=Object.keys(COLORS).filter(k=>PCOL.has(k)); S.settings.palette='custom'; PCOL=null;
      saveCache(); queueSettingsSave(); S.fitKey=''; closeSheet(); renderOutfits(); toast('Ranking now favors your custom palette.'); return; }
    case 'styles': openStyles(); return;
    case 'addLook': case 'inspo': openInspo(); return;
    case 'inspoCam': inspoFrom('cam'); return;
    case 'inspoPick': inspoFrom('pick'); return;
    case 'inspoNew': inspoSave(null); return;
    case 'inspoMerge': inspoSave($('#inspo-into')?.value||null); return;
    case 'inspoDiscard': INSPO=null; closeSheet(); return;
    case 'inspoSee': inspoSee(); return;
    case 'dups': openDups(); return;
    case 'wnDismiss': try{ localStorage.setItem('wearcycle.seenVersion',APP_VERSION); }catch(e){} renderStatus(); return;
    case 'scanStyles': scanStyles(); return;
    case 'adjust': openAdjust(); return;
    case 'reminders': openReminders(); return;
    case 'ctx': openCtx(); return;
    case 'help': openHelp(); return;
    case 'wipe': openWipe(); return;
    case 'todaylog': openTodayLog(); return;
    case 'unplan': if(planSet(null)!==false) toast('Plan removed.'); return;
    case 'todayadd': openTodayLog(); return;
    case 'export': exportData(); return;
    case 'privacyOk': privacyAgree(true); return;
    case 'privacyNoClaude': privacyAgree(false); return;
    case 'scanGraphics': scanGraphics(); return;
    case 'washSnooze': { try{ localStorage.setItem('wearcycle.washSnooze',todayISO()); }catch(e){} renderOutfits(); toast('I will ask again tomorrow.'); return; }
    case 'allClean': { const ds=allItems().filter(i=>isActive(i)&&i.dirty); S.cat='all'; await markClean(ds,()=>toast(ds.length+' piece'+(ds.length===1?'':'s')+' back in rotation.')); return; }
    case 'diary': DI=null; openDiary(); return;
    case 'stats': openStats(); return;
    case 'share': if(t.closest('#sheetRoot')) closeSheet(); shareOutfit(); return;
    case 'cutOutfit': { const f=S.fits[S.sel]; if(!f) return; const o=hydrate(f.ids); makeCuts(coreOf(o).concat(o.acc)); return; }
    case 'cutAll': makeCuts([...S.items.values()]); return;
    case 'install': if(S.installEvt){ const ev=S.installEvt; S.installEvt=null; closeSheet(); renderStatus(); ev.prompt(); let out='';
      try{ out=(await ev.userChoice).outcome; }catch(err){}
      if(out==='accepted') toast('Installing Wearcycle. The icon appears on your home screen in a few seconds.',6000);
      else toast('Not installed. You can install any time from Chrome\u2019s menu: Install app or Add to Home screen.',6000); }
    else toast('To install, open Chrome\u2019s menu and choose Install app or Add to Home screen.',6000);
    return;
    case 'langKeep': LS.set('wearcycle.langAsked',true); try{ localStorage.setItem('wearcycle.lang',I18N.lang); }catch(e){} renderStatus(); return;
    case 'installNo': LS.set('wardrobe.installDismissed',true); renderStatus(); return;
    case 'chpass': askNewPassword(true); return;
    case 'signout': closeSheet(); LS.del(cacheKey()); try{ await caches.delete('wearcycle-cutouts'); }catch(e){} await sb.auth.signOut(); return;
    case 'server': closeSheet(); showSetup(true); return;
  }
  if(LG && $('#sheetRoot').innerHTML){
    if(ds.lgday){ const same=LG.sel.size===LG.first.size&&[...LG.sel].every(x=>LG.first.has(x));
      if(ds.lgday!==todayISO()&&same) LG.sel=new Set(); else if(ds.lgday===todayISO()&&!LG.sel.size) LG.sel=new Set(LG.first);
      if(ds.lgday!==LG.day) LG.occ=ds.lgday===todayISO()?S.occ:occForDay(new Date(Date.now()-DAY));
      LG.day=ds.lgday; drawLog(); return; }
    if(ds.lgocc){ LG.occ=ds.lgocc; drawLog(); return; }
    if(ds.lgit){ const sc=document.querySelector('.sheet')?.scrollTop||0; LG.sel.has(ds.lgit)?LG.sel.delete(ds.lgit):LG.sel.add(ds.lgit); drawLog(); const sh=document.querySelector('.sheet'); if(sh) sh.scrollTop=sc; return; }
    if(ds.lgsave!==undefined){ if(LG&&LG.edit) saveLogEdit(); else saveLog(); return; }
  }
  if(ds.themeSet){ themeSet(ds.themeSet); document.querySelectorAll('[data-theme-set]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.themeSet===ds.themeSet))); return; }
  if(ds.pstyle){ readEditorFields(); const cur=pieceStyles(ED.it); ED.it.styles=cur.includes(ds.pstyle)?cur.filter(x=>x!==ds.pstyle):cur.concat([ds.pstyle]); if(!ED.it.styles.length) ED.it.styles=[]; drawEditor(); return; }
  if(ds.stoday!==undefined){ const inSheet=!!t.closest('#sheetRoot'); if(inSheet){ closeSheet(); S.refocus='#fits [data-act="adjust"]'; } setStyleToday(ds.stoday); return; }
  if(ds.styleTog){ const st=styleSet(), k=ds.styleTog; if(st.pick.includes(k)) st.pick=st.pick.filter(x=>x!==k); else st.pick.push(k);
    saveCache(); queueSettingsSave(); S.fitKey=''; openStyles(); renderAll(); return; }
  if(ds.styleWork!==undefined){ const st=styleSet(), k=ds.styleWork; st.work=!k?[]:(st.work.includes(k)?st.work.filter(x=>x!==k):st.work.concat([k])); saveCache(); queueSettingsSave(); S.fitKey=''; openStyles(); renderAll(); return; }
  if(ds.revert!==undefined){ const k=+ds.revert, f=S.fits[k]; if(f&&f.orig){ S.fits[k]=Object.assign({},f.orig,{worn:f.worn||f.orig.worn}); renderOutfits(); toast('Back to the suggested outfit.'); } return; }
  if(ds.needgot){ NEED=null; openNeedGot(ds.needgot); return; }
  if(ds.needn){ NEED.n=+ds.needn; document.querySelectorAll('[data-needn]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.needn===ds.needn))); return; }
  if(ds.needadd){ needAdd(); return; }
  if(ds.own&&t.closest('#sheetRoot')){ pickTap(ds.own); return; }
  if(ds.pickok){ pickConfirm(); return; }
  if(t.hasAttribute&&t.hasAttribute('data-shopsec')){ const from=S.shopSec, id=ds.shopsec||null, wide=shopWide(); openShopSec(id);
    if(wide){ const r=document.querySelector(`[data-shopsec="${id}"]`); if(r) r.focus({preventScroll:true}); }
    if(!wide){ window.scrollTo(0,0); const f=id?document.querySelector('#h-sec'):document.querySelector(`[data-shopsec="${from}"]`); if(f){ if(id) f.setAttribute('tabindex','-1'); f.focus({preventScroll:!id}); if(!id) f.scrollIntoView({block:'center'}); } }
    return; }
  if(ds.fold){ const id=ds.fold, on=t.getAttribute('aria-expanded')!=='true'; if(on) S.shopOpen.add(id); else S.shopOpen.delete(id);
    t.setAttribute('aria-expanded',String(on)); const el=document.getElementById('fold-'+id); if(on&&el&&el.querySelector('[data-lazy]')){ renderShop(); const nb=document.querySelector(`[data-fold="${id}"]`); if(nb) nb.focus(); setTimeout(hydrateCuts,0); return; } if(el){ el.hidden=!on; if(on) setTimeout(hydrateCuts,0); } return; }
  if(ds.more){ const id=ds.more, on=t.getAttribute('aria-expanded')!=='true'; if(on) S.careOpen.add(id); else S.careOpen.delete(id);
    const el=document.getElementById('more-'+id); if(on&&el&&el.querySelector('[data-lazy]')){ renderCare(); const nb=document.querySelector(`[data-more="${id}"]`); if(nb) nb.focus(); setTimeout(hydrateCuts,0); return; } if(el) el.hidden=!on; t.setAttribute('aria-expanded',String(on));
    const n=el?el.children.length+3:0; t.textContent=on?I18N.tr('Show fewer'):I18N.tr(`Show all ${n}`); if(on) setTimeout(hydrateCuts,0); return; }
  if(ds.decide){ openDecide(ds.decide); return; }
  if((ds.repairmark||ds.homechores||ds.donate||ds.recycle)&&t.closest('.decide')) closeSheet();
  if(ds.repairmark){ if(await patchItem(ds.repairmark,{repair:true,repairOn:todayISO()})) toast('Marked as needing repair.'); return; }
  if(ds.homechores){ if(await patchItem(ds.homechores,{occ:['home','chores']})) toast('Now for home and chores.'); return; }
  if(ds.fixed){ if(await patchItem(ds.fixed,{repair:undefined,repairNote:undefined,repairOn:undefined,repairOk:undefined,fixedOn:todayISO()})) toast('Fixed. Back in every outfit it suits.'); return; }
  if(ds.clean){ if(await patchItem(ds.clean,{dirty:false,wearsSinceWash:0,dirtyOn:undefined})){ if(!allItems().some(i=>i.dirty)) S.cat='all'; renderAll(); toast('Back in rotation.'); } return; }
  if(ds.cat){ S.cat=ds.cat==='laundry'&&S.cat==='laundry'?'all':ds.cat; renderCloset(); return; }
  if(ds.edit){ closeSheet(); openEditor(ds.edit); return; }
  if(ds.wear){ wear(+ds.wear); return; }
  if(ds.when!==undefined){ if(t.closest('#sheetRoot')) closeSheet(); setWhen(+ds.when); return; }
  if(ds.plan!==undefined){ const f=S.fits[+ds.plan]; if(!f) return; if(planSet({day:tomorrowISO(),occ:S.occ,ids:JSON.parse(JSON.stringify(f.ids))})!==false) toast('Planned for tomorrow. It will be the first outfit in the morning.',4000); return; }
  if(ds.swap!==undefined){ openPiece(+ds.swap,ds.slot); return; }
  if(ds.pdrop!==undefined){ dropPiece(+ds.pdrop,ds.slot); return; }
  if(ds.pcoat!==undefined){ const i=+ds.pcoat, f=S.fits[i]; if(!f) return; const o=hydrate(PV&&PV.i===i?PV.ids:f.ids), c=swapOpts(o,'coat')[0]; if(!c) return;
    o.coat=c; S.fits[i]=editedFit(f,o); closeSheet(); renderOutfits(); toast(c.name+' added over '+o.outer.name+'. Tap it to choose another coat.',4000); return; }
  if(ds.punlog){ unlogPiece(ds.punlog); return; }
  if(ds.pstep!==undefined){ const k=+ds.pi, sl=ds.slot, f=S.fits[k]; if(!f) return; const o=stepPiece(PV?PV.ids:f.ids,sl,+ds.pstep); if(!o) return;
    PV={i:k,slot:sl,ids:idsOf(o)}; openPiece(k,sl,true); const b=document.querySelector('#sheetRoot [data-pstep="'+ds.pstep+'"]'); if(b) b.focus(); return; }
  if(ds.recap){ const [y,m]=ds.recap.split('-').map(Number); openRecap(y,m); return; }
  if(ds.puse!==undefined){ usePiece(+ds.puse); return; }
  if(ds.owncat){ S.cat=ds.owncat; renderCloset(); goTab('closet'); toast('Open a piece, then choose its occasions under More details.',6000); return; }
  if(ds.donate){ if(await patchItem(ds.donate,{status:'donated',donatedOn:todayISO()})) toast('Marked as donated'); return; }
  if(ds.recycle){ if(await patchItem(ds.recycle,{status:'recycled',recycledOn:todayISO()})) toast('Marked as recycled'); return; }
  if(ds.restore){ if(await patchItem(ds.restore,{status:'active'})) toast('Back in your closet'); return; }
  if(ds.check){ openCheck(ds.check); return; }
  if(ds.step){ changeSetting(ds.step, SETDEF[ds.step].get(S.settings)+(+ds.d)*SETDEF[ds.step].step); return; }
  if(ds.preset){ changeSetting(ds.preset,+ds.v); return; }
  if(ED){
    if(ds.adjopen){ readEditorFields(); if(ED.adj){ ED.adj=null; drawEditor(); } else adjOpen(); return; }
    if(ds.adjzero){ const t=document.getElementById('adj-'+ds.adjzero); if(t){ adjSetVal(t,0); t.focus(); } return; }
    if(ds.adjreset){ ED.adj.v=adjZero(); readEditorFields(); drawEditor(); return; }
    if(ds.adjcancel){ readEditorFields(); ED.adj=null; drawEditor(); document.querySelector('[data-adjopen]')?.focus(); return; }
    if(ds.adjuse){ readEditorFields(); adjUse(); return; }
    if(ds.ccopen){ readEditorFields(); if(ED.cc) ED.cc=null; else { const c0=(ED.it.colors||[])[0]; ED.cc={hex:c0?shadeOf(ED.it,c0).toLowerCase():'#808080'}; } drawEditor(); const pn=ED.cc&&document.querySelector('#ccpanel'); if(pn) pn.scrollIntoView({block:'nearest'}); return; }
    if(ds.ccphoto){ ED.cc.photo=!ED.cc.photo; readEditorFields(); drawEditor(); return; }
    if(ds.ccclose){ readEditorFields(); ED.cc=null; drawEditor(); const b=document.querySelector('[data-ccopen]'); if(b) b.focus(); return; }
    if(ds.ccreset){ readEditorFields(); const n=ccNear(ED.cc.hex); const sh=Object.assign({},ED.it.shades); delete sh[n]; if(Object.keys(sh).length) ED.it.shades=sh; else delete ED.it.shades; ED.cc=null; drawEditor(); toast(I18N.tr('Back to the standard '+colorName(n)+'.')); return; }
    if(ds.ccuse){ readEditorFields(); const h=ED.cc.hex, n=ccNear(h), c=(ED.it.colors||[]).slice();
      if(!c.includes(n)){ if(c.length>=3){ toast('Up to three colors.'); return; } c.push(n); }
      ED.it.colors=c; ED.it.shades=Object.assign({},ED.it.shades,{[n]:h}); ED.cc=null; drawEditor(); toast(I18N.tr('Your shade is saved for '+colorName(n)+'.')); const b=document.querySelector(`[data-color="${n}"]`); if(b) b.focus(); return; }
    if(ds.color){ readEditorFields(); const c=ED.it.colors=(ED.it.colors||[]).slice(); const ix=c.indexOf(ds.color); if(ix>=0){ c.splice(ix,1); if(ED.it.shades&&ED.it.shades[ds.color]){ const sh=Object.assign({},ED.it.shades); delete sh[ds.color]; if(Object.keys(sh).length) ED.it.shades=sh; else delete ED.it.shades; } } else if(c.length<3) c.push(ds.color); else toast('Up to three colors.'); drawEditor(); return; }
    if(ds.seg){ readEditorFields(); ED.it[ds.seg]=+ds.v; drawEditor(); return; }
    if(ds.washev!==undefined){ readEditorFields(); ED.it.washEvery=+ds.washev; drawEditor(); return; }
    if(ds.isnew){ readEditorFields(); ED.it.cond=5; ED.it.bought=todayISO().slice(0,7); drawEditor(); toast('Set to Like new, bought '+ED.it.bought+'.'); return; }
    if(ds.occt){ readEditorFields();
      if(ds.occt==='work'||ds.occt==='formal'){ const k=ds.occt==='work'?'workOverride':'formalOverride'; const on=effectiveOccasions(Object.assign({},ED.it,{cond:Math.max(4,ED.it.cond??4)})).includes(ds.occt);
        const auto=ds.occt==='work'?workOk(ED.it):formalOk(ED.it); const want=!on; ED.it[k]=(want===auto)?undefined:(want?'yes':'no'); if(ED.it[k]===undefined) delete ED.it[k]; drawEditor(); return; }
      const o=ED.it.occ=(ED.it.occ||[]).slice(); const ix=o.indexOf(ds.occt); if(ix>=0) o.splice(ix,1); else o.push(ds.occt); drawEditor(); return; }
    if(ds.photo){ readEditorFields(); if(ds.photo==='cam'){ const [b]=await openCamera('single'); if(b) editorSetPhoto(b); } else { const [f]=await pickFiles(false); if(f) editorSetPhoto(f); } return; }
    if(ds.ai==='tag'){ readEditorFields(); ED.busy=true; ED.ai=null; drawEditor();
      try{ const blob=ED.blob||await photoBlob(ED.it.photo); const res=await aiTag(blob); if(!ED) return;
        if(res&&res.error) ED.ai=`<span class="k">AI</span><div>${esc(res.error)}</div>`;
        else if(res){ applyAi(ED.it,res); if(validBox(res.box)){ try{ ED.thumb=await cropThumb(blob,res.box); ED.newBox=res.box.map(v=>Math.round(v*1000)/1000); ED.cropChanged=true; }catch(e){} } ED.ai=`<span class="k">Filled in by AI · ${esc(res.confidence||'')} confidence</span><div>Check each field below before saving.</div>${(res.issues||[]).length?`<ul>${res.issues.slice(0,6).map(x=>`<li>${esc(x)}</li>`).join('')}</ul>`:''}`; }
      }catch(err){ if(ED) ED.ai=`<span class="k">AI</span><div>${esc(aiMsg(err))}</div>`; }
      if(ED){ ED.busy=false; drawEditor(); } return; }
    if(ds.ai==='box'){ readEditorFields(); ED.busy=true; drawEditor();
      try{ const blob=ED.blob||await photoBlob(ED.it.photo); const r=await aiBox(blob); if(!ED) return;
        if(r&&validBox(r.box)){ ED.thumb=await cropThumb(blob,r.box); ED.newBox=r.box.map(v=>Math.round(v*1000)/1000); ED.cropChanged=true; toast('Cropped. Save to keep it.'); }
        else toast('Could not find the item in this photo.'); }
      catch(err){ toast(aiMsg(err),5000); }
      if(ED){ ED.busy=false; drawEditor(); } return; }
    if(ds.uncrop){ readEditorFields(); ED.busy=true; drawEditor();
      try{ const blob=ED.blob||await photoBlob(ED.it.photo); const p=await prepare(blob); if(!ED) return; ED.thumb=p.thumb; ED.newBox=null; ED.cropChanged=true; toast('Whole photo. Save to keep it.'); }
      catch(err){ toast(aiMsg(err)); }
      if(ED){ ED.busy=false; drawEditor(); } return; }
    if(ds.cutdel){ const it=byId(ED.id); if(it&&it.cut&&await patchItem(it.id,{cut:null})){ removePhoto(it.cut); ED.it.cut=null; drawEditor(); toast('Cut-out removed. The board shows the photo instead.'); } return; }
    if(ds.cutmake){ const it=byId(ED.id); if(it) makeCuts([it]); return; }
    if(ds.cutredo){ const it=byId(ED.id); if(!it) return; const old=it.cut; if(await patchItem(it.id,{cut:null})){ if(old) removePhoto(old); makeCuts([byId(it.id)]); } return; }
    if(ds.save!==undefined){ saveEditor(); return; }
    if(ds.del!==undefined){ if(!ED.confirmDel){ readEditorFields(); ED.confirmDel=true; drawEditor(); return; } deleteItem(); return; }
  }
  if(CK){
    if(ds.cphoto){ CK.usePhoto=!!$('#ck-use')?.checked; if(ds.cphoto==='cam'){ const [b]=await openCamera('single'); if(b) checkSetPhoto(b); } else { const [f]=await pickFiles(false); if(f) checkSetPhoto(f); } return; }
    if(ds.ai==='check'){ CK.busy=true; CK.err=''; drawCheck();
      try{ const r=await aiCheck(CK.blob,byId(CK.id)); if(!CK) return;
        if(r&&r.condition>=1&&r.condition<=5){ r.condition=Math.round(r.condition); CK.res=r; CK.cond=r.condition; } else CK.err='The assessment came back incomplete. Try another photo.'; }
      catch(err){ if(CK) CK.err=aiMsg(err); }
      if(CK){ CK.busy=false; drawCheck(); } return; }
    if(ds.ckc){ CK.usePhoto=!!$('#ck-use')?.checked; CK.cond=+ds.ckc; drawCheck(); return; }
    if(ds.cksave!==undefined){ saveCheck(); return; }
  }
});
let SW0=null;
document.addEventListener('pointerdown',e=>{ const b=e.target.closest('[data-swipe]'); SW0=b&&!b.closest('.lb.pager')?{x:e.clientX,y:e.clientY,t:Date.now()}:null; },{passive:true});
document.addEventListener('pointerup',e=>{ if(!SW0) return; const dx=e.clientX-SW0.x, dy=e.clientY-SW0.y; const quick=Date.now()-SW0.t<700; SW0=null;
  if(quick&&Math.abs(dx)>60&&Math.abs(dy)<50&&S.fits.length>1){ S.sel=(S.sel+(dx<0?1:S.fits.length-1))%S.fits.length; if(S.sel) guard(); swiped=Date.now(); renderOutfits(); } },{passive:true});
let swiped=0;
document.addEventListener('toggle',e=>{ if(ED&&e.target.matches&&e.target.matches('details.more')) ED.more=e.target.open; },true);
document.addEventListener('change',e=>{ if(e.target&&(e.target.id==='langSel'||e.target.id==='g-lang')){ I18N.setLang(e.target.value); return; } if(e.target&&e.target.id==='f-repair'&&ED){ readEditorFields(); drawEditor(); return; } if(e.target&&e.target.dataset&&e.target.dataset.wflag){ const w=S.settings.work=Object.assign({code:'casual'},S.settings.work||{}); w[e.target.dataset.wflag]=e.target.checked; setDressCode(w); saveCache(); queueSettingsSave(); S.fitKey=''; renderAll(); return; }
  if(e.target&&e.target.id==='washAutoT'){ S.settings.washAuto=e.target.checked; saveCache(); queueSettingsSave(); if(e.target.checked) autoWash(); return; }
  if(e.target&&e.target.id==='laundryT'){ S.settings.laundry=e.target.checked; saveCache(); queueSettingsSave(); if(!e.target.checked) toast('Laundry tracking off. Pieces already in the wash stay there until you mark them clean.',5000); return; }
  if(e.target&&e.target.id==='autoCutT'){ S.settings.autoCut=e.target.checked; saveCache(); queueSettingsSave(); return; }
  if(e.target&&e.target.id==='holiLookT'){ S.settings.holidayLook=e.target.checked; saveCache(); queueSettingsSave(); renderAll(); return; }
  if(e.target&&e.target.id==='enhanceT'){ S.settings.enhance=e.target.checked; saveCache(); queueSettingsSave(); for(const u of CUT.urls.values()) URL.revokeObjectURL(u); CUT.urls.clear(); ENH.clear(); renderAll(); return; }
  if(e.target&&e.target.id==='claudeT'){ S.settings.claude=e.target.checked; saveCache(); queueSettingsSave(); toast(e.target.checked?'AI features on.':'AI features off. Nothing more is sent to Anthropic. When you add clothes, you will set their category, colors and occasions.',6000); } });
// Arrow keys step through the piece preview's options (keyboards on Windows and iPad).
document.addEventListener('keydown',e=>{ if((e.key==='ArrowLeft'||e.key==='ArrowRight')&&!e.altKey&&!e.ctrlKey&&!e.metaKey&&!/^(INPUT|TEXTAREA|SELECT)$/.test((e.target||{}).tagName||'')){
  const b=document.querySelector('#sheetRoot [data-pstep="'+(e.key==='ArrowLeft'?'-1':'1')+'"]'); if(b){ e.preventDefault(); b.click(); return; }
  if(!$('#sheetRoot').innerHTML&&e.target.closest&&e.target.closest('#fits .lb')&&S.fits.length>1){ e.preventDefault(); const d=e.key==='ArrowLeft'?-1:1, st=!!e.target.closest('.stepper'), back=()=>st?focusStep(d):document.querySelector('.look.cur [data-swap]')?.focus({preventScroll:true});
    if(pagerGo(S.sel+d,true)){ back(); return; }
    S.sel=(S.sel+d+S.fits.length)%S.fits.length; if(S.sel) guard(); renderOutfits(); back(); } } });
document.addEventListener('keydown',e=>{ const v=e.target&&e.target.closest&&e.target.closest('[data-view][role="button"][tabindex]');
  if(v&&(e.key==='Enter'||e.key===' ')){ e.preventDefault(); openViewer(v.dataset.view); } });
document.addEventListener('keydown',e=>{ if(e.key==='Escape'){ if(VW.open) history.back(); else if(CAM.resolve){ if(CAM.ask){ CAM.ask=false; drawCamera(); } else camCancel(); } else if($('#sheetRoot').innerHTML) closeSheet(); } }); // the zoom viewer closes as its close button does; the camera as Cancel does
window.addEventListener('online',()=>{ S.online=true; renderAll(); if(sb&&UID) loadRemote(); });
window.addEventListener('offline',()=>{ S.online=false; renderAll(); });
window.addEventListener('beforeinstallprompt',e=>{ e.preventDefault(); S.installEvt=e; if(UID) renderStatus(); });
window.addEventListener('appinstalled',()=>{ S.installEvt=null; if(UID){ renderStatus(); toast('Wearcycle is installed. Open it from its home-screen icon.',6000); } });

/* ---------- setup and sign-in screens ---------- */
function showGate(html,cls,noBrand){ $('#appRoot').hidden=true; const g=$('#gate'); g.hidden=false; g.className='gate'+(cls?' '+cls:'');
  if(noBrand){ g.innerHTML=html; return; }
  g.innerHTML=`<div class="brandrow"><img class="logo" src="icons/logo-icon.svg" alt="" width="52" height="52"><div class="brand">Wearcycle<small data-notr>WEAR · CARE · DONATE · BUY</small></div><button type="button" class="langbtn" id="g-langbtn" aria-label="Language">${GLOBE_ICON}<span class="ln" data-notr>${esc(langName(I18N.lang))}</span></button></div>`+html; }
/* ---------- welcome page for new visitors (v1.69.0, owner 2026-11-13) ----------
   An example pick drawn with the garment glyphs (photos replace them later), how it works, Care, data, and two ways in:
   a free account, or the example closet without one (nothing saved). Pieces and reasons match the example closet. */
const WEX={
  work:{n:5,match:'Excellent match',t:12,w:'Rain from 3 pm',main:[['outerwear','green','Layer','Green rain jacket'],['top','lightblue','Top','Light blue shirt'],['bottom','khaki','Bottom','Khaki chinos']],
    small:[['shoes','brown','Brown leather shoes'],['belt','brown','Brown belt'],['watch','grey','Steel watch']],
    why:['A rain jacket for the rain from 3 pm','Light blue and khaki go well together','The shirt was last worn 9 days ago']},
  out:{n:4,match:'Great match',t:17,w:'Clear',main:[['top','red','Top','Plaid button-up shirt'],['bottom','denim','Bottom','Dark jeans'],['shoes','white','Shoes','White sneakers']],
    small:[['watch','grey','Steel watch']],why:['Plaid and denim: a relaxed pair','Light enough for 17°C','Not worn together in the last 2 weeks']},
  sport:{n:3,match:'Good match',t:9,w:'Cloudy',main:[['top','grey','Top','Grey tee'],['bottom','black','Bottom','Black joggers'],['shoes','grey','Shoes','Running shoes']],
    small:[],why:['Made for moving','Running shoes: a condition check is due']},
  formal:{n:5,match:'Excellent match',t:14,w:'Clear',main:[['outerwear','navy','Layer','Navy blazer'],['top','white','Top','White dress shirt'],['bottom','navy','Bottom','Navy suit trousers']],
    small:[['shoes','black','Black oxford shoes'],['belt','black','Black leather belt']],why:['Navy and white: a classic pair','Every piece at the same level of formality']}};
let WEX_OCC='work';
const TICK='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12l4 4 10-10"/></svg>';
function wexGlyph(cat,c){ return `<span class="wex-pic">${glyph({cat,colors:[c]})}</span>`; }
function wexCard(){ const o=WEX[WEX_OCC];
  return `<div class="wex-occ chips" role="group" aria-label="Occasion">${Object.keys(WEX).map(k=>`<button type="button" class="chip" data-wex="${k}" aria-pressed="${k===WEX_OCC}">${esc(OCC[k].label)}</button>`).join('')}</div>
    <div class="wex-h"><span class="rank top" aria-hidden="true" data-notr>01</span><span class="wex-t"><b><span>Today’s pick</span><span class="ex">Example</span></b><span><span>${o.match}</span>${bars(o.n)}</span></span></div>
    <p class="wex-wx"><span data-notr>${o.t}°C</span> · <span>${o.w}</span></p>
    <div class="wex-main">${o.main.map(([cat,c,k,n])=>`<div class="wex-pc">${wexGlyph(cat,c)}<span class="wex-k">${k}</span><b>${n}</b></div>`).join('')}</div>
    ${o.small.length?`<div class="wex-small">${o.small.map(([cat,c,n])=>`<span class="wex-sm">${wexGlyph(cat,c)}<span>${n}</span></span>`).join('')}</div>`:''}
    <ul class="wex-why">${o.why.map(t=>`<li>${TICK}<span>${t}</span></li>`).join('')}</ul>`; }
function showWelcome(){
  S.demo=false;
  const step=(n,t,d)=>`<li><span class="wh-n" aria-hidden="true" data-notr>${n}</span><span><b>${t}</b><span>${d}</span></span></li>`;
  const crow=(cat,c,name,tag,txt)=>`<div class="wh-crow">${wexGlyph(cat,c)}<span class="wh-ct"><b>${name}</b><span><span>${tag}</span> · <span>${txt}</span></span></span></div>`;
  showGate(`<header class="wh-top"><a class="wh-brand" href="./" aria-label="Wearcycle"><img class="logo" src="icons/logo-icon.svg" alt="" width="40" height="40"><span class="brand" data-notr>Wearcycle<small>WEAR · CARE · DONATE · BUY</small></span></a>
    <span class="wh-acts"><button type="button" class="langbtn" id="g-langbtn" aria-label="Language">${GLOBE_ICON}<span class="ln" data-notr>${esc(langName(I18N.lang))}</span></button><button type="button" class="btn" id="g-signin">Sign in</button></span></header>
   <div class="wh-main">
    <section class="wh-hero" aria-labelledby="wh-h1">
     <div class="wh-intro"><h1 id="wh-h1">Get dressed in seconds.</h1><p class="wh-lead">Wearcycle picks today's outfit from clothes you already own, for the weather and where you're going.</p><p class="wh-start">Start with three pieces: a top, a bottom and shoes.</p></div>
     <div class="wh-card" id="wh-card">${wexCard()}</div>
     <div class="wh-act"><button type="button" class="btn primary cta" data-welcome="up">Create a free account</button><button type="button" class="btn wh-demo" id="g-demo">Look around an example closet</button>
      <p class="wh-trust">No ads. No tracking. Delete everything whenever you want.</p></div>
    </section>
    <section class="wh-band" aria-labelledby="wh-how"><div class="wh-in"><h2 id="wh-how">How it works</h2><ol class="wh-steps">
     ${step('01','Photograph your clothes','One piece per photo. The app cuts each one out on your device and can fill in the details for you.')}
     ${step('02','Get a pick every morning','Outfits ranked for the occasion and the weather, each with the reasons behind it.')}
     ${step('03','Keep your clothes in use','Laundry, condition checks and repairs, what to donate, and only the purchases that fill a real gap.')}</ol></div></section>
    <div class="wh-two">
     <section aria-labelledby="wh-care"><h2 id="wh-care">Care, not just outfits</h2><p class="wh-p">Wearcycle notices what needs attention, from the same closet.</p>
      <div class="wh-care">${crow('shoes','grey','Running shoes','Condition check due','31 wears since the last one')}${crow('top','white','Stained paint tee','Worn out','Donate or recycle, with places near you')}${crow('bottom','khaki','Khaki chinos','Buy next','A second pair would add 9 work outfits')}</div>
      <p class="wh-note">Example closet. Your own pieces appear here once you add them.</p></section>
     <section aria-labelledby="wh-data"><h2 id="wh-data">Your clothes, your data</h2><ul class="wh-ticks">
      ${['AI features are optional. Without them you fill in each piece yourself.','Download or delete your closet and photos at any time.','No ads and no tracking.','Works on Android, iPad and Windows, in 7 languages.'].map(t=>`<li>${TICK}<span>${t}</span></li>`).join('')}</ul></section>
    </div>
    <section class="wh-close"><div><p class="wh-big">Start with three pieces.</p><p>A top, a bottom and a pair of shoes are enough for a first pick. Add the rest whenever you like.</p></div><button type="button" class="btn primary cta" data-welcome="up">Create a free account</button></section>
   </div>
   <footer class="wh-foot"><a href="${pageUrl('privacy.html')}" target="_blank" rel="noopener">Privacy notice</a><a href="${pageUrl('whats-new.html')}" target="_blank" rel="noopener">What's new</a><span data-notr>Wearcycle v${APP_VERSION}</span>${FIXED_SERVER?'':'<button type="button" class="linkbtn" id="g-server">Server settings</button>'}</footer>`,'home',true);
  $('#g-signin').onclick=()=>showLogin('','in',true);
  $('#g-demo').onclick=startDemo;
  if($('#g-server')) $('#g-server').onclick=()=>showSetup(true);
}
document.addEventListener('click',e=>{ const t=e.target.closest&&e.target.closest('[data-wex],[data-welcome]'); if(!t) return;
  if(t.dataset.wex){ WEX_OCC=t.dataset.wex; $('#wh-card').innerHTML=wexCard(); const b=$(`#wh-card [data-wex="${WEX_OCC}"]`); if(b) b.focus(); return; }
  showLogin('',t.dataset.welcome,true); });
/* Example closet without an account: the app with the example pieces only. UID stays null, settings are not saved,
   and anything that would add or store something asks for an account instead. */
const DEMO_BLOCK='#addBtn,#rulesBtn,#railSettings,[data-ai],[data-act^="inspo"],[data-act^="scan"],[data-needgot],'+['camBatch','bulk','add','addmenu','ideas','export','wipe','signout','chpass','server','cutAll','cutOutfit','cropAll','reminders','clearEx','examples'].map(a=>`[data-act="${a}"]`).join(',');
function startDemo(){
  S.demo=true; UID=null; S.occ=OCC[WEX_OCC]?WEX_OCC:defaultOcc(); S.loaded=true;
  $('#gate').hidden=true; $('#appRoot').hidden=false; window.scrollTo(0,0); loadExamples(); // from the top, wherever the welcome page was scrolled
}
// The sheet speaks about what was tapped (v1.81.0): adding clothes, Settings, or a feature that needs real clothes.
const DEMO_SAY={add:['Create an account to add your own clothes','This is an example closet. With a free account you can photograph your own clothes, and everything is saved.'],
  set:['Create an account to change settings','This is an example closet with fixed settings. With a free account you can set your style, work dress code, weather and more.'],
  use:['Create an account to use this','This is an example closet. With a free account this works with your own clothes, and everything is saved.']};
function demoAsk(el){ const k=el&&el.matches('#rulesBtn,#railSettings')?'set':!el||el.matches('#addBtn,[data-act="camBatch"],[data-act="bulk"],[data-act="add"],[data-act="addmenu"]')?'add':'use';
  openSheet(sheetHead(DEMO_SAY[k][0])+`<p>${DEMO_SAY[k][1]}</p>
  <div class="row"><button class="btn primary" data-demo="up">Create a free account</button><button class="btn ghost" data-demo="stay">Keep looking</button></div>`); }
function demoBar(){ return S.demo?`<div class="banner demobar"><div><b>Example closet.</b> <span>Nothing is saved.</span></div><button class="btn sm primary" data-demo="up">Create account</button><button class="btn sm ghost" data-demo="leave">Leave</button></div>`:''; }
document.addEventListener('click',e=>{ if(!S.demo) return; const t=e.target.closest&&e.target.closest('[data-demo]');
  if(t){ e.preventDefault(); e.stopPropagation(); const k=t.dataset.demo; if(k==='stay'){ closeSheet(); return; }
    history.replaceState(null,'',location.pathname+location.search+(k==='up'?'#signup':'')); location.reload(); return; }
  const b=e.target.closest&&e.target.closest(DEMO_BLOCK); if(b){ e.preventDefault(); e.stopPropagation(); demoAsk(b); } },true);
function showSetup(again){
  showGate(`<div class="card2"><h3>Connect your database</h3>
    <p class="hint">Paste the two values from your Supabase project (Project Settings, then API Keys). Both are safe to keep on this device. Never paste a secret key here.</p>
    <div class="field"><label for="g-url">Project URL</label><input type="url" id="g-url" placeholder="https://xxxx.supabase.co" value="${esc(CFG.url)}" autocomplete="off"></div>
    <div class="field"><label for="g-key">Publishable key</label><input type="text" id="g-key" placeholder="sb_publishable_…" value="${esc(CFG.key)}" autocomplete="off"></div>
    <p class="err" id="g-err"></p>
    <div class="row"><button class="btn primary" id="g-save">Connect</button>${again?'<button class="btn ghost" id="g-back">Back</button>':''}</div></div>`);
  $('#g-save').onclick=()=>{
    const url=$('#g-url').value.trim().replace(/\/+$/,''), key=$('#g-key').value.trim();
    if(!/^https:\/\/[a-z0-9-]+\.supabase\.co$/i.test(url)){ $('#g-err').textContent='The URL should look like https://xxxx.supabase.co'; return; }
    if(/^sb_secret_/.test(key)||/service_role/.test(atobSafe(key))){ $('#g-err').textContent='That is a secret key. Use the publishable key instead, and keep the secret one private.'; return; }
    if(key.length<20){ $('#g-err').textContent='Paste the full publishable key.'; return; }
    LS.set('wardrobe.server',{url,key}); location.reload();
  };
  if(again) $('#g-back').onclick=()=>location.reload();
}
function atobSafe(k){ try{ return atob(k.split('.')[1]||''); }catch(e){ return ''; } }
const FIXED_SERVER=!!(window.WARDROBE_CONFIG&&window.WARDROBE_CONFIG.supabaseUrl);
// Password field with a Show/Hide button (the button keeps focus on the field and never submits).
function pwField(id,label,ac){ return `<div class="field"><label for="${id}">${label}</label><div class="pw"><input type="password" id="${id}" autocomplete="${ac}" minlength="8" autocapitalize="off" spellcheck="false"><button type="button" class="pwtog" data-pwtog="${id}" aria-pressed="false" aria-label="Show password">Show</button></div></div>`; }
document.addEventListener('click',e=>{ const b=e.target.closest&&e.target.closest('[data-pwtog]'); if(!b) return;
  const inp=document.getElementById(b.dataset.pwtog); if(!inp) return; const show=inp.type==='password';
  inp.type=show?'text':'password'; b.setAttribute('aria-pressed',String(show)); b.textContent=show?'Hide':'Show'; b.setAttribute('aria-label',show?'Hide password':'Show password'); inp.focus(); });
// New passwords: at least 8 characters, typed twice. Returns an error message or ''.
function pwCheck(a,b){ if(a.length<8) return 'Use at least 8 characters.'; if(a!==b) return 'The two passwords do not match.'; return ''; }
function showLogin(msg,mode,fromWelcome){
  mode=mode||'up';
  const up=mode==='up', reset=mode==='reset';
  const title=reset?'Forgot password?':up?'Create your free account':'Sign in';
  showGate(`<section class="card2 gform">${fromWelcome||!LS.get('wearcycle.known')?`<button type="button" class="linkbtn gback" id="g-home">${CHEV_L}<span>Back</span></button>`:''}<h1 class="gtitle">${title}</h1>
    ${reset?'':`<div class="gmode" role="group"><button type="button" aria-pressed="${up}" id="g-mode-up">Create account</button><button type="button" aria-pressed="${!up}" id="g-mode-in">Sign in</button></div>`}
    <div class="field"><label for="g-email">Email</label><input type="email" id="g-email" autocomplete="email"></div>
    ${reset?'':pwField('g-pass',up?'Password (8+ characters)':'Password',up?'new-password':'current-password')}
    ${up?`<label class="consent"><input type="checkbox" id="g-agree"><span>I agree to the <a href="${pageUrl('privacy.html')}" target="_blank" rel="noopener">privacy notice</a>: my clothes, photos and outfit log are stored with Supabase, and an AI service (Claude by Anthropic, United States) reads the photos I add. I am 13 or older.</span></label>`
      :`<p class="hint">How your data is handled: <a href="${pageUrl('privacy.html')}" target="_blank" rel="noopener">privacy notice</a>.</p>`}
    <p class="err" id="g-err" role="alert">${esc(msg||'')}</p><p class="gnote" id="g-note" role="status"></p>
    ${reset?'<button class="btn primary cta" id="g-reset">Send reset link</button><button class="linkbtn" id="g-back">Back to sign in</button>'
      :`<button class="btn primary cta" id="${up?'g-up':'g-in'}">${up?'Create account':'Sign in'}</button>${up?'<p class="hint">Next: we send a confirmation email. Then photograph a top, a bottom and a pair of shoes for your first pick.</p>':'<button class="linkbtn" id="g-forgot">Forgot password?</button>'}`}
    ${FIXED_SERVER?'':'<div class="gfoot"><button class="btn ghost sm" id="g-server">Server settings</button></div>'}</section>`,'login');
  if($('#g-home')) $('#g-home').onclick=showWelcome;
  const note=t=>{ $('#g-err').textContent=''; $('#g-note').textContent=t; }; // confirmations are not errors
  const creds=()=>({email:$('#g-email').value.trim(),password:($('#g-pass')||{}).value||''});
  if($('#g-mode-up')){ $('#g-mode-up').onclick=()=>showLogin('','up',fromWelcome); $('#g-mode-in').onclick=()=>showLogin('','in',fromWelcome); }
  if($('#g-in')) $('#g-in').onclick=async()=>{ const c=creds(); if(!c.email||!c.password){ $('#g-err').textContent='Enter your email and password.'; return; }
    $('#g-in').disabled=true; const {error}=await sb.auth.signInWithPassword(c); if($('#g-in')) $('#g-in').disabled=false;
    if(error) $('#g-err').textContent=error.message==='Invalid login credentials'?'Email or password is wrong.':error.message; };
  if($('#g-up')) $('#g-up').onclick=async()=>{ const c=creds(); if(!c.email||c.password.length<8){ $('#g-err').textContent='Enter an email and a password of at least 8 characters.'; return; }
    if(!$('#g-agree').checked){ $('#g-err').textContent='Check the box to agree to the privacy notice first.'; return; }
    try{ localStorage.setItem('wearcycle.consent',new Date().toISOString()); }catch(e){}
    $('#g-up').disabled=true; const {data,error}=await sb.auth.signUp({email:c.email,password:c.password,options:{emailRedirectTo:location.origin+location.pathname}}); if($('#g-up')) $('#g-up').disabled=false;
    if(error){ $('#g-err').textContent=/not allowed|disabled/i.test(error.message)?'New accounts are not open yet. If someone created an account for you, use the Sign in tab.':error.message; return; }
    if(!data.session) note('Almost there: open the confirmation email, tap the link, then sign in here.'); };
  if($('#g-forgot')) $('#g-forgot').onclick=()=>showLogin('','reset',fromWelcome);
  if($('#g-back')) $('#g-back').onclick=()=>showLogin('','in',fromWelcome);
  if($('#g-reset')) $('#g-reset').onclick=async()=>{ const e=$('#g-email').value.trim(); if(!e){ $('#g-err').textContent='Enter your email.'; return; }
    const {error}=await sb.auth.resetPasswordForEmail(e,{redirectTo:location.origin+location.pathname}); if(error) $('#g-err').textContent=error.message; else note('If that email has an account, a reset link is on its way.'); };
  if($('#g-server')) $('#g-server').onclick=()=>showSetup(true);
}
// After a reset link (no current password is known) or from Settings (current password required).
async function askNewPassword(change){
  openSheet(sheetHead(change?'Change password':'Choose a new password')+(change?pwField('cp','Current password','current-password'):'')+pwField('np','New password (8+ characters)','new-password')+pwField('np2','Confirm new password','new-password')+`<p class="err" id="np-err"></p><div class="row sheet-actions"><button class="btn primary" id="np-save">Save password</button></div>`);
  $('#np-save').onclick=async()=>{ const v=$('#np').value, bad=pwCheck(v,$('#np2').value); if(bad){ $('#np-err').textContent=bad; return; }
    const btn=$('#np-save'); btn.disabled=true;
    try{
      if(change){ const cur=$('#cp').value; if(!cur){ $('#np-err').textContent='Enter your current password.'; return; }
        if(cur===v){ $('#np-err').textContent='The new password is the same as the current one.'; return; }
        // Confirms the current password by signing in again with it; nothing changes if it is wrong.
        const r=await sb.auth.signInWithPassword({email:EMAIL,password:cur}); if(r.error){ $('#np-err').textContent=r.error.message==='Invalid login credentials'?'The current password is wrong.':r.error.message; return; } }
      const {error}=await sb.auth.updateUser({password:v}); if(error){ $('#np-err').textContent=error.message; return; }
      closeSheet(); toast('Password updated.');
    } finally { if($('#np-save')) btn.disabled=false; } };
}
function defaultStyleToday(){ const v=LS.get('wearcycle.styleDay'); return v&&v.day===todayISO()&&v.k?v.k:undefined; }
function defaultOcc(){
  const saved=LS.get('wearcycle.occ'); if(saved&&saved.day===todayISO()&&OCC[saved.occ]) return saved.occ;
  const pl=planGet(); if(pl&&pl.day===todayISO()&&OCC[pl.occ]) return pl.occ; // the outfit planned last night opens first
  const d=new Date(), wd=d.getDay(), h=d.getHours(), weekend=wd===0||wd===6;
  if(!weekend&&h<17) return 'work'; if(h>=17&&(wd===5||wd===6)) return 'out'; if(weekend&&h<17) return 'out'; return 'home'; // weekday evenings and Sunday evening: home
}
function startApp(session){
  if(UID===session.user.id) return;
  UID=session.user.id; EMAIL=session.user.email||''; S.occ=defaultOcc(); S.styleToday=defaultStyleToday(); LS.set('wearcycle.known',true);
  $('#gate').hidden=true; $('#appRoot').hidden=false;
  loadCache(); renderAll(); loadWeather();
  if(S.online) loadRemote(); else renderAll();
}
async function boot(){
  if(!CFG.url||!CFG.key||!window.supabase){ showSetup(false); return; }
  sb=window.supabase.createClient(CFG.url,CFG.key,{auth:{persistSession:true,autoRefreshToken:true,detectSessionInUrl:true}});
  sb.auth.onAuthStateChange((event,session)=>{
    if(session&&session.user) setTimeout(()=>startApp(session),0);
    else if(event==='SIGNED_OUT'){ if(UID) LS.del(cacheKey()); UID=null; S.items=new Map(); S.log=[]; S.loaded=false; showLogin('','in'); }
    else if(event==='PASSWORD_RECOVERY'){ setTimeout(askNewPassword,0); }
  });
  const {data}=await sb.auth.getSession();
  if(data&&data.session) startApp(data.session);
  else if(location.hash==='#signup'){ history.replaceState(null,'',location.pathname+location.search); showLogin('','up',true); }
  else if(LS.get('wearcycle.known')) showLogin('','in'); else showWelcome();
}
boot();
