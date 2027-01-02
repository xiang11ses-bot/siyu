/* 私屿 Service Worker v412 — 簡化版
 * 原則:有快取殼立刻進站(絕不等網路),新版背景下好下次換;
 * 殼完整性驗證後才寫快取,截斷殼永不餵頁面;資產快取優先,
 * assets/(塔羅拆檔)進 runtime 快取跨版保留,離線照用。 */
const VERSION='v537';
const CACHE='pocket-companion-'+VERSION;
const RUNTIME='pocket-companion-runtime';
const KEEP=[CACHE,RUNTIME];
const RUNTIME_MAX=60/*365 runtime上限降:150条把配额吃满,聊天写不进*/;
const FONT_HOSTS=['fonts.googleapis.com','fonts.gstatic.com'];
const NO_CACHE=/^\/(api|v1|ai|chat|completions?)(\/|$)/i;

const race=(p,ms,fb)=>Promise.race([Promise.resolve(p).catch(()=>fb),
  new Promise(r=>setTimeout(()=>r(fb),ms))]);
function shellComplete(t){return typeof t==='string'&&t.length>500000
  &&t.includes('id="mainApp"')&&t.includes('window.__appReady=1')
  &&/SY_MAIN_END_\d{8}/.test(t)&&/<\/html>\s*$/.test(t)}
function shellVer(t){const m=/SY_VERSION='(\d{8})-(\d+)'/.exec(t||'');
  return m?parseInt(m[1],10)*1000+parseInt(m[2],10):0}
function verNum(v){const m=/^(\d{8})-(\d+)$/.exec(String(v||''));
  return m?parseInt(m[1],10)*1000+parseInt(m[2],10):0}
const OFFLINE_HTML='<!doctype html><meta charset="utf-8">'
  +'<meta name="viewport" content="width=device-width,initial-scale=1"><title>私屿</title>'
  +'<body style="font-family:-apple-system,sans-serif;text-align:center;padding:30vh 24px 0;'
  +'color:#4a4066;background:#f6f7f9">正在载入私屿…<br>'
  +'<span style="font-size:13px;color:#8a81a3">资料不会丢，不要清除网站数据。</span>'
  +'<br><br><button onclick="location.replace(location.pathname+\'?syboot=\'+Date.now())" style="padding:12px 28px;border:0;border-radius:999px;background:#222;color:#fff;font-size:15px">重新载入</button></body>';
const offlineRes=()=>new Response(OFFLINE_HTML,
  {status:200,headers:{'Content-Type':'text/html;charset=utf-8'}});

/* 拉殼:停滯逾時(20秒沒數據才斷),慢網路下得完;驗完整+不降級才收 */
async function fetchShell(minVer){
  const ctl=(()=>{try{return new AbortController()}catch(_){return null}})();
  let stall=null;
  const arm=()=>{if(stall)clearTimeout(stall);
    stall=setTimeout(()=>{try{ctl&&ctl.abort()}catch(_){}},20000)};
  try{
    arm();
    const res=await fetch('./index.html?__vcheck='+Date.now(),
      {cache:'no-store',signal:ctl?ctl.signal:undefined});
    if(!res||!res.ok)return null;
    arm();
    let text='';
    if(res.body&&res.body.getReader&&typeof TextDecoder!=='undefined'){
      const rd=res.body.getReader(),dec=new TextDecoder(),parts=[];
      for(;;){const x=await rd.read();if(x.done)break;arm();
        parts.push(dec.decode(x.value,{stream:true}))}
      parts.push(dec.decode());text=parts.join('');
    }else text=await res.text();
    if(!shellComplete(text))return null;
    const ver=shellVer(text);
    if(minVer&&ver<minVer)return null;
    return{res:new Response(text,{status:200,
      headers:{'Content-Type':'text/html;charset=utf-8'}}),ver};
  }catch(_){return null}finally{if(stall)clearTimeout(stall)}
}
async function metaVer(cache){
  try{
    const m=await race(cache.match('./__sy_shell_ver'),1500,null);
    if(m){const j=JSON.parse(await race(m.text(),1500,'{}'));
      return j&&j.ok?(parseInt(j.ver,10)||0):0}
  }catch(_){}
  return 0;
}
/* 快取殼:自己快取有完整性 meta 直接給;無 meta 驗一次,完整補 meta,
   截斷就丟棄直拉(舊截斷殼鎖死用戶的根源) */
async function cachedShell(){
  const cache=await race(caches.open(CACHE),2500,null);
  const own=cache&&await race(cache.match('./index.html'),2500,null);
  if(own){
    const mv=await metaVer(cache);
    if(mv>0)return{res:own,ver:mv};
    const t=await race(own.clone().text(),9000,'');
    if(shellComplete(t)){
      const ver=shellVer(t);
      try{await cache.put('./__sy_shell_ver',
        new Response(JSON.stringify({ver,ok:1})))}catch(_){}
      return{res:own,ver};
    }
    try{await cache.delete('./index.html');
      await cache.delete('./__sy_shell_ver')}catch(_){}
    return null;
  }
  /*245 多份舊快取並存時取最高版,舊殼不再影子蓋新殼*/
  try{
    const keys=await race(caches.keys(),2500,[]);
    let best=null;
    for(const k of keys){
      if(!k.startsWith('pocket-companion-')&&!k.startsWith('l-companion-'))continue;
      const c=await race(caches.open(k),2000,null);if(!c)continue;
      const m=await race(c.match('./index.html'),2000,null);if(!m)continue;
      const mv=await metaVer(c);
      let ver=mv,res=m;
      if(!ver){const t=await race(m.clone().text(),9000,'');
        if(!shellComplete(t))continue;ver=shellVer(t)}
      if(ver&&(!best||ver>best.ver))best={res,ver};
    }
    if(best)return best;
  }catch(_){}
  return null;
}
async function cleanupOld(){
  try{
    const keys=await race(caches.keys(),3000,[]);
    await Promise.all(keys.filter(k=>
      (k.startsWith('pocket-companion-')||k.startsWith('l-companion-'))
      &&!KEEP.includes(k)).map(k=>race(caches.delete(k),3000,null)));
  }catch(_){}
}
async function cleanupExceptBest368(){
  /*368 旧外壳只留最高版一份:以前等新壳写好才清,配额满时新壳写不进,
    旧壳永不清,IDB写入一直失败。activate 先瘦身,数据缓存一律不碰。*/
  try{
    const keys=await race(caches.keys(),3000,[]);
    const shells=keys.filter(k=>/^(pocket-companion|l-companion)-v\d+$/.test(k));
    let keep=null,keepV=-1;
    shells.forEach(k=>{const v=parseInt(k.slice(k.lastIndexOf('-v')+2),10)||0;
      if(v>keepV){keepV=v;keep=k}});
    await Promise.all(shells.filter(k=>k!==keep&&!KEEP.includes(k))
      .map(k=>race(caches.delete(k),3000,null)));
  }catch(_){}
}
async function cacheShell(got){
  try{
    const cache=await caches.open(CACHE);
    try{await cache.put('./index.html',got.res.clone())}
    catch(_){await cleanupOld();await cache.put('./index.html',got.res.clone())}
    const back=await cache.match('./index.html');
    const t=back&&await race(back.clone().text(),9000,'');
    if(!shellComplete(t)){
      await cache.delete('./index.html');
      await cache.delete('./__sy_shell_ver');
      return false;
    }
    await cache.put('./__sy_shell_ver',
      new Response(JSON.stringify({ver:got.ver,ok:1})));
    await cleanupOld();
    return true;
  }catch(_){return false}
}

self.addEventListener('install',e=>{e.waitUntil(self.skipWaiting())});
self.addEventListener('activate',e=>{
  e.waitUntil((async()=>{
    await self.clients.claim();
    try{
      const cache=await race(caches.open(CACHE),3000,null);
      if(cache&&await race(cache.match('./index.html'),2000,null)
        &&await metaVer(cache)>0)await cleanupOld();
      else await cleanupExceptBest368();
    }catch(_){}
    try{
      const cs=await self.clients.matchAll({type:'window'});
      cs.forEach(c=>c.postMessage({type:'SW_UPDATED',version:VERSION}));
    }catch(_){}
  })());
});
self.addEventListener('message',e=>{
  const d=e.data||{};
  if(d.type==='SKIP_WAITING')self.skipWaiting();
  if(d.type==='GET_VERSION'&&e.source)
    e.source.postMessage({type:'SW_VERSION',version:VERSION});
});

let lastCheck=0;
async function updateShell(cachedVer){
  try{
    if(Date.now()-lastCheck<15000)return;
    lastCheck=Date.now();
    /* 先查小小的 version.json,真有新版才拉殼 */
    let latest=0;
    try{
      const ctl=(()=>{try{return new AbortController()}catch(_){return null}})();
      const to=ctl?setTimeout(()=>{try{ctl.abort()}catch(_){}},6000):null;
      const r=await fetch('./app/version.json?t='+Date.now(),
        {cache:'no-store',signal:ctl?ctl.signal:undefined});
      if(to)clearTimeout(to);
      if(r&&r.ok){const j=await r.json();latest=verNum(j&&j.webVersion)}
    }catch(_){}
    if(latest&&cachedVer&&latest<=cachedVer)return;
    const got=await fetchShell(latest>cachedVer?latest:(cachedVer||0));
    if(!got||(cachedVer&&got.ver<=cachedVer))return;
    if(!await cacheShell(got))return;
    const cs=await self.clients.matchAll({type:'window'});
    cs.forEach(c=>c.postMessage({type:'SHELL_UPDATED',version:VERSION,
      shellChanged:true,hash:String(got.ver)}));
  }catch(_){}
}

async function latestVer(waitMs){
  try{
    const ctl=(()=>{try{return new AbortController()}catch(_){return null}})();
    const to=ctl?setTimeout(()=>{try{ctl.abort()}catch(_){}},waitMs||1500):null;
    const r=await fetch('./app/version.json?t='+Date.now(),
      {cache:'no-store',signal:ctl?ctl.signal:undefined});
    if(to)clearTimeout(to);
    if(r&&r.ok){const j=await r.json();return verNum(j&&j.webVersion)}
  }catch(_){}
  return 0;
}
async function handleNavigate(event){
  const cached=await cachedShell();
  if(cached){
    /*245 快取殼已過期就當次換新殼,不再「下次打開才生效」
      (ning更新-243仍看到App Store=舊殼被餵);查不到/拉不到照舊殼進站*/
    /*288 凍結壞殼(-285/-286)絕不再餵:等久一點查版,查不到也直接拉比它新的殼,
      拉不到(離線)才退回快取;正常殼維持快進站*/
    const bad=cached.ver===20261226285||cached.ver===20261226286;
    /*290 正常殼立刻進站絕不等網路查版,新版背景下好提示/下次換;
      只有凍結壞殼才前景查版拉新殼,離線退回快取(288語意保留)*/
    if(!bad){event.waitUntil(updateShell(cached.ver));return cached.res}
    const latest=await race(latestVer(9000),9500,0);
    if(cached.ver&&bad){
      const got=await fetchShell(latest>cached.ver?latest:cached.ver+1);
      if(got&&got.ver>cached.ver){
        event.waitUntil(cacheShell(got));
        return got.res;
      }
    }
    event.waitUntil(updateShell(cached.ver));return cached.res}
  const got=await fetchShell(0);
  if(got){event.waitUntil(cacheShell(got));return got.res}
  return offlineRes();
}
/* 資產:快取優先+背景刷新;assets/ 拆檔進 runtime 跨版保留不淘汰 */
async function handleAsset(event,req){
  const cached=await race(caches.match(req),2500,null);
  const fetching=fetch(req,{cache:'no-cache'}).then(async res=>{
    if(res&&(res.status===200/*365 opaque不缓存:Chrome按数MB虚占配额,是存储不足主因之一*/)){
      try{
        const cache=await caches.open(RUNTIME);
        await race(cache.put(req,res.clone()),5000,null);
        trimRuntime(cache);
      }catch(_){}
    }
    return res;
  }).catch(()=>null);
  if(cached){event.waitUntil(fetching);return cached}
  const res=await race(fetching,15000,null);
  return res||new Response('',{status:504,statusText:'Offline'});
}
async function trimRuntime(cache){
  try{
    const keys=await cache.keys();
    const droppable=keys.filter(r=>!new URL(r.url).pathname.includes('/assets/'));
    for(let i=0;i<keys.length-RUNTIME_MAX&&i<droppable.length;i++)
      await cache.delete(droppable[i]);
  }catch(_){}
}

self.addEventListener('fetch',event=>{
  if(!self.caches||typeof fetch!=='function')return;
  const req=event.request;
  if(req.method!=='GET'||req.headers.has('range'))return;
  const url=new URL(req.url);
  const sameOrigin=url.origin===self.location.origin;
  if(!sameOrigin&&!FONT_HOSTS.includes(url.hostname))return;
  if(sameOrigin&&NO_CACHE.test(url.pathname))return;
  if(sameOrigin&&(url.pathname.endsWith('/sw.js')
    ||url.pathname.endsWith('/app/version.json')
    ||url.pathname.endsWith('.apk')
    ||url.searchParams.has('__vcheck')))return;
  if(req.mode==='navigate'){
    event.respondWith(handleNavigate(event).catch(()=>offlineRes()));
    return;
  }
  event.respondWith(handleAsset(event,req)
    .catch(()=>new Response('',{status:504,statusText:'Offline'})));
});

self.addEventListener('notificationclick',event=>{
  event.notification.close();
  const d=event.notification.data||{};
  event.waitUntil((async()=>{
    const cs=await self.clients.matchAll(
      {type:'window',includeUncontrolled:true});
    for(const c of cs){
      try{await c.focus();
        c.postMessage(d.call?{type:'SY_CALL_CLICK',callId:d.callId}
          :{type:'SY_NOTICE_CLICK',app:d.app,key:d.key});
        return}catch(_){}
    }
    await self.clients.openWindow('./');
  })());
});
