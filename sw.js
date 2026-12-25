/* Pocket Companion — Service Worker（离线优先 · 安全更新）
 * 改了 sw.js 本身或想强制所有设备换新缓存时，把 VERSION 加 1 即可。
 * 20261225-25（潘寒 iPhone 网页版流量也白屏）：导航处理绝不挂死/抛错——
 * 旧版每次打开都并行拉 4 份 4MB 外壳+整份读缓存校验，iOS 上 SW 被系统
 * 杀掉或缓存操作卡住，页面就一直纯白、连重新载入卡都出不来。
 * 现在：缓存外壳直接给（写入时已校验，不再整份重读）；后台更新先查
 * 小小的 version.json，真有新版才拉外壳；多源错峰启动不并行轰炸；
 * 所有缓存操作带超时，任何一步卡住都退回缓存/自救页，绝不白屏。 */
const VERSION='v191';
const CACHE='pocket-companion-'+VERSION;
const RUNTIME='pocket-companion-runtime';
const KEEP=[CACHE,RUNTIME];
const RUNTIME_MAX=150;
const CORE=['./index.html','./manifest.json','./icon-192.png','./icon-512.png','./icon-maskable-192.png','./icon-maskable-512.png'];
const FONT_HOSTS=['fonts.googleapis.com','fonts.gstatic.com'];
const NO_CACHE=/^\/(api|v1|ai|chat|completions?)(\/|$)/i;
function shellComplete(t){return typeof t==='string'&&t.length>500000&&t.includes('id="mainApp"')&&t.includes('window.__appReady=1')&&/SY_MAIN_END_\d{8}/.test(t)&&/<\/html>\s*$/.test(t)}
function shellVer(t){const m=/SY_VERSION='(\d{8})-(\d+)'/.exec(t||'');return m?parseInt(m[1],10)*1000+parseInt(m[2],10):0}
function verNum(v){const m=/^(\d{8})-(\d+)$/.exec(String(v||''));return m?parseInt(m[1],10)*1000+parseInt(m[2],10):0}
function race(p,ms,fallback){return Promise.race([Promise.resolve(p).catch(()=>fallback),new Promise(r=>setTimeout(()=>r(fallback),ms))])}
async function validShell(res){if(!res)return false;return race(res.clone().text().then(t=>shellComplete(t)),9000,false)}
const OFFLINE_HTML='<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>私屿</title><body style="font-family:-apple-system,sans-serif;text-align:center;padding:30vh 24px 0;color:#4a4066;background:#f6f7f9"><div id="m">正在从备用线路载入私屿…<br><span style="font-size:13px;color:#8a81a3">资料不会丢，不要清除网站数据。</span></div><br><button id="b" onclick="syFix()" style="margin:18px 6px 0;border:0;border-radius:999px;padding:11px 26px;font-size:15px;color:#fff;background:linear-gradient(135deg,#9a8ab5,#7d6ba3)">修复载入</button><script>var SRC=["https://cdn.jsdelivr.net/gh/xiang11ses-bot/siyu@main/index.html","https://gh-proxy.com/https://raw.githubusercontent.com/xiang11ses-bot/siyu/main/index.html","https://raw.githubusercontent.com/xiang11ses-bot/siyu/main/index.html","./index.html?syfresh="+Date.now()];function ok(t){return t&&t.length>500000&&t.indexOf("mainApp")>0&&t.indexOf("__appReady")>0}function enter(t){if(t.indexOf("<base")<0)t=t.replace(/<head[^>]*>/i,"$&<base href=\""+location.origin+location.pathname.replace(/[^/]*$/,"")+"\">");document.open();document.write(t);document.close()}function syFix(){var m=document.getElementById("m"),i=0;document.getElementById("b").disabled=true;function next(){if(i>=SRC.length){m.innerHTML="备用线路也没连上，换 Wi-Fi/流量后再点修复载入。<br><span style=\"font-size:13px;color:#8a81a3\">资料都在，不要清除网站数据。</span>";document.getElementById("b").disabled=false;return}m.textContent="正在从备用线路载入私屿…（"+(i+1)+"/"+SRC.length+"）";fetch(SRC[i++],{cache:"no-store"}).then(function(r){if(!r.ok)throw 0;return r.text()}).then(function(t){if(!ok(t))throw 0;enter(t)}).catch(next)}next()}syFix();<\/script></body>';
function offlineRes(){return new Response(OFFLINE_HTML,{status:200,headers:{'Content-Type':'text/html;charset=utf-8'}})}

/* 多源拉外壳（错峰版）：同源先行，1.2 秒没回来才启动 jsDelivr，再不行
 * raw、gh-proxy。谁先返回完整外壳用谁，其余立刻中止。不再 4 份 4MB
 * 并行下载把 iOS 的 SW 进程撑爆。镜像若不比本机缓存新就不用，绝不降级。 */
function fetchShellMulti(minVer,ms){
const srcs=['https://cdn.jsdelivr.net/gh/xiang11ses-bot/siyu@main/index.html',
'./index.html?syfresh='+Date.now(),
'https://raw.githubusercontent.com/xiang11ses-bot/siyu/main/index.html',
'https://gh-proxy.com/https://raw.githubusercontent.com/xiang11ses-bot/siyu/main/index.html'];
return new Promise(resolve=>{
let done=false,pending=srcs.length;
const ctrls=srcs.map(()=>{try{return new AbortController()}catch(_){return null}});
const finish=text=>{if(done)return;done=true;ctrls.forEach(c=>{try{if(c)c.abort()}catch(_){}});
 if(!text){resolve(null);return}
 resolve(new Response(text,{status:200,headers:{'Content-Type':'text/html;charset=utf-8','x-sy-ver':String(shellVer(text))}}))};
const overall=setTimeout(()=>finish(null),ms);
srcs.forEach((u,i)=>{
 setTimeout(async()=>{
  if(done)return;
  const t=setTimeout(()=>{try{if(ctrls[i])ctrls[i].abort()}catch(_){}},Math.max(3000,ms-i*1200));
  try{
   const res=await fetch(u,{cache:'no-store',signal:ctrls[i]?ctrls[i].signal:undefined});
   if(!res||!res.ok)throw new Error('bad');
   const text=await res.text();
   if(!shellComplete(text))throw new Error('incomplete');
   if(minVer&&shellVer(text)<minVer)throw new Error('stale');
   if(minVer&&i>0&&shellVer(text)<=minVer)throw new Error('mirror not newer');
   clearTimeout(overall);finish(text);
  }catch(_){
   if(--pending<=0){clearTimeout(overall);finish(null)}
  }finally{clearTimeout(t)}
 },i*1200);
});
});
}
async function cachedMetaVer(cache){
 try{
  const m=cache?await race(cache.match('./__sy_shell_ver'),1500,null):null;
  if(m){const t=await race(m.text(),1500,'0');try{const j=JSON.parse(t);return j&&j.ok?(parseInt(j.ver,10)||0):0}catch(_){return 0}}
 }catch(_){}
 return 0;
}
async function anyCachedShell(){if(!self.caches)return null;
 const own=await race(caches.open(CACHE).then(c=>c.match('./index.html')),2500,null);
 if(own)return{res:own,own:true};
 const any=await race(caches.match('./index.html'),2500,null)||await race(caches.match('./'),2500,null);
 return any?{res:any,own:false}:null;
}

self.addEventListener('install',event=>{
event.waitUntil((async()=>{
try{
const cache=await race(caches.open(CACHE),3000,null);
if(cache)for(const f of CORE.slice(1)){await race(cache.add(new Request(f,{cache:'reload'})),3000,null)}
const shell=await fetchShellMulti(0,15000);if(shell)await cacheShell(shell.clone());
}catch(_){}
await self.skipWaiting();
})());
});

async function cacheShell(res){
const ver=res.headers.get('x-sy-ver')||'';
const put=async()=>{
 const cache=await caches.open(CACHE);
 await cache.put('./index.html',res.clone());
 const back=await cache.match('./index.html');
 if(!back||!await validShell(back)){await cache.delete('./index.html');await cache.delete('./__sy_shell_ver');throw new Error('shell readback invalid')}
 if(ver)await cache.put('./__sy_shell_ver',new Response(JSON.stringify({ver:parseInt(ver,10)||0,ok:1})));
};
try{await race(put(),8000,null);await cleanupOldShellCaches();return true}
catch(_){
 try{await cleanupOldShellCaches();await race(put(),8000,null);return true}
 catch(__){return false}
}
}
async function cleanupOldShellCaches(){
try{
const keys=await race(caches.keys(),3000,[]);
await Promise.all(keys.filter(k=>(k.startsWith('l-companion-')||k.startsWith('pocket-companion-'))&&!KEEP.includes(k)).map(k=>race(caches.delete(k),3000,null)));
}catch(_){}
}

self.addEventListener('activate',event=>{
event.waitUntil((async()=>{
try{
const cache=await race(caches.open(CACHE),3000,null);
if(cache&&await race(cache.match('./index.html'),2000,null))await cleanupOldShellCaches();
}catch(_){}
await self.clients.claim();
const cs=await self.clients.matchAll({type:'window'});
cs.forEach(c=>c.postMessage({type:'SW_UPDATED',version:VERSION}));
})());
});

self.addEventListener('message',event=>{
const d=event.data||{};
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
if(sameOrigin&&(url.pathname.endsWith('/sw.js')||url.pathname.endsWith('/app/version.json')||url.searchParams.has('__vcheck')))return;
if(req.mode==='navigate'){event.respondWith(handleNavigate(event).catch(()=>offlineRes()));return}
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
const cache0=await race(caches.open(CACHE),2500,null);
const ownVer0=await cachedMetaVer(cache0);
const cachedOk=!!cached; /* 有缓存先给缓存进站，绝不因缺校验标记删掉再靠网络重拉 */
if(!recovering&&cachedOk){event.waitUntil(updateShell());return cached.res}
if(recovering){
 const res=await fetchShellMulti(0,cachedOk?12000:45000);
 if(res){event.waitUntil(cacheShell(res.clone()));return res}
 if(cachedOk)return cached.res;
 return offlineRes();
}
const res=await fetchShellMulti(0,45000);
if(res){event.waitUntil(cacheShell(res.clone()));return res}
return offlineRes();
}

let lastShellCheck=0;
async function updateShell(){
try{
if(Date.now()-lastShellCheck<5*60*1000)return;
lastShellCheck=Date.now();
const cache=await race(caches.open(CACHE),3000,null);
const ownVer=await cachedMetaVer(cache);
const ctl=(()=>{try{return new AbortController()}catch(_){return null}})();
const to=ctl?setTimeout(()=>{try{ctl.abort()}catch(_){}},6000):null;
let latest=0;
try{
 const r=await fetch('./app/version.json?t='+Date.now(),{cache:'no-store',signal:ctl?ctl.signal:undefined});
 if(r&&r.ok){const j=await r.json();latest=verNum(j&&j.webVersion)}
}catch(_){}
if(to)clearTimeout(to);
if(latest&&ownVer&&latest<=ownVer)return;
const res=await fetchShellMulti(latest>ownVer?latest:0,25000);
if(!res)return;
const newVer=parseInt(res.headers.get('x-sy-ver')||'0',10)||0;
if(ownVer&&newVer<ownVer)return;
await cacheShell(res.clone());
const cs=await self.clients.matchAll({type:'window'});
cs.forEach(c=>c.postMessage({type:'SHELL_UPDATED',version:VERSION,shellChanged:true,hash:String(newVer)}));
}catch(_){}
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
for(const c of cs){try{await c.focus();c.postMessage({type:'SY_NOTICE_CLICK',app:d.app,key:d.key});return}catch(_){}}
await self.clients.openWindow('./');
})());
});
