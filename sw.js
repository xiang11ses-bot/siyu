/* Pocket Companion — Service Worker（离线优先 · 安全更新）
 * 改了 sw.js 本身或想强制所有设备换新缓存时，把 VERSION 加 1 即可。 */
const VERSION='v182';
const CACHE='pocket-companion-'+VERSION;          // 程序外壳（随版本更换）
const RUNTIME='pocket-companion-runtime';         // 运行时资源（图片、字体等，跨版本保留）
const KEEP=[CACHE,RUNTIME];
const RUNTIME_MAX=150;                       // 运行时缓存最多条数，防止撑爆 iPhone 存储
const CORE=['./index.html','./manifest.json','./icon-192.png','./icon-512.png','./icon-maskable-192.png','./icon-maskable-512.png'];
const FONT_HOSTS=['fonts.googleapis.com','fonts.gstatic.com'];
/* 同源下的 AI / 接口路径：永远不缓存、不拦截，避免旧缓存伪装成功 */
const NO_CACHE=/^\/(api|v1|ai|chat|completions?)(\/|$)/i;
/* 完整性校验：截断的 index.html 绝不写进缓存（旧缓存继续可用），避免开屏读到半个文件 */
function shellComplete(t){return typeof t==='string'&&t.length>500000&&t.includes('id="mainApp"')&&t.includes('window.__appReady=1')&&/SY_MAIN_END_\d{8}/.test(t) /* 带日期的尾部标记只在 mainApp 末尾，启动脚本里的字面量骗不过 */&&/<\/html>\s*$/.test(t)}
async function validShell(res){try{return shellComplete(await res.clone().text())}catch(_){return false}}
const OFFLINE_HTML='<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>私屿</title><body style="font-family:-apple-system,sans-serif;text-align:center;padding:36vh 24px 0;color:#4a4066;background:#f6f7f9">没能载入私屿<br><span style="font-size:13px;color:#8a81a3">检查一下网络，再点重新载入，资料不会丢。</span><br><button onclick="location.replace(location.pathname+\'?syfresh=\'+Date.now())" style="margin-top:18px;border:0;border-radius:999px;padding:11px 26px;font-size:15px;color:#fff;background:linear-gradient(135deg,#9a8ab5,#7d6ba3)">重新载入</button></body>';


/* 多源拉外壳（20261225-21，潘寒 iPhone WiFi 路由到 github.io 不通、流量才快）：
 * 同源 + jsDelivr + raw + gh-proxy 并行竞速，谁先返回完整外壳用谁，其余中止；
 * 镜像若是旧缓存（版本比本机缓存还旧）不用，绝不降级。 */
function shellVer(t){const m=/SY_VERSION='(\d{8})-(\d+)'/.exec(t||'');return m?parseInt(m[1],10)*1000+parseInt(m[2],10):0}
async function fetchShellMulti(minVer,ms){
const srcs=['./index.html?syfresh='+Date.now(),
'https://cdn.jsdelivr.net/gh/xiang11ses-bot/siyu@main/index.html',
'https://raw.githubusercontent.com/xiang11ses-bot/siyu/main/index.html',
'https://gh-proxy.com/https://raw.githubusercontent.com/xiang11ses-bot/siyu/main/index.html'];
const ctrls=srcs.map(()=>new AbortController());
const jobs=srcs.map((u,i)=>{(async()=>{
const t=setTimeout(()=>ctrls[i].abort(),ms);
try{
const res=await fetch(u,{cache:'no-store',signal:ctrls[i].signal});
if(!res||!res.ok)throw new Error('bad');
const text=await res.text();
if(!shellComplete(text))throw new Error('incomplete');
if(minVer&&shellVer(text)<minVer)throw new Error('stale');
if(minVer&&i>0&&shellVer(text)<=minVer)throw new Error('mirror not newer');
return text;
}finally{clearTimeout(t)}
})()});
try{
const text=await Promise.any(jobs);
ctrls.forEach(c=>{try{c.abort()}catch(_){}});
return new Response(text,{status:200,headers:{'Content-Type':'text/html;charset=utf-8'}});
}catch(_){return null}
}
async function cachedVer(res){try{return res?shellVer(await res.clone().text()):0}catch(_){return 0}}

/* ---------- 安装：轻量安装，绝不因大文件外壳卡死更新 ----------
 * 20261225-11（潘寒 iPhone12 网页版卡在 20261225-1）：旧版安装时要先把
 * 4.2MB 的 index.html 拉下来完整校验、还往缓存里存两份，iOS 上拉取慢/
 * 写缓存失败（Cache Storage 配额）就整次放弃更新，永远卡在旧版。
 * 现在安装只预缓存小文件就立即接管；外壳在打开页面时从网络拉新版，
 * 写缓存失败也照样把新版给页面（见 handleNavigate），不再退回旧版。 */
self.addEventListener('install',event=>{
event.waitUntil((async()=>{
try{
const cache=await caches.open(CACHE);
for(const f of CORE.slice(1)){try{await cache.add(new Request(f,{cache:'reload'}))}catch(_){}}
}catch(_){}
await self.skipWaiting(); /* 立即接管；页面在打开/切回/手动检查时刷新一次 */
})());
});

/* 把新外壳写进本版缓存（只存一份，不再 './' 与 './index.html' 双份占配额）。
 * 写失败多半是旧版本缓存堆积占满配额：清掉旧外壳缓存后重试一次。
 * 返回是否写成功；失败也不影响把新版返回给页面。 */
async function cacheShell(res){
try{
const cache=await caches.open(CACHE);
await cache.put('./index.html',res.clone());
await cleanupOldShellCaches();
return true;
}catch(_){
try{
await cleanupOldShellCaches();
const cache=await caches.open(CACHE);
await cache.put('./index.html',res.clone());
return true;
}catch(__){return false}
}
}
async function cleanupOldShellCaches(){
try{
const keys=await caches.keys();
await Promise.all(keys.filter(k=>(k.startsWith('l-companion-')||k.startsWith('pocket-companion-'))&&!KEEP.includes(k)).map(k=>caches.delete(k)));
}catch(_){}
}

/* ---------- 激活：接管并通知页面；本版外壳已缓存才清旧缓存 ----------
 * 本版外壳还没缓存时保留旧缓存作离线兜底，cacheShell 写成功后会清掉。 */
self.addEventListener('activate',event=>{
event.waitUntil((async()=>{
try{
const cache=await caches.open(CACHE);
if(await cache.match('./index.html'))await cleanupOldShellCaches();
}catch(_){}
await self.clients.claim();
const cs=await self.clients.matchAll({type:'window'});
cs.forEach(c=>c.postMessage({type:'SW_UPDATED',version:VERSION}));
})());
});

/* ---------- 页面消息：SKIP_WAITING 立即启用新版 / GET_VERSION 查询版本 ---------- */
self.addEventListener('message',event=>{
const d=event.data||{};
if(d.type==='SKIP_WAITING')self.skipWaiting();
if(d.type==='GET_VERSION'&&event.source)event.source.postMessage({type:'SW_VERSION',version:VERSION});
});

/* ---------- 请求拦截 ---------- */
self.addEventListener('fetch',event=>{
const req=event.request;
if(req.method!=='GET')return;                       // POST（AI 请求等）一律放行
if(req.headers.has('range'))return;                 // 音视频分段请求交给浏览器
const url=new URL(req.url);
const sameOrigin=url.origin===self.location.origin;
if(!sameOrigin&&!FONT_HOSTS.includes(url.hostname))return;   // 其他跨域（含 AI 服务）不拦截
if(sameOrigin&&NO_CACHE.test(url.pathname))return;           // 同源接口不缓存
if(sameOrigin&&(url.pathname.endsWith('/sw.js')||url.pathname.endsWith('/app/version.json')||url.searchParams.has('__vcheck')))return; // 版本检查永远直达网络，不进缓存
if(req.mode==='navigate'){event.respondWith(handleNavigate(event));return}
event.respondWith(handleAsset(event,req,sameOrigin));
});

const isCore=url=>CORE.some(f=>new URL(f,self.location).href===url)||url===new URL('./',self.location).href;

/* 打开页面：本版外壳优先读缓存，同时后台检查更新 */
async function handleNavigate(event){
const cache=await caches.open(CACHE).catch(()=>null);
const own=cache?await cache.match('./index.html'):null;
const recovering=new URL(event.request.url).searchParams.has('syboot')||new URL(event.request.url).searchParams.has('syfresh');
/* 更新跳转（syboot/syfresh）必须直拉网络新版：旧版这里算了 recovering 却没用，
   照样把本版旧缓存喂回页面，iOS 网页版点多少次更新都升不上去（潘寒卡 -12）。
   拉不到完整新版才退回缓存进站，不白屏。 */
if(recovering){
const fb=own||(await caches.match('./index.html'))||(await caches.match('./'));
const res=await fetchShellMulti(await cachedVer(fb),fb?9000:20000);
if(res){event.waitUntil(cacheShell(res.clone()));return res}
if(fb&&(await validShell(fb)))return fb;
return new Response(OFFLINE_HTML,{status:200,headers:{'Content-Type':'text/html;charset=utf-8'}});
}
if(own&&(await validShell(own))){event.waitUntil(updateShell());return own}
const anyCached=own||(await caches.match('./index.html'))||(await caches.match('./'));
if(anyCached&&(await validShell(anyCached))){event.waitUntil(updateShell());return anyCached}
/* 无缓存 / 只有旧版缓存 / 页面要求更新：绕过 HTTP 缓存抓新版。
 * 关键兜底（iOS）：抓到完整新版就直接返回给页面，写缓存失败
 * （配额等）绝不再退回旧版——旧版就是这样卡死的。 */
try{
let res=await fetchShellMulti(await cachedVer(anyCached),anyCached?9000:20000);
if(!res&&anyCached&&(await validShell(anyCached))){event.waitUntil(updateShell());return anyCached}
if(res){
 event.waitUntil(cacheShell(res.clone()));
 return res;
}
/* 截断/不完整的外壳绝不返回给页面（会白屏且重新载入还是同一份坏缓存）：
 * 只退回完整旧缓存，没有就给带重新载入按钮的失败页，不白屏。 */
if(anyCached&&(await validShell(anyCached)))return anyCached;
throw new Error('shell fetch failed');
}catch(_){
if(anyCached&&(await validShell(anyCached)))return anyCached;
return new Response(OFFLINE_HTML,{status:200,headers:{'Content-Type':'text/html;charset=utf-8'}});
}
}

/* 后台更新外壳；内容真的变了才通知页面「新版本已下载」 */
async function updateShell(){
try{
const cache0=await caches.open(CACHE).catch(()=>null);
const res=await fetchShellMulti(await cachedVer(cache0?await cache0.match('./index.html'):null),20000);
if(!res)return;   // 多源都拉不到完整外壳：保持现有缓存，不写坏文件
const cache=await caches.open(CACHE);
const oldRes=await cache.match('./index.html');
const [nb,ob]=await Promise.all([res.clone().arrayBuffer(),oldRes?oldRes.arrayBuffer():Promise.resolve(null)]);
let changed=!ob,nh='';
if(ob){
const h=async b=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',b))).map(x=>x.toString(16).padStart(2,'0')).join('');
nh=await h(nb);changed=nh!==(await h(ob));
}
if(!changed)return;
await cacheShell(res.clone()); /* 写缓存失败也通知页面：刷新时会直拉网络新版 */
const cs=await self.clients.matchAll({type:'window'});
cs.forEach(c=>c.postMessage({type:'SHELL_UPDATED',version:VERSION,shellChanged:true,hash:nh.slice(0,16)}));
}catch(_){/* 网络不可用：保持现有缓存 */}
}

/* 其他资源：优先缓存，同时后台刷新（stale-while-revalidate） */
async function handleAsset(event,req,sameOrigin){
const cached=await caches.match(req);
const fetching=fetch(req,{cache:'no-cache'}).then(async res=>{
if(res&&(res.status===200||res.type==='opaque')){
const name=sameOrigin&&isCore(req.url)?CACHE:RUNTIME;
try{
const cache=await caches.open(name);
await cache.put(req,res.clone());
if(name===RUNTIME)trimRuntime(cache);
}catch(_){/* 存储空间不足时忽略，不影响正常显示 */}
}
return res;
}).catch(()=>null);
if(cached){event.waitUntil(fetching);return cached}
const res=await fetching;
return res||new Response('',{status:504,statusText:'Offline'});
}

async function trimRuntime(cache){
try{
const keys=await cache.keys();
for(let i=0;i<keys.length-RUNTIME_MAX;i++)await cache.delete(keys[i]);
}catch(_){}
}

/* 网页版通知点击：聚焦已有页面并让它打开对应聊天，没有页面就新开 */
self.addEventListener('notificationclick',event=>{
event.notification.close();
const d=event.notification.data||{};
event.waitUntil((async()=>{
const cs=await self.clients.matchAll({type:'window',includeUncontrolled:true});
for(const c of cs){try{await c.focus();c.postMessage({type:'SY_NOTICE_CLICK',app:d.app,key:d.key});return}catch(_){}}
await self.clients.openWindow('./');
})());
});
