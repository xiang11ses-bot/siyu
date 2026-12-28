/* Pocket Companion — Service Worker（离线优先 · 安全更新）
 * 改了 sw.js 本身或想强制所有设备换新缓存时，把 VERSION 加 1 即可。
 * 20261225-25（潘寒 iPhone 网页版流量也白屏）：导航处理绝不挂死/抛错——
 * 旧版每次打开都并行拉 4 份 4MB 外壳+整份读缓存校验，iOS 上 SW 被系统
 * 杀掉或缓存操作卡住，页面就一直纯白、连重新载入卡都出不来。
 * 现在：缓存外壳直接给（写入时已校验，不再整份重读）；后台更新先查
 * 小小的 version.json，真有新版才拉外壳；多源错峰启动不并行轰炸；
 * 所有缓存操作带超时，任何一步卡住都退回缓存/自救页，绝不白屏。 */
const VERSION='v390';
const SHELL_VER='20261226-231';const SHELL_NUM=20261226231; /*188 markers aligned with index (were 185/182)*/ 
const RESCUE_MIN=20261226110; /* 救援至少要進已修遞迴的 -110，Pages 未同步到 -111 時不卡死等 */
const BAD_SHELLS=[20261226108,20261226109];
const STUCK_MAX=20261226206 /*218 凍結:只救<=206真卡住版,永不再bump,否則每版entered被navigate重載*/; /*188 known-stuck <=186 rescue-nav once, even auto-update off; 187+ not force-navigated*/ /* <=159 鎖屏卡住時更新永遠套不上,導航走救援直拉新殼 */ /* -108 開站即無限遞迴崩潰；-109 救殼未接管成功，一律走救援頁直拉新殼，絕不再餵 */
const IN_APK163=/SiyuApp\//.test((self.navigator&&self.navigator.userAgent)||''); /*163 APK內SW讓路原生*/
const CACHE='pocket-companion-'+VERSION;
const RUNTIME='pocket-companion-runtime';
const PREV199='pocket-companion-prev199';const ENTERED218='sy-entered218';const KEEP=[CACHE,RUNTIME,PREV199,ENTERED218]; /*218 entered標記跨版保留*/ /*199 上一版可用殼備份,壞殼回滾*/
const RUNTIME_MAX=150;
const CORE=['./index.html','./manifest.json','./icon-192.png','./icon-512.png','./icon-maskable-192.png','./icon-maskable-512.png'];
const FONT_HOSTS=['fonts.googleapis.com','fonts.gstatic.com'];
const NO_CACHE=/^\/(api|v1|ai|chat|completions?)(\/|$)/i;
function shellComplete(t){return typeof t==='string'&&t.length>500000&&t.includes('id="mainApp"')&&t.includes('window.__appReady=1')&&/SY_MAIN_END_\d{8}/.test(t)&&/<\/html>\s*$/.test(t)}
function shellVer(t){const m=/SY_VERSION='(\d{8})-(\d+)'/.exec(t||'');return m?parseInt(m[1],10)*1000+parseInt(m[2],10):0}
function shellVerHead(t){const m=/sy-version" content="(\d{8})-(\d+)"/.exec(t||'');return m?parseInt(m[1],10)*1000+parseInt(m[2],10):shellVer(t)}
async function actualShellVer(res){try{
 if(res.body&&res.body.getReader&&typeof TextDecoder!=='undefined'){
  const rd=res.body.getReader(),dec=new TextDecoder();let t='';
  while(t.length<131072){const x=await rd.read();if(x.done)break;t+=dec.decode(x.value,{stream:true});const v=shellVerHead(t);if(v){try{rd.cancel()}catch(_){}return v}}
  try{rd.cancel()}catch(_){}return shellVerHead(t);
 }
 const t=await race(res.text(),9000,'');return shellVerHead(t);
}catch(_){return 0}}
function verNum(v){const m=/^(\d{8})-(\d+)$/.exec(String(v||''));return m?parseInt(m[1],10)*1000+parseInt(m[2],10):0}
function race(p,ms,fallback){return Promise.race([Promise.resolve(p).catch(()=>fallback),new Promise(r=>setTimeout(()=>r(fallback),ms))])}
async function validShell(res){if(!res)return false;return race(res.clone().text().then(t=>shellComplete(t)),9000,false)}
const OFFLINE_HTML='<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>私屿</title><body style="font-family:-apple-system,sans-serif;text-align:center;padding:34vh 24px 0;color:#fff;background:#2e2547"><div>正在载入私屿…<br><span style="font-size:13px;color:#8a81a3">资料都在，不要清除网站数据。</span><br><span id="syOffStage" style="font-size:12px;color:#8a81a3">版本 20261226-231 · 正在重新连接</span></div><br><button onclick="syOffGo()" style="font-size:15px;padding:10px 26px;border-radius:20px;border:0;background:#4a4066;color:#fff">重新载入</button><script>function syOffGo(){try{location.replace(location.pathname+"?syfresh="+Date.now())}catch(e){location.reload()}}/*219 離線頁自救:階段可見,cache-bust退避重試20次,不再3次就死*/(function(){var n=0;try{n=+(sessionStorage.getItem("sy219r")||0)}catch(e){}var el=document.getElementById("syOffStage");if(el)el.textContent="版本 20261226-231 · 第"+(n+1)+"次重新连接";if(n<20){try{sessionStorage.setItem("sy219r",n+1)}catch(e){}setTimeout(syOffGo,Math.min(6000,1500+n*500))}else if(el)el.textContent="版本 20261226-231 · 网络还没通，点重新载入再试"})()<\/script></body>';
function offlineRes(){return new Response(OFFLINE_HTML,{status:200,headers:{'Content-Type':'text/html;charset=utf-8'}})}

/* 一条线路拉外壳（20261225-33）：只走 jsDelivr，不再多线路竞速/换线路。
 * 镜像若比本机缓存旧就不用，绝不降级；拉不到退回缓存/自救页。 */
let __shellP=null;
function fetchShellShared(){if(!__shellP){__shellP=fetchShellRaw().finally(()=>{__shellP=null})}return __shellP}
async function fetchShellOne(minVer,ms){
 const r=await fetchShellShared();if(!r)return null;
 if(minVer&&r.ver<minVer)return null;
 return new Response(r.text,{status:200,headers:{'Content-Type':'text/html;charset=utf-8','x-sy-ver':String(r.ver)}});
}
async function fetchShellRaw(){
 /* 20261225-43 根治升不上去：旧版用总时长超时，4.2MB 外壳在慢网络下
    还没下完就被掐断、每次从零重下，永远升不上去。改成停滞超时：
    只要还在下就不掐，20 秒没数据才断。 */
 const ctl=(()=>{try{return new AbortController()}catch(_){return null}})();
 let stall=null;
 const arm=()=>{if(stall)clearTimeout(stall);stall=setTimeout(()=>{try{ctl&&ctl.abort()}catch(_){}},20000)};
 try{
  arm();
  const res=await fetch('./index.html?__vcheck='+Date.now(),{cache:'no-store',signal:ctl?ctl.signal:undefined});
  if(!res||!res.ok)return null;
  arm();
  let text='';
  if(res.body&&res.body.getReader&&typeof TextDecoder!=='undefined'){
   const rd=res.body.getReader(),dec=new TextDecoder();let parts=[];
   for(;;){const x=await rd.read();if(x.done)break;arm();parts.push(dec.decode(x.value,{stream:true}))}
   parts.push(dec.decode());text=parts.join('');
  }else{text=await res.text()}
  if(!shellComplete(text))return null;
  return{text,ver:shellVerHead(text)};
 }catch(_){return null}finally{if(stall)clearTimeout(stall)}
}
async function cachedMetaVer(cache){
 try{
  const m=cache?await race(cache.match('./__sy_shell_ver'),1500,null):null;
  if(m){const t=await race(m.text(),1500,'0');try{const j=JSON.parse(t);return j&&j.ok?(parseInt(j.ver,10)||0):0}catch(_){return 0}}
 }catch(_){}
 return 0;
}
async function anyMetaVer(){
 try{
  const keys=await race(caches.keys(),2500,[]);
  let best=0;
  for(const k of keys){if(!(k.startsWith('pocket-companion-')||k.startsWith('l-companion-')))continue;
   const c=await race(caches.open(k),1500,null);if(!c)continue;
   const v=await cachedMetaVer(c);if(v>best)best=v}
  return best;
 }catch(_){return 0}
}
async function anyCachedShell(){if(!self.caches)return null;
 /* 20261226-63 白屏根治：缓存外壳必须有完整性 meta 才直接给。
    旧版任何缓存（包括写入被系统掐断的截断外壳）都直接喂页面，
    meta 又写着最新版，后台更新就永远不修，白屏重开多少次都在。
    无 meta 的缓存先校验一次：完整才补 meta 给页面，不完整就丢弃直拉。 */
 /* -136: 所有外殼快取裡取實測版本最高的那份。舊版只認自己快取，
    新殼寫進目標快取後重載仍被舊 SW 餵舊殼，更新藥丸循環彈。 */
 try{
  const fast219=await race(caches.match('./index.html'),800,null);
  if(fast219){const fv=await race(actualShellVer(fast219.clone()),1200,SHELL_NUM);
   if(fv>0&&!BAD_SHELLS.includes(fv))return{res:fast219,own:false,ver:fv}} /*221 在線不整包校驗等網路,殼頭/超時即進站*/
  const keys=await race(caches.keys(),2500,[]);
  let best=null;
  for(const k of keys){
   if(!(k.startsWith('pocket-companion-')||k.startsWith('l-companion-'))||k.endsWith('-runtime'))continue;
   const c=await race(caches.open(k),1500,null);if(!c)continue;
   const hit=await race(c.match('./index.html'),1500,null);if(!hit)continue;
   const av=await actualShellVer(hit.clone());
   if(av>0&&(!best||av>best.ver))best={res:hit,own:k===CACHE,ver:av,cache:c};
  }
  if(best){
   try{await best.cache.put('./__sy_shell_ver',new Response(JSON.stringify({ver:best.ver,ok:1})))}catch(_){}
   return{res:best.res,own:best.own,ver:best.ver};
  }
 }catch(_){}
 const cache=await race(caches.open(CACHE),2500,null);
 const own=cache?await race(cache.match('./index.html'),2500,null):null;
 if(own){
  /* -111 救殼根治：絕不只信 meta。meta 說新版、殼其實是崩版時，
     舊版直接餵崩殼且 updateShell 以為已最新永遠不修（自用是實測殼版本才救回）。
     讀殼頭 meta 實測版本，meta 不符就按實測走並修回 meta。 */
  const av=await actualShellVer(own.clone());
  if(av>0){
   const mv=await cachedMetaVer(cache);
   if(mv!==av){try{await cache.put('./__sy_shell_ver',new Response(JSON.stringify({ver:av,ok:1})))}catch(_){}}
   return{res:own,own:true,ver:av};
  }
  const ot=await race(own.clone().text(),9000,'');
  if(ot&&shellComplete(ot)){
   try{await cache.put('./__sy_shell_ver',new Response(JSON.stringify({ver:shellVer(ot),ok:1})))}catch(_){}
   return{res:own,own:true,ver:shellVer(ot)};
  }
  try{await cache.delete('./index.html');await cache.delete('./__sy_shell_ver')}catch(_){}
  return null;
 }
 const any=await race(caches.match('./index.html'),2500,null)||await race(caches.match('./'),2500,null);
 if(any){const av=await actualShellVer(any.clone());if(av>0)return{res:any,own:false,ver:av};const at=await race(any.clone().text(),9000,'');if(at&&shellComplete(at))return{res:any,own:false,ver:shellVer(at)}}
 return null;
}

self.addEventListener('install',event=>{
/* 20261225-44 根治升不上去：旧版 install 要先下完 4.2MB 外壳+图标才
   skipWaiting，慢网络下新 SW 永远激活不了，旧 SW 一直喂旧页面（救援卡/
   白屏怎么重开都在）。现在 install 立刻激活，外壳更新走后台 updateShell，
   打开页面先用缓存进站，绝不拿激活去等下载。 */
event.waitUntil(self.skipWaiting());
});

async function cacheShell(res){
const ver=res.headers.get('x-sy-ver')||'';
try{if(ver&&ver===await meta199('badshell'))return false}catch(_){} /*199 回滾過的壞版不重快取*/
try{const _cur=await anyCachedShell();
 if(_cur&&_cur.ver&&String(_cur.ver)!==ver){const _pc=await caches.open(PREV199);
  await _pc.put('./index.html',_cur.res.clone());
  await _pc.put('./__sy_shell_ver',new Response(JSON.stringify({ver:_cur.ver,ok:1})))}
}catch(_){} /*199 換殼前備份上一版可用殼*/
const put=async()=>{
 const cache=await caches.open(CACHE);
 await cache.put('./index.html',res.clone());
 const back=await cache.match('./index.html');
 if(!back||!await validShell(back)||(ver&&await actualShellVer(back.clone())!==parseInt(ver,10))){await cache.delete('./index.html');await cache.delete('./__sy_shell_ver');throw new Error('shell readback invalid')}
 if(ver)await cache.put('./__sy_shell_ver',new Response(JSON.stringify({ver:parseInt(ver,10)||0,ok:1})));
};
/* 不用 race 掐写入：掐了写入还在后台跑、旧缓存又被清掉，
   iOS 上就留下没 meta/截断的外壳。等写完+读回校验才清旧缓存。 */
/* -136: 不在這裡清舊快取——別的快取裡可能正放著更新的殼，刪了就刷回舊版。
   清理只在 activate 且自己快取有完整殼時做。 */
try{await put();return true}
catch(_){
 try{await cleanupOldShellCaches();await race(caches.delete(RUNTIME),3000,null)}catch(___){}
 try{await put();return true}
 catch(__){return false}
}
}
async function cleanupOldShellCaches(){
try{
const keys=await race(caches.keys(),3000,[]);
for(const k of keys){if(!((k.startsWith('l-companion-')||k.startsWith('pocket-companion-'))&&!KEEP.includes(k)))continue;
const c=await race(caches.open(k),1500,null);const mv=c?await cachedMetaVer(c):0;
if(mv>SHELL_NUM)continue; /* 放著更新殼的快取不刪 */
await race(caches.delete(k),3000,null)}
}catch(_){}
}

self.addEventListener('activate',event=>{
event.waitUntil((async()=>{
await self.clients.claim();
try{
const cache=await race(caches.open(CACHE),3000,null);
await cleanupOldShellCaches();
}catch(_){}
try{const cs=await self.clients.matchAll({type:'window'});
cs.forEach(c=>c.postMessage({type:'SW_UPDATED',version:VERSION}));}catch(_){}
try{await updateShell()}catch(_){} /* -83: 新 SW 激活就修殼，白屏舊殼不用等下次導航 */
})());
});

async function meta199(k,v){try{const c=await caches.open(CACHE);
 if(v===undefined){const r=await c.match('./__sy_'+k+'199');return r?await r.text():''}
 await c.put('./__sy_'+k+'199',new Response(String(v)))}catch(_){return ''}}
self.addEventListener('message',event=>{
const d=event.data||{};
if(d.type==='ENTERED205')event.waitUntil((async()=>{try{for(const n of[ENTERED218,CACHE]){const c=await caches.open(n);await c.put('./__sy_entered205',new Response(String(d.at||Date.now())))}}catch(_){}})()); /*218*/if(d.type==='BOOT_OK199')event.waitUntil(meta199('bootok',d.ver||SHELL_VER)); /*199 新殼啟動成功標記*/
if(d.type==='SKIP_WAITING')self.skipWaiting();
if(d.type==='GET_VERSION'&&event.source)event.source.postMessage({type:'SW_VERSION',version:VERSION});
});

self.addEventListener('fetch',event=>{
if(!self.caches||typeof fetch!=='function')return; /* 老平板浏览器缺 API 就不拦截，页面直连网络，不白屏 */
const req=event.request;
if(req.method!=='GET')return;
if(req.headers.has('range'))return;
const url=new URL(req.url);
const sameOrigin=url.origin===self.location.origin;
if(!sameOrigin&&!FONT_HOSTS.includes(url.hostname))return;
if(sameOrigin&&NO_CACHE.test(url.pathname))return;
if(sameOrigin&&url.searchParams.has('__syrescue')){event.respondWith((async()=>{const res=await fetchShellOne(RESCUE_MIN,0);if(res){event.waitUntil(cacheShell(res.clone()));return res}return new Response('',{status:503,statusText:'Rescue pending'})})());return}
if(sameOrigin&&(url.pathname.endsWith('/sw.js')||url.pathname.endsWith('/app/version.json')||url.searchParams.has('__vcheck')))return;
if(sameOrigin&&url.pathname.endsWith('/index.html'))return; /* -111：資產路徑絕不覆寫外殼快取，避免 CDN 滯後舊殼蓋掉新殼、meta 卻說新版 */
if(sameOrigin&&(/\/app\//.test(url.pathname)||/\.(apk|zip)$/i.test(url.pathname)))return; /*190 APK下載絕不攔截,覆蓋安裝救援路徑*/
if(req.mode==='navigate'){if(sameOrigin&&!(url.pathname.endsWith('/')||url.pathname.endsWith('/index.html')))return; /*190 只有站內路由給殼*/
if(IN_APK163)return; /*163 原生intercept供殼*/ event.respondWith(handleNavigate(event).catch(()=>offlineRes()));return}
event.respondWith(handleAsset(event,req,sameOrigin).catch(()=>new Response('',{status:504,statusText:'Offline'})));
});

const isCore=url=>CORE.some(f=>new URL(f,self.location).href===url)||url===new URL('./',self.location).href;

/* 打开页面：缓存外壳立刻给（写入时已校验完整，不再整份重读），
 * 后台先查 version.json 小文件，真有新版才拉外壳。
 * 更新跳转（syboot/syfresh）直拉网络新版，拉不到退回缓存进站。
 * 全程带超时：任何一步卡住都退回缓存/自救页，绝不白屏挂死。 */
async function handleNavigate(event){
const recovering=new URL(event.request.url).searchParams.has('syboot')||new URL(event.request.url).searchParams.has('syfresh');
const cached=await anyCachedShell();
const cachedOk=!!cached;
/* 20261225-43：有缓存立刻给缓存进站，绝不先等网络（旧版等 8~10 秒拉新版，
   慢网络拉不到又退回旧版，用户干等还升不上去）。新版在后台下好，
   页面收到通知后在开机窗口自动换上，或弹可点的小提示。 */
/* 20261225-44：有缓存一律立刻进站（包括 syboot/syfresh 恢复跳转），
   绝不先等网络拉新版——等不到就白屏/落到原生没能载入页。新版后台下。 */
if(cachedOk){
 try{const _att=await meta199('bootattempt'),_ok=await meta199('bootok');
  const _cv='20261226-'+String(cached.ver).slice(-3);
  if(_att===_cv&&_ok!==_cv){
   const _pc=await caches.open(PREV199);const _prev=await _pc.match('./index.html');
   const _pv=_prev?await actualShellVer(_prev.clone()):0;
   if(_prev&&_pv&&_pv<cached.ver){
    await meta199('badshell',String(cached.ver));
    const _keys=await caches.keys();
    for(const _k of _keys){if(_k===PREV199||!_k.startsWith('pocket-companion-'))continue;
     try{const _c=await caches.open(_k);const _h=await _c.match('./index.html');
      if(_h&&await actualShellVer(_h.clone())===cached.ver){await _c.delete('./index.html');await _c.delete('./__sy_shell_ver')}}catch(_){}}
    await meta199('bootattempt','20261226-'+String(_pv).slice(-3));
    event.waitUntil(updateShell());
    return _prev; /*199 新殼沒啟動成功:回滾上一版可用殼,數據不動*/
   }
  }
  await meta199('bootattempt',_cv);
 }catch(_){}
}
if(cachedOk&&BAD_SHELLS.includes(cached.ver)){event.waitUntil(updateShell(true));return offlineRes()} /*164 崩殼救援不延後*/ /*162 有殼先進站,不擋門口下載*/
if(cachedOk&&cached.ver<SHELL_NUM){ /*228 冷啟舊殼(iOS主畫面卡舊版):有界拉新殼,拉不到退回快取進站;已進站session不導航不重載*/
 const _fresh228=await race(fetchShellOne(SHELL_NUM,0),4000,null);
 if(_fresh228){event.waitUntil(cacheShell(_fresh228.clone()));return _fresh228}
 event.waitUntil(updateShell());return cached.res}
if(cachedOk){event.waitUntil(updateShell());return cached.res}
if(recovering){
 const res=await fetchShellOne(RESCUE_MIN,0);
 if(res){event.waitUntil(cacheShell(res.clone()));return res}
 return offlineRes();
}
const res=await race(fetchShellOne(RESCUE_MIN,0),7000,null); /*221 無殼有界7秒,自救頁重連不干等20秒*/
if(res){event.waitUntil(cacheShell(res.clone()));return res}
try{const direct219=await fetch('./index.html?__vcheck='+Date.now(),{cache:'no-store'});
 if(direct219&&direct219.ok){const t219=await direct219.clone().text();
  if(t219.length>500000&&t219.includes('id="mainApp"')){ /*219 可用殼直給,不因完整性門檻死在離線頁*/
   const r219=new Response(t219,{status:200,headers:{'Content-Type':'text/html;charset=utf-8','x-sy-ver':String(shellVerHead(t219))}});
   event.waitUntil(cacheShell(r219.clone()));return r219}}}catch(_){}
return offlineRes();
}

let lastShellCheck=0;let rescueNav163At=0;
async function rescueNav163(cs){const now=Date.now();if(now-rescueNav163At<120000)return;try{const _er=await caches.match('./__sy_entered205');const _ok207=await meta199('bootok');if(_er||_ok207)return /*218 entered/bootok任一存在永不navigate*/ /*214 進站過永不導航重載,標記不過期*/}catch(_){} /*207 進站閂鎖過期/未啟動成功不擋救援;真進站不重載*/rescueNav163At=now;for(const c of cs){try{await c.navigate(c.url)}catch(_){}}} /*163 救援導航限一次,絕不循環重載*/
async function autoUpd153(){try{const c=await race(caches.open('sy-update-pref153'),1500,null);if(!c)return true;const r=await race(c.match('./__auto_update'),1500,null);if(!r)return true;return (await race(r.text(),1500,'1'))!=='0'}catch(_){return true}}
let shell164At=0;
async function updateShell(urgent164){
if(IN_APK163)return;
if(!urgent164&&!shell164At){shell164At=Date.now();const _cv169=await anyCachedShell();if(!_cv169||_cv169.ver>=SHELL_NUM)await new Promise(r=>setTimeout(r,25000))} /*228 殼已舊不延後背景下新殼,下次冷啟直接新版*/ /*169 卡住版立即救援,不等25秒*/ /*164 先進站,背景下殼延後不搶解析*/ /*163 APK內不背景下殼搶解析*/
try{
if(Date.now()-lastShellCheck<60*1000)return; /*163 背景查殼降頻,不跟開機解析搶*/
lastShellCheck=Date.now();
const cache=await race(caches.open(CACHE),3000,null);
const cachedNow=await anyCachedShell();const ownVer=cachedNow?cachedNow.ver:0; /* 實測殼版本，不信任任一快取 meta 的最大值 */
const ctl=(()=>{try{return new AbortController()}catch(_){return null}})();
const to=ctl?setTimeout(()=>{try{ctl.abort()}catch(_){}},6000):null;
let latest=0;
try{
 const r=await fetch('./app/version.json?t='+Date.now(),{cache:'no-store',signal:ctl?ctl.signal:undefined});
 if(r&&r.ok){const j=await r.json();latest=verNum(j&&j.webVersion)}
}catch(_){}
if(to)clearTimeout(to);
if(ownVer&&ownVer>STUCK_MAX&&!BAD_SHELLS.includes(ownVer)&&!(await autoUpd153()))return; /* -153 關自動更新：不背景換殼，壞殼救援除外 */
const target=Math.max(latest||0,SHELL_NUM);
if(ownVer&&ownVer>=target)return; /* ownVer=0（无 meta/外壳坏）必须直拉修复，不许跳过；version.json 滯後也不擋新殼 */
let res=await fetchShellOne(target,0);
if(!res&&(!ownVer||BAD_SHELLS.includes(ownVer)))res=await fetchShellOne(RESCUE_MIN,0); /* Pages 未同步到最新時先用已修版替掉崩殼 */
if(!res){return} /*163 下載失敗保留節流,不立刻重下搶解析*/
const newVer=parseInt(res.headers.get('x-sy-ver')||'0',10)||0;
if(ownVer&&newVer<ownVer)return;
const saved=await cacheShell(res.clone());
if(!saved){return} /*163 寫殼失敗不導航重載(循環卡10%根因),留在當前頁,節流後再試*/
if(ownVer&&newVer<=ownVer)return; /* 同版不通知，避免页面无意义重载闪白 */
const cs=await self.clients.matchAll({type:'window'});
cs.forEach(c=>c.postMessage({type:'SHELL_UPDATED',version:VERSION,shellChanged:true,hash:String(newVer)}));
/* -83 已白屏舊殼自動恢復：快取無完整性 meta（ownVer=0）代表舊殼壞/缺，
   新殼驗證寫入後把窗口原地導到新殼一次；meta 已寫，下次不再導，不循環。
   正常使用中（ownVer>0）只通知頁面彈藥丸，不打斷。不清用戶數據。 */
if(!ownVer||BAD_SHELLS.includes(ownVer)){ /*218 正常舊版只藥丸,絕不navigate重載*/ /*207 <=206卡住版新殼就緒導航一次;rescueNav查bootok,真進站不打斷*/try{const _rc=await caches.open(CACHE);const _rk='./__sy_rescue_nav_'+newVer;if(!await _rc.match(_rk)){await _rc.put(_rk,new Response('1'));await rescueNav163(cs)}}catch(_){}} /*176 救援導航每版只一次,SW重啟不重複*/
return newVer;
}catch(_){return 0}
}

async function handleAsset(event,req,sameOrigin){
const cached=await race(caches.match(req),2500,null);
const fetching=fetch(req,{cache:'no-cache'}).then(async res=>{
if(res&&(res.status===200||res.type==='opaque')){
const name=sameOrigin&&isCore(req.url)?CACHE:RUNTIME;
try{
const cache=await caches.open(name);
await race(cache.put(req,res.clone()),5000,null);
if(name===RUNTIME)trimRuntime(cache);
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
for(let i=0;i<keys.length-RUNTIME_MAX;i++)await cache.delete(keys[i]);
}catch(_){}
}

self.addEventListener('notificationclick',event=>{
event.notification.close();
const d=event.notification.data||{};
event.waitUntil((async()=>{
const cs=await self.clients.matchAll({type:'window',includeUncontrolled:true});
for(const c of cs){try{await c.focus();c.postMessage(d.call?{type:'SY_CALL_CLICK',callId:d.callId}:{type:'SY_NOTICE_CLICK',app:d.app,key:d.key});return}catch(_){}}
await self.clients.openWindow('./');
})());
});
