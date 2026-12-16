"use strict";var Privasys=(()=>{var J=Object.defineProperty;var He=Object.getOwnPropertyDescriptor;var $e=Object.getOwnPropertyNames;var ze=Object.prototype.hasOwnProperty;var We=(o,e)=>{for(var t in e)J(o,t,{get:e[t],enumerable:!0})},je=(o,e,t,r)=>{if(e&&typeof e=="object"||typeof e=="function")for(let n of $e(e))!ze.call(o,n)&&n!==t&&J(o,n,{get:()=>e[n],enumerable:!(r=He(e,n))||r.enumerable});return o};var De=o=>je(J({},"__esModule",{value:!0}),o);var mt={};We(mt,{ApprovalRequiredError:()=>I,AuthFrame:()=>Z,ConnectError:()=>g,DEFAULT_REQUEST_TIMEOUT:()=>$,IdpGate:()=>X,InsufficientCreditsError:()=>R,RequestRefusedError:()=>O,RequestTimeoutError:()=>F,SdkVersionError:()=>k,UnsealedAnswerError:()=>T});var B="/auth/v1/";var k=class extends Error{constructor(e,t){super(t),this.name="SdkVersionError",this.side=e}};function M(o,e,t=1,r=1){let n=o.protocol,s=o.minClient;return typeof n!="number"?null:typeof s=="number"&&t<s?new k("client",`This page's copy of the Privasys Auth SDK (protocol ${t}) is too old for the sign-in frame at ${e} (it serves protocol ${s} and later). Update it: load https://privasys.id/auth/v1/privasys-auth-client.iife.js, or upgrade @privasys/auth, and ship the new copy.`):n<r?new k("frame",`The sign-in frame at ${e} (protocol ${n}) is older than this copy of the Privasys Auth SDK needs (protocol ${r}). Check the frame path, or use the SDK that matches the frame.`):(t<n&&!se&&(se=!0,console.warn(`[privasys] This page's copy of the Privasys Auth SDK (protocol ${t}) is older than the sign-in frame (protocol ${n}). It still works; update the copy before the frame stops serving it.`)),null)}var se=!1;function ie(o,e){if(!e.startsWith("/"))throw new Error('AuthFrame: the path must start with "/"');let t=new URL(o);if(t.protocol!=="https:")throw new Error("AuthFrame: the direct origin must be https");let r=new URL(e,t);if(r.origin!==t.origin)throw new Error("AuthFrame: the path must stay on the direct origin");return r.toString()}function ae(o){return o==null?{}:o instanceof Uint8Array?{bytes:o}:o instanceof ArrayBuffer?{bytes:new Uint8Array(o)}:typeof o=="string"?{bytes:new TextEncoder().encode(o)}:{bytes:new TextEncoder().encode(JSON.stringify(o)),contentType:"application/json"}}async function le(o){let e=o.method.toUpperCase(),t=new Headers(o.init?.headers);t.set("Authorization",`Bearer ${o.token}`);let r=e==="GET"||e==="HEAD",{bytes:n,contentType:s}=r?{}:ae(o.body);return s&&!t.has("Content-Type")&&t.set("Content-Type",s),(o.fetchImpl??fetch)(ie(o.origin,o.path),{...o.init,method:e,headers:t,credentials:"omit",redirect:"error",...n?{body:n}:{}})}function Q(o){let e={};return o.forEach((t,r)=>{e[r]=t}),e}var Ve="privasys.v1",Ye="privasys.bearer.",q=class{constructor(e,t,r,n=(s,i)=>new WebSocket(s,i)){this.ws=null;this.queue=[];this.closedLocally=!1;this.messageCbs=new Set;this.closeCbs=[];this.errorCbs=[];this.ready=new Promise((i,a)=>{this.resolveReady=i,this.rejectReady=a}),this.ready.catch(()=>{});let s;try{s=ie(e,t).replace(/^https:/,"wss:")}catch(i){this.fail(i);return}r().then(i=>{this.closedLocally||this.attach(n(s,[Ve,Ye+i]))},i=>this.fail(i))}get open(){return!!this.ws&&this.ws.readyState===1&&!this.closedLocally}attach(e){this.ws=e,e.binaryType="arraybuffer",e.onopen=()=>{for(let t of this.queue)e.send(t);this.queue=[],this.resolveReady()},e.onmessage=t=>{let r=typeof t.data=="string"?new TextEncoder().encode(t.data):new Uint8Array(t.data);for(let n of this.messageCbs)try{n(r)}catch{}},e.onerror=()=>this.emitError(new Error("direct websocket error")),e.onclose=t=>{this.rejectReady(new Error(`direct websocket closed before open (code ${t.code})`));for(let r of this.closeCbs)try{r({code:t.code,reason:t.reason,wasClean:t.wasClean})}catch{}}}fail(e){this.rejectReady(e),this.emitError(e);for(let t of this.closeCbs)try{t({code:1006,reason:e.message,wasClean:!1})}catch{}}emitError(e){for(let t of this.errorCbs)try{t(e)}catch{}}send(e){if(this.closedLocally)throw new Error("direct websocket is closed");let t=ae(e).bytes??new Uint8Array(0);this.open?this.ws.send(t):this.queue.push(t)}onMessage(e){return this.messageCbs.add(e),()=>this.messageCbs.delete(e)}onClose(e){this.closeCbs.push(e)}onError(e){this.errorCbs.push(e)}close(e=1e3,t=""){this.closedLocally||(this.closedLocally=!0,this.queue=[],this.ws?this.ws.close(e,t):this.rejectReady(new Error("direct websocket closed by caller")))}};function G(o){try{let t=(o.split(".")[1]??"").replace(/-/g,"+").replace(/_/g,"/"),r=atob(t.padEnd(t.length+(4-t.length%4)%4,"=")),n=JSON.parse(new TextDecoder().decode(Uint8Array.from(r,s=>s.charCodeAt(0))));return n&&typeof n=="object"?n:null}catch{return null}}function U(o){let e=o;if(!e||typeof e.token!="string"||!e.token)return null;let t=e.method==="wallet"||e.method==="passkey"||e.method==="social"?e.method:"passkey";return{token:e.token,method:t,requestedAttributes:Array.isArray(e.requestedAttributes)?e.requestedAttributes.map(String):[],scope:typeof e.scope=="string"?e.scope:""}}var Ke=/^eyJ[\w-]*\.[\w-]+\.[\w-]+~$/;function Ze(o){let e=G(o);if(!e)return;let t=[];for(let[r,n]of Object.entries(e)){if(typeof n!="string"||!Ke.test(n))continue;let s=G(n.slice(0,-1));s&&t.push({claim:typeof s.claim=="string"?s.claim:r,value:s.value,assurance:typeof s.assurance=="string"?s.assurance:void 0,evidence:s.evidence&&typeof s.evidence=="object"?s.evidence:void 0,issuer:typeof s.iss=="string"?s.iss:void 0,issuedAt:typeof s.iat=="number"?s.iat:void 0,expiresAt:typeof s.exp=="number"?s.exp:void 0,token:n})}return t.length?t:void 0}function ce(o,e){let t=G(o.token),r=typeof t?.exp=="number"?t.exp*1e3:0,n=Ze(o.token),s=!!e&&!!t?.sid&&G(e.token)?.sid===t.sid,i=n??(s?e.disclosures:void 0);return{token:o.token,method:o.method,expiresAt:r,...i?{disclosures:i}:{}}}function pe(o,e){let t=new Set(e.requestedAttributes??[]),r=(o.attributes??[]).filter(s=>!t.has(s)),n=new Set((e.scope??"").split(/\s+/).filter(Boolean));if(n.size)for(let s of o.scope??["openid","offline_access"])s!=="openid"&&!n.has(s)&&r.push(s);return r.length?r:null}function de(o){return o==="ok"?"ok":o==="recovering"?"reconnecting":"signed-out"}function he(o,e){if(o==="no-voucher")return null;if(o==="rejected")return e||"rejected"}function H(o){let e=String(o??"").trim().toLowerCase();if(!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*(:\d{1,5})?$/.test(e)||e.length>253)throw new Error(`AuthFrame: "${o}" is not a host name (no scheme, no path)`);return e}function ee(o){if(!o)return;if(!o.headers)return{};let e={};if(o.headers instanceof Headers)o.headers.forEach((t,r)=>{e[r]=t});else if(Array.isArray(o.headers))for(let[t,r]of o.headers)e[t]=r;else Object.assign(e,o.headers);return{headers:e}}var Xe=new Set([101,103,204,205,304]);function Je(o,e){let t=typeof e=="string"?e:e instanceof URL?e.href:e.url,r=`https://${o}/`,n;try{n=new URL(t,r)}catch{throw new TypeError(`fetch: ${t} is not a URL`)}if(n.origin!==new URL(r).origin)throw new TypeError(`fetch: ${n.origin} is not ${o}; this channel carries requests to its own app only`);return{path:n.pathname+n.search,url:`https://${o}${n.pathname}${n.search}`}}async function ue(o,e,t,r){let{path:n,url:s}=Je(e,t),i=typeof t=="object"&&!(t instanceof URL)?t:void 0,a=new Request(s,{...i?{method:i.method,headers:i.headers,body:i.body,duplex:"half"}:{},...r,...r?.body instanceof ReadableStream?{duplex:"half"}:{}}),c=a.method!=="GET"&&a.method!=="HEAD"&&a.body!==null?new Uint8Array(await a.arrayBuffer()):void 0,p={};a.headers.forEach((y,h)=>{p[h]=y});let u=r?.timeout,m=await o.stream(a.method,n,c,{headers:p,signal:r?.signal??i?.signal,...u!==void 0?{timeout:u}:{}}),b=new Headers;for(let[y,h]of Object.entries(m.headers))try{b.set(y,h)}catch{}return Xe.has(m.status)?(m.body.cancel().catch(()=>{}),new Response(null,{status:m.status,headers:b})):new Response(m.body,{status:m.status,headers:b})}var te=new WeakMap;function Qe(o){return o<=0?0:Math.min(6e4,500*2**Math.min(o-1,7))}var E=class extends EventTarget{constructor(t,r,n,s={}){super();this.CONNECTING=0;this.OPEN=1;this.CLOSING=2;this.CLOSED=3;this.protocol="";this.extensions="";this.readyState=0;this.binaryType="blob";this.bufferedAmount=0;this.onopen=null;this.onmessage=null;this.onclose=null;this.onerror=null;this.socket=null;this.done=!1;this.decoder=new TextDecoder;this.channel=t;let i=typeof n=="string"?n:n.href,a=new URL(i.replace(/^ws(s?):/,"http$1:"),`https://${r}/`);if(a.host!==r)throw new SyntaxError(`WebSocket: ${a.host} is not ${r}; this channel carries sockets to its own app only`);let l=a.pathname+a.search;this.url=`wss://${r}${l}`,this.text=s.messages==="text";let c={s:this};this.timer=setTimeout(()=>{let p=c.s;if(p&&p.readyState===0){try{p.socket?.close(4008,"open timed out")}catch{}p.finish(1006,"the socket did not open in time",!1,c)}},s.openTimeout??2e4),Promise.resolve().then(()=>t.openWebSocket(l)).then(p=>{let u=c.s;if(!u||u.done){try{p.close(1e3,"closed before open")}catch{}return}u.attach(p,c)},p=>c.s?.finish(1006,String(p?.message??p),!1,c))}attach(t,r){this.socket=t,t.ready.then(()=>{let n=r.s;!n||n.done||(clearTimeout(n.timer),te.delete(n.channel),n.readyState=1,n.fire(new Event("open")))},n=>r.s?.finish(1006,String(n?.message??n),!1,r)),this.unsubscribe=t.onMessage(n=>{let s=r.s;if(!s||s.readyState!==1)return;let i=s.text?s.decoder.decode(n):s.binaryType==="arraybuffer"?n.slice().buffer:new Blob([n.slice()]);s.fire(new MessageEvent("message",{data:i}))}),t.onClose(n=>r.s?.finish(n.code,n.reason,n.wasClean,r)),t.onError(()=>{let n=r.s;n&&!n.done&&n.fire(new Event("error"))})}send(t){if(this.readyState===0)throw new DOMException("the socket is not open yet","InvalidStateError");if(!(this.readyState!==1||!this.socket))if(typeof t=="string")this.socket.send(t);else if(t instanceof Blob){let r=this.socket;t.arrayBuffer().then(n=>r.send(new Uint8Array(n)))}else ArrayBuffer.isView(t)?this.socket.send(new Uint8Array(t.buffer,t.byteOffset,t.byteLength)):this.socket.send(new Uint8Array(t))}close(t,r){if(!this.done){this.readyState=2;try{this.socket?.close(t,r)}catch{}this.finish(t??1e3,r??"",!0,null)}}finish(t,r,n,s){if(this.done)return;this.done=!0;let i=this.readyState>=1;this.readyState=3,clearTimeout(this.timer);try{this.unsubscribe?.()}catch{}this.socket=null,s&&(s.s=null);let a=()=>{!i&&!n&&this.fire(new Event("error")),this.fire(new CloseEvent("close",{code:t,reason:r,wasClean:n}))};if(!(!i&&s!==null)){queueMicrotask(a);return}let c=(te.get(this.channel)??0)+1;te.set(this.channel,c);let p=Qe(c-1);p>0?setTimeout(a,p):queueMicrotask(a)}fire(t){let r=this[`on${t.type}`];if(typeof r=="function")try{r.call(this,t)}catch(n){queueMicrotask(()=>{throw n})}this.dispatchEvent(t)}};E.CONNECTING=0,E.OPEN=1,E.CLOSING=2,E.CLOSED=3;var g=class extends Error{constructor(e,t){super(t),this.name="ConnectError",this.code=e}},R=class extends g{constructor(e){super("failed",e||"Insufficient credits for the requested attributes"),this.name="InsufficientCreditsError"}},I=class extends Error{constructor(e){super(e?`approval-required:${e}`:"approval-required"),this.name="ApprovalRequiredError",this.reason=e}},$=6e4,F=class extends Error{constructor(e,t){super(`${t}: no answer from the app within ${Math.round(e/1e3)} s; it may still have run`),this.name="RequestTimeoutError",this.timeout=e}},T=class extends Error{constructor(e){super(`the answer was not sealed by the app (HTTP ${e})`),this.name="UnsealedAnswerError",this.status=e}},O=class extends Error{constructor(e,t){super(`the enclave refused the request (${t})`),this.name="RequestRefusedError",this.status=e,this.code=t,this.ran=t==="invalid"||t==="too-large"?"no":t==="response-too-large"?"yes":"unknown"}};var z=class{constructor(e){this.host=e;this.impl=null;this._state="signed-out";this._ended=null;this.stateCbs=new Set;this.fetch=(e,t)=>ue(this,this.host,e,t)}webSocket(e,t){return new E(this,this.host,e,t)}get transport(){return this.impl?.kind??"sealed"}get openedOver(){return this.impl?.kind??null}get state(){return this._state}get ended(){return this._ended}live(e){return!!this.impl&&this.impl.kind===e&&this._state!=="signed-out"}use(e){this.impl=e,this.setState("ok")}setState(e,t){let r=e==="signed-out"?t??this._ended??{needs:"sign-in",reason:"signed-out"}:null;if(!(e===this._state&&r?.reason===this._ended?.reason&&r?.needs===this._ended?.needs)){this._state=e,this._ended=r;for(let n of this.stateCbs)try{n(e,r)}catch{}}}onState(e){return this.stateCbs.add(e),()=>this.stateCbs.delete(e)}current(){if(!this.impl||this._state==="signed-out")throw new Error(`AuthFrame: the channel to ${this.host} is closed; call app() again`);return this.impl}async request(e,t,r,n){let s=this.current();return ge(`${e} ${t}`,n,i=>s.request(e,t,r,i))}async stream(e,t,r,n){let s=this.current();return ge(`${e} ${t}`,n,i=>s.stream(e,t,r,i),!0)}async openWebSocket(e){return this.current().openWebSocket(e)}};function me(o,e){let t=`https://${o}`,r=async(n,s,i,a)=>le({origin:t,token:await e(),method:n,path:s,body:i,init:a});return{kind:"direct",async request(n,s,i,a){let l=await r(n,s,i,a);return{status:l.status,headers:Q(l.headers),body:new Uint8Array(await l.arrayBuffer()),transport:"direct"}},async stream(n,s,i,a){let l=await r(n,s,i,a);return{status:l.status,headers:Q(l.headers),body:l.body??new ReadableStream({start:c=>c.close()}),transport:"direct"}},openWebSocket(n){return new q(t,n,e)}}}var ne=class{constructor(e){this.post=e;this.readyPending=!0;this.isOpen=!1;this.closedLocally=!1;this.msgCbs=new Set;this.closeCbs=new Set;this.errCbs=new Set;this.ready=new Promise((t,r)=>{this.resolveReady=t,this.rejectReady=r}),this.ready.catch(()=>{})}get open(){return this.isOpen&&!this.closedLocally}send(e){if(this.closedLocally)throw new Error("sealed websocket is closed");this.post({type:"privasys:session:ws-send",data:e})}onMessage(e){return this.msgCbs.add(e),()=>this.msgCbs.delete(e)}onClose(e){this.closeCbs.add(e)}onError(e){this.errCbs.add(e)}close(e=1e3,t=""){this.closedLocally=!0,this.readyPending&&(this.readyPending=!1,this.rejectReady(new Error("sealed websocket closed by caller"))),this.post({type:"privasys:session:ws-close",code:e,reason:t})}opened(){this.isOpen=!0,this.readyPending&&(this.readyPending=!1,this.resolveReady())}message(e){for(let t of this.msgCbs)try{t(e)}catch{}}error(e){for(let t of this.errCbs)try{t(e)}catch{}}closed(e){this.isOpen=!1,this.readyPending&&(this.readyPending=!1,this.rejectReady(new Error(`sealed websocket closed before open (code ${e.code})`)));for(let t of this.closeCbs)try{t(e)}catch{}}};function fe(o,e){let t=o.refused;return t?new O(t.status,t.code):typeof o.unsealedStatus=="number"?new T(o.unsealedStatus):new Error(e)}var W=class{constructor(e){this.frame=e;this.seq=0;this.streams=new Map;this.sockets=new Map}transport(e){let t=this.frame;return{kind:"sealed",request:async(r,n,s,i)=>{let a=await t.call({type:"privasys:session:request",host:e,method:r,path:n,body:s,init:ee(i)},"privasys:session:response",0);if(typeof a.error=="string")throw fe(a,a.error);return{status:a.status,headers:a.headers||{},body:a.body,transport:"sealed"}},stream:(r,n,s,i)=>this.stream(e,r,n,s,i),openWebSocket:r=>{let n=++this.seq,s=new ne(i=>{t.post({...i,id:n,host:e})});return this.sockets.set(n,s),t.post({type:"privasys:session:ws-open",id:n,host:e,path:r}),s}}}stream(e,t,r,n,s){let i=++this.seq,a=s?.signal;return new Promise((l,c)=>{if(this.streams.set(i,{host:e,resolve:l,reject:c}),a){let p=()=>{this.frame.post({type:"privasys:session:stream-cancel",id:i,host:e});let u=this.streams.get(i),m=new DOMException("Aborted","AbortError");if(u?.reject)u.reject(m);else try{u?.controller?.error(m)}catch{}this.streams.delete(i)};a.aborted?queueMicrotask(p):a.addEventListener("abort",p,{once:!0})}this.frame.post({type:"privasys:session:stream-request",id:i,host:e,method:t,path:r,body:n,init:ee(s)})})}handle(e){let t=e.id;switch(e.type){case"privasys:session:stream-start":{let r=this.streams.get(t);if(!r?.resolve)return!0;let n=new ReadableStream({start:s=>{r.controller=s},cancel:()=>{this.streams.delete(t),this.frame.post({type:"privasys:session:stream-cancel",id:t,host:r.host})}});return r.resolve({status:e.status,headers:e.headers||{},body:n,transport:"sealed"}),r.resolve=void 0,r.reject=void 0,!0}case"privasys:session:stream-chunk":{let r=e.chunk,n=this.streams.get(t);return n?.controller&&r&&r.byteLength>0&&n.controller.enqueue(r instanceof Uint8Array?r:new Uint8Array(r)),!0}case"privasys:session:stream-end":return this.streams.get(t)?.controller?.close(),this.streams.delete(t),!0;case"privasys:session:stream-error":{let r=this.streams.get(t),n=fe(e,String(e.error||"sealed stream failed"));return r?.reject?r.reject(n):r?.controller?.error(n),this.streams.delete(t),!0}case"privasys:session:ws-open-ack":return this.sockets.get(t)?.opened(),!0;case"privasys:session:ws-message":return this.sockets.get(t)?.message(e.data),!0;case"privasys:session:ws-error":return this.sockets.get(t)?.error(new Error(String(e.error||"sealed websocket error"))),!0;case"privasys:session:ws-close":return this.sockets.get(t)?.closed({code:typeof e.code=="number"?e.code:1006,reason:String(e.reason??""),wasClean:!!e.wasClean}),this.sockets.delete(t),!0;default:return!1}}close(){let e=new Error("AuthFrame destroyed");for(let t of this.streams.values())if(t.reject)t.reject(e);else try{t.controller?.error(e)}catch{}this.streams.clear();for(let t of this.sockets.values())t.closed({code:1006,reason:"AuthFrame destroyed",wasClean:!1});this.sockets.clear()}};async function ge(o,e,t,r=!1){let{timeout:n=$,...s}=e??{};if(!n||n===1/0)return t(s);let i=new AbortController,a=s.signal,l=()=>i.abort(a?.reason);a&&(a.aborted?i.abort(a.reason):a.addEventListener("abort",l,{once:!0}));let c=!1,p=setTimeout(()=>{c=!0,i.abort()},n);try{return await t({...s,signal:i.signal})}catch(u){throw c?new F(n,o):u}finally{clearTimeout(p),r||a?.removeEventListener("abort",l)}}var ye="privasys:frame:size";function be(o,e=320){return typeof o!="number"||!Number.isFinite(o)||o<=0?null:Math.max(e,Math.ceil(o))}function ve(o){if(!o||typeof o!="object")return null;let e=o,t=["idle","push-waiting","qr-scanning","wallet-connected","authenticating","approve-waiting","passkey-requesting","passkey-ceremony","passkey-verifying","success","error"];if(typeof e.state!="string"||!t.includes(e.state))return null;let r={state:e.state};return typeof e.qr=="string"&&e.qr&&(r.qr=e.qr),typeof e.qrSvg=="string"&&e.qrSvg.startsWith("<svg")&&(r.qrSvg=e.qrSvg),typeof e.error=="string"&&e.error&&(r.error=e.error.slice(0,300)),r}var et="position:fixed;width:0;height:0;border:none;opacity:0;pointer-events:none;",tt="publickey-credentials-get *; publickey-credentials-create *";function j(o){let{authOrigin:e,container:t}=o,r=e+(o.framePath??B),n=o.headless??null,s=document.createElement("iframe");s.src=r,s.allow=tt,n?(s.style.cssText=et,document.body.appendChild(s)):t?(s.style.cssText="width:100%;height:100%;border:none;display:block;",t.appendChild(s)):(s.style.cssText="position:fixed;inset:0;width:100%;height:100%;z-index:999999;border:none;background:#fff;",document.body.appendChild(s));let i=null,a=new Promise((y,h)=>{i={resolve:y,reject:h}}),l=y=>{s.contentWindow?.postMessage(y,e)},c=()=>{window.removeEventListener("message",b),i=null},p=()=>{c(),s.remove()},u=y=>{let h=i;p(),h?.reject(y)},m=(y,h)=>{let f=(x,A)=>l({type:"privasys:gate:popup-result",id:y,ok:x,...A?{error:A}:{}}),v=(x,A)=>`width=${x},height=${A},left=${window.screenX+(window.innerWidth-x)/2},top=${window.screenY+(window.innerHeight-A)/2}`;if(h===`${r}#device`){f(!!window.open(h,"privasys-device",v(420,240)));return}if(!h.startsWith(`${e}/auth/social?`)){f(!1,"Refused sign-in address");return}let w=window.open(h,"privasys-social",v(500,650));if(!w){f(!1,"Popup blocked: please allow popups for this site");return}let S=(x,A)=>{window.removeEventListener("message",oe),clearInterval(Ue);try{w.close()}catch{}f(x,A)},oe=x=>{x.source!==w||x.origin!==e||(x.data?.type==="privasys:social-complete"?S(!0):x.data?.type==="privasys:social-error"&&S(!1,String(x.data.error||"Social authentication failed")))};window.addEventListener("message",oe);let Ue=setInterval(()=>{w.closed&&S(!1,"Authentication cancelled")},500)},b=y=>{if(y.origin!==e||y.source!==s.contentWindow)return;let h=y.data;if(!(!h||typeof h.type!="string"))switch(h.type){case"privasys:ready":{let f=M(h,r);if(f){console.error("[privasys]",f.message),u(f);break}l({type:"privasys:init",config:{...o.config,...n?{headless:!0}:{},caps:["parent-navigate",...n?["headless"]:[]]}});break}case"privasys:result":{let f=h.result??{},v=i;f.approved||f.outcome?c():p(),v?.resolve(f);break}case"privasys:cancel":u(new Error("Authentication cancelled"));break;case"privasys:error":u(h.errorCode==="insufficient_credits"?new R(h.error):new Error(h.error||"Authentication failed"));break;case"privasys:gate":{if(!n||!h.options||typeof h.options!="object")break;n.onOptions(h.options,{start:f=>l({type:"privasys:gate:start",choice:f}),cancel:()=>u(new Error("Authentication cancelled"))});break}case"privasys:gate:state":{let f=ve(h);n&&f&&n.onState?.(f);break}case"privasys:gate:popup":n&&m(String(h.id||""),String(h.url||""));break;case"privasys:navigate":{let f=String(h.url||"");/^privasys-wallet(-dev|-preview)?:\/\//.test(f)&&(window.location.href=f);break}case ye:{if(n||!t)break;let f=be(h.height);f!==null&&(s.style.height=`${f}px`);break}case"privasys:operation:passkey":o.onPasskey?.();break}};return window.addEventListener("message",b),{done:a,cancel:()=>u(new Error("Authentication cancelled"))}}var nt="position:fixed;width:0;height:0;border:none;opacity:0;pointer-events:none;",D=class{constructor(e,t,r){this.authOrigin=e;this.framePath=t;this.onEvent=r;this.iframe=null;this.ready=null;this.calls=new Map;this.seq=0;this.renewalInFlight=!1;this.handler=e=>{if(e.origin!==this.authOrigin||!this.iframe||e.source!==this.iframe.contentWindow)return;let t=e.data;if(!t||typeof t.type!="string")return;if(t.type==="privasys:ready"){let s=M(t,this.authOrigin+this.framePath);s?this.failReady?.(s):this.markReady?.();return}if(t.type==="privasys:renewal"){this.renewalInFlight=t.phase==="start";return}let r=typeof t.id=="string"?t.id:null,n=r?this.calls.get(r):void 0;if(n&&n.responseType===t.type){this.calls.delete(r),clearTimeout(n.timer),n.resolve(t);return}this.onEvent(t)};this.markReady=null;this.failReady=null}mount(){if(this.ready)return this.ready;let e=document.createElement("iframe");return e.src=this.authOrigin+this.framePath,e.style.cssText=nt,this.iframe=e,window.addEventListener("message",this.handler),this.ready=new Promise((t,r)=>{let n=setTimeout(()=>{this.markReady=null,this.teardown(),this.ready=null,r(new Error("the sign-in frame did not load"))},15e3);this.markReady=()=>{clearTimeout(n),this.markReady=null,this.failReady=null,t()},this.failReady=s=>{clearTimeout(n),this.markReady=null,this.failReady=null,this.teardown(),this.ready=null,console.error("[privasys]",s.message),r(s)}}),document.body.appendChild(e),this.ready}async post(e){await this.mount(),this.iframe?.contentWindow?.postMessage(e,this.authOrigin)}async call(e,t,r){await this.mount();let n=`c${++this.seq}`;return new Promise((s,i)=>{let a=r>0?setTimeout(()=>{this.calls.delete(n),i(new Error("timeout"))},r):void 0;this.calls.set(n,{responseType:t,resolve:s,reject:i,timer:a}),this.iframe?.contentWindow?.postMessage({...e,id:n},this.authOrigin)})}destroy(){let e=new Error("AuthFrame destroyed");for(let n of this.calls.values())clearTimeout(n.timer),n.reject(e);if(this.calls.clear(),!this.renewalInFlight){this.teardown();return}let t=Date.now()+1e4,r=()=>{!this.renewalInFlight||Date.now()>t?this.teardown():setTimeout(r,100)};setTimeout(r,100)}teardown(){window.removeEventListener("message",this.handler),this.iframe?.remove(),this.iframe=null}};var rt=["text","background","border","focus","focusText","primary","primaryText","secondary","secondaryText","link"];function P(o){let e={};o.font&&(e["--pv-font"]=o.font),o.radius!==void 0&&(e["--pv-radius"]=`${o.radius}px`);for(let t of rt){let r=o.colours?.[t];r&&(e[`--pv-${t}`]=r)}return e}var ot={"--pv-font":":host, button, a { font-family: var(--pv-font); }","--pv-radius":".btn-provider, .btn-retry, .btn-back, .gate-close { border-radius: var(--pv-radius); }","--pv-text":`:host, .auth-panel-heading, .btn-label, .gate-header-brand, .brand-panel-name, .gate-seal-text, .gate-seal-text strong, p, p strong { color: var(--pv-text); }
.gate-close, .btn-hint, .scan-hint, .scan-label, .method-detail, .error-msg, .session-label, .footer { color: color-mix(in srgb, var(--pv-text) 72%, transparent); }`,"--pv-background":":host { background: var(--pv-background); }","--pv-border":".footer, .gate-header, .btn-retry, .session-info, .btn-provider:not(.primary), .gate-close { border-color: var(--pv-border); }","--pv-primary":".btn-provider.primary, .btn-provider.primary:hover { background: var(--pv-primary); border-color: var(--pv-primary); }","--pv-primaryText":".btn-provider.primary, .btn-provider.primary .btn-label, .btn-provider.primary svg { color: var(--pv-primaryText); }","--pv-secondary":".btn-provider:not(.primary), .btn-provider:not(.primary):hover, .btn-retry { background: var(--pv-secondary); border-color: var(--pv-secondary); }","--pv-secondaryText":".btn-provider:not(.primary), .btn-provider:not(.primary) .btn-label, .btn-provider:not(.primary) svg, .btn-retry { color: var(--pv-secondaryText); }","--pv-link":".link-btn, .footer a { color: var(--pv-link); }","--pv-focus":"button:focus-visible, a:focus-visible { outline-color: var(--pv-focus); }"};function st(o){return Object.keys(P(o)).map(e=>ot[e]).filter(Boolean).map(e=>e.split(`
`).map(it).join(`
`)).join(`
`)}function it(o){let e=o.indexOf("{");return`${o.slice(0,e).split(",").map(n=>n.trim()).map(n=>n===":host"?":host(.themed)":`:host(.themed) ${n}`).join(", ")} ${o.slice(e)}`}function we(o){return st(o)}function xe(o){return["themed"]}var ke={title:"Your secure connection needs you",button:"Reconnect",waiting:"Check your phone and approve in Privasys Wallet.",close:"Close","workload-changed":"{app} was updated since you last approved it. Your wallet will ask you to check the new version.","enc-changed":"The platform {app} runs on was upgraded since you last approved it. Your wallet will ask you to check it again.","voucher-expired":"Your approval of {app} has expired. Your wallet will ask you to approve it again.","signed-out":"Your Privasys ID session ended. Sign in again to carry on where you left off.","signed-in-again":"You signed in again somewhere else. Reconnect to carry on here.",approval:"The secure connection to {app} needs your approval again. Your phone may ask you to approve it."};function at(o,e,t){let r=i=>t?.[i]??ke[i],n=o?o.needs==="sign-in"?o.reason==="signed-in-again"?"signed-in-again":"signed-out":o.reason:"approval";return(r(n)??r("approval")).split("{app}").join(e)}function Ee(o){let e=b=>(o.texts?.[b]??ke[b]).split("{app}").join(o.appName),t=document.createElement("div");t.setAttribute("role","dialog"),t.setAttribute("aria-modal",o.container?"false":"true");let r=o.theme?P(o.theme):{};for(let[b,y]of Object.entries(r))t.style.setProperty(b,y);let n=t.style;o.container||(n.position="fixed",n.inset="0",n.zIndex="2147483646",n.display="flex",n.alignItems="center",n.justifyContent="center",n.background="rgba(0, 0, 0, 0.45)");let s=document.createElement("div"),i=s.style;i.fontFamily='var(--pv-font, Inter, -apple-system, "Segoe UI", Helvetica, Arial, sans-serif)',i.background="var(--pv-background, #ffffff)",i.color="var(--pv-text, #1d1d1f)",i.border="1px solid var(--pv-border, #E2E8F0)",i.borderRadius="var(--pv-radius, 16px)",i.padding="24px",i.maxWidth="420px",i.width="calc(100% - 32px)",i.boxSizing="border-box",i.boxShadow=o.container?"none":"0 20px 60px rgba(0, 0, 0, 0.25)";let a=document.createElement("h2");a.textContent=e("title"),a.style.cssText="margin:0 0 8px;font-size:18px;font-weight:600;line-height:1.3";let l=document.createElement("p");l.textContent=at(o.ended,o.appName,o.texts),l.style.cssText="margin:0 0 20px;font-size:14px;line-height:1.5;opacity:0.8";let c=document.createElement("p");c.setAttribute("role","status"),c.style.cssText="margin:12px 0 0;font-size:13px;line-height:1.4;min-height:18px";let p=document.createElement("button");p.type="button",p.textContent=e("button");let u=p.style;u.width="100%",u.padding="12px 16px",u.font="inherit",u.fontWeight="600",u.cursor="pointer",u.border="1px solid var(--pv-primary, #1d1d1f)",u.borderRadius="var(--pv-radius, 999px)",u.background="var(--pv-primary, #1d1d1f)",u.color="var(--pv-primaryText, #ffffff)";let m=document.createElement("button");return m.type="button",m.textContent=e("close"),m.style.cssText="display:block;margin:10px auto 0;background:none;border:0;font:inherit;font-size:13px;cursor:pointer;color:var(--pv-link, inherit);opacity:0.8",s.append(a,l,p,c,m),t.append(s),(o.container??document.body).append(t),new Promise((b,y)=>{let h=!1,f=()=>{t.remove()};m.addEventListener("click",()=>{h||(f(),y(new g("cancelled","Reconnect closed")))}),p.addEventListener("click",()=>{h||(h=!0,p.disabled=!0,u.opacity="0.6",c.textContent="",o.reconnect(()=>{c.textContent=e("waiting")}).then(v=>{f(),b(v)},v=>{h=!1,p.disabled=!1,u.opacity="1";let w=v instanceof g&&v.code==="cancelled";c.textContent=w?"":String(v?.message??v)}))}),p.focus()})}function d(o,e,...t){let r=document.createElement(o);if(e!=null)for(let[n,s]of Object.entries(e))n==="className"?r.className=s:n.startsWith("on")&&typeof s=="function"?r.addEventListener(n.slice(2).toLowerCase(),s):n==="trustedHtml"?r.innerHTML=s:s===!1||s==null||(s===!0?r.setAttribute(n,""):r.setAttribute(n,String(s)));for(let n of t.flat(1/0))n==null||n===!1||r.appendChild(typeof n=="string"?document.createTextNode(n):n);return r}function lt(o,e){return`<defs><linearGradient id="${o}g" y2="1"><stop offset="21%" stop-color="#34E89E"/><stop offset="42%" stop-color="#12B06E"/></linearGradient><linearGradient id="${o}b" x1="1" y1="1" x2="0" y2="0"><stop offset="21%" stop-color="#00BCF2"/><stop offset="42%" stop-color="#00A0EB"/></linearGradient></defs><path d="M100 0H450L0 450V100A100 100 0 0 1 100 0Z" fill="url(#${o}g)"/><path d="M500 50V400A100 100 0 0 1 400 500H50L500 50Z" fill="url(#${o}b)"/><polygon ${e} points="0,500 50,500 500,50 500,0"/>`}var N=`<svg viewBox="0 0 500 500"><style>.ld{fill:#fff}@media(prefers-color-scheme:dark){.ld{fill:#2a2a2a}}</style>${lt("p",'class="ld"')}</svg>`;var Ae='<svg viewBox="0 0 200 160" width="200" height="160" aria-hidden="true"><defs><linearGradient id="ill1g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#34E89E"/><stop offset="1" stop-color="#12B06E"/></linearGradient><linearGradient id="ill1b" x1="1" y1="1" x2="0" y2="0"><stop offset="0" stop-color="#00BCF2"/><stop offset="1" stop-color="#00A0EB"/></linearGradient></defs><rect x="30" y="22" width="120" height="92" rx="10" fill="#fff" stroke="#E2E8F0" stroke-width="2"/><rect x="30" y="22" width="120" height="18" rx="9" fill="#F8FAFC"/><circle cx="42" cy="31" r="3" fill="#E2E8F0"/><circle cx="52" cy="31" r="3" fill="#E2E8F0"/><rect x="44" y="52" width="50" height="6" rx="3" fill="#E2E8F0"/><rect x="44" y="66" width="72" height="6" rx="3" fill="url(#ill1g)"/><rect x="44" y="80" width="38" height="6" rx="3" fill="#E2E8F0"/><rect x="44" y="94" width="60" height="6" rx="3" fill="url(#ill1b)"/><g transform="translate(124 74) scale(2.25)"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" fill="url(#ill1b)" stroke="#fff" stroke-width="1.2"/><path d="M8.5 12l2.5 2.5 4.5-5" fill="none" stroke="#fff" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></g></svg>',Ce='<svg viewBox="0 0 200 160" width="200" height="160" aria-hidden="true"><defs><linearGradient id="ill2g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#34E89E"/><stop offset="1" stop-color="#12B06E"/></linearGradient><linearGradient id="ill2b" x1="1" y1="1" x2="0" y2="0"><stop offset="0" stop-color="#00BCF2"/><stop offset="1" stop-color="#00A0EB"/></linearGradient></defs><rect x="40" y="30" width="110" height="26" rx="7" fill="#fff" stroke="#E2E8F0" stroke-width="2"/><rect x="40" y="64" width="110" height="26" rx="7" fill="url(#ill2b)"/><rect x="40" y="98" width="110" height="26" rx="7" fill="#fff" stroke="#E2E8F0" stroke-width="2"/><circle cx="56" cy="43" r="3.5" fill="#E2E8F0"/><circle cx="56" cy="77" r="3.5" fill="#fff"/><circle cx="56" cy="111" r="3.5" fill="#E2E8F0"/><rect x="70" y="74" width="46" height="6" rx="3" fill="#fff" opacity=".8"/><g transform="translate(132 86) scale(2)"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" fill="url(#ill2g)" stroke="#fff" stroke-width="1.2"/><path d="M8.5 12l2.5 2.5 4.5-5" fill="none" stroke="#fff" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></g></svg>',Se='<svg viewBox="0 0 200 160" width="200" height="160" aria-hidden="true"><defs><linearGradient id="ill3g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#34E89E"/><stop offset="1" stop-color="#12B06E"/></linearGradient><linearGradient id="ill3b" x1="1" y1="1" x2="0" y2="0"><stop offset="0" stop-color="#00BCF2"/><stop offset="1" stop-color="#00A0EB"/></linearGradient></defs><rect x="70" y="14" width="64" height="124" rx="14" fill="#fff" stroke="#0F172A" stroke-width="2.5"/><rect x="92" y="22" width="20" height="4" rx="2" fill="#E2E8F0"/><g transform="translate(88 56) scale(0.056)"><path d="M100 0H450L0 450V100A100 100 0 0 1 100 0Z" fill="url(#ill3g)"/><path d="M500 50V400A100 100 0 0 1 400 500H50L500 50Z" fill="url(#ill3b)"/><polygon fill="#fff" points="0,500 50,500 500,50 500,0"/></g><rect x="82" y="96" width="40" height="8" rx="4" fill="#E2E8F0"/><g><rect x="104" y="36" width="78" height="30" rx="10" fill="#fff" stroke="#E2E8F0" stroke-width="2"/><circle cx="118" cy="51" r="6" fill="url(#ill3g)"/><rect x="129" y="45" width="42" height="5" rx="2.5" fill="#0F172A" opacity=".75"/><rect x="129" y="54" width="30" height="5" rx="2.5" fill="#E2E8F0"/></g></svg>',re='<svg viewBox="0 0 200 160" width="200" height="160" aria-hidden="true"><defs><linearGradient id="ill4g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#34E89E"/><stop offset="1" stop-color="#12B06E"/></linearGradient><linearGradient id="ill4b" x1="1" y1="1" x2="0" y2="0"><stop offset="0" stop-color="#00BCF2"/><stop offset="1" stop-color="#00A0EB"/></linearGradient></defs><rect x="14" y="52" width="58" height="42" rx="6" fill="#fff" stroke="#0F172A" stroke-width="2.5"/><rect x="8" y="98" width="70" height="6" rx="3" fill="#0F172A"/><rect x="132" y="46" width="56" height="56" rx="10" fill="url(#ill4b)"/><rect x="146" y="60" width="28" height="28" rx="5" fill="#fff" opacity=".9"/><g transform="translate(152 66) scale(0.032)"><path d="M100 0H450L0 450V100A100 100 0 0 1 100 0Z" fill="url(#ill4g)"/><path d="M500 50V400A100 100 0 0 1 400 500H50L500 50Z" fill="url(#ill4b)"/><polygon fill="#fff" points="0,500 50,500 500,50 500,0"/></g><path d="M80 74 H126" stroke="#94A3B8" stroke-width="2.5" stroke-dasharray="5 6" stroke-linecap="round"/><rect x="92" y="60" width="24" height="22" rx="5" fill="url(#ill4g)"/><path d="M98 60v-5a6 6 0 0 1 12 0v5" fill="none" stroke="#12B06E" stroke-width="2.5"/></svg>',Re='<svg viewBox="0 0 200 160" width="200" height="160" aria-hidden="true"><defs><linearGradient id="ill5g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#34E89E"/><stop offset="1" stop-color="#12B06E"/></linearGradient><linearGradient id="ill5b" x1="1" y1="1" x2="0" y2="0"><stop offset="0" stop-color="#00BCF2"/><stop offset="1" stop-color="#00A0EB"/></linearGradient></defs><path d="M30 46a8 8 0 0 1 8-8h34l10 12h68a8 8 0 0 1 8 8v58a8 8 0 0 1-8 8H38a8 8 0 0 1-8-8z" fill="#fff" stroke="#0F172A" stroke-width="2.5"/><rect x="84" y="78" width="40" height="34" rx="7" fill="url(#ill5g)"/><path d="M92 78v-8a12 12 0 0 1 24 0v8" fill="none" stroke="#12B06E" stroke-width="3.5"/><circle cx="104" cy="93" r="4" fill="#fff"/><rect x="102.5" y="95" width="3" height="8" rx="1.5" fill="#fff"/></svg>',Ie='<svg viewBox="0 0 200 160" width="200" height="160" aria-hidden="true"><defs><linearGradient id="ill6g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#34E89E"/><stop offset="1" stop-color="#12B06E"/></linearGradient><linearGradient id="ill6b" x1="1" y1="1" x2="0" y2="0"><stop offset="0" stop-color="#00BCF2"/><stop offset="1" stop-color="#00A0EB"/></linearGradient></defs><rect x="70" y="14" width="64" height="124" rx="14" fill="#fff" stroke="#0F172A" stroke-width="2.5"/><rect x="92" y="22" width="20" height="4" rx="2" fill="#E2E8F0"/><rect x="82" y="60" width="40" height="8" rx="4" fill="#E2E8F0"/><rect x="82" y="76" width="28" height="8" rx="4" fill="#E2E8F0"/><circle cx="134" cy="104" r="20" fill="#fff" stroke="#0F172A" stroke-width="2.5"/><path d="M127 97l14 14M141 97l-14 14" stroke="#0F172A" stroke-width="2.5" stroke-linecap="round"/></svg>',Fe='<svg viewBox="0 0 200 160" width="200" height="160" aria-hidden="true"><defs><linearGradient id="ill7g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#34E89E"/><stop offset="1" stop-color="#12B06E"/></linearGradient><linearGradient id="ill7b" x1="1" y1="1" x2="0" y2="0"><stop offset="0" stop-color="#00BCF2"/><stop offset="1" stop-color="#00A0EB"/></linearGradient></defs><circle cx="100" cy="80" r="50" fill="none" stroke="#E2E8F0" stroke-width="10"/><path d="M100 30a50 50 0 0 1 47 33" fill="none" stroke="url(#ill7b)" stroke-width="10" stroke-linecap="round"/><path d="M147 63a50 50 0 0 1-9 49" fill="none" stroke="url(#ill7g)" stroke-width="10" stroke-linecap="round"/><path d="M100 56v26l16 10" fill="none" stroke="#0F172A" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg>',Te='<svg viewBox="0 0 200 160" width="200" height="160" aria-hidden="true"><defs><linearGradient id="ill8g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#34E89E"/><stop offset="1" stop-color="#12B06E"/></linearGradient><linearGradient id="ill8b" x1="1" y1="1" x2="0" y2="0"><stop offset="0" stop-color="#00BCF2"/><stop offset="1" stop-color="#00A0EB"/></linearGradient></defs><rect x="52" y="26" width="96" height="108" rx="14" fill="#fff" stroke="#0F172A" stroke-width="2.5"/><circle cx="100" cy="66" r="16" fill="#F8FAFC" stroke="#0F172A" stroke-width="2.5"/><path d="M72 112c4-14 15-20 28-20s24 6 28 20" fill="none" stroke="#0F172A" stroke-width="2.5" stroke-linecap="round"/><g transform="translate(132 16) scale(0.068)"><path d="M100 0H450L0 450V100A100 100 0 0 1 100 0Z" fill="url(#ill8g)"/><path d="M500 50V400A100 100 0 0 1 400 500H50L500 50Z" fill="url(#ill8b)"/><polygon fill="#fff" points="0,500 50,500 500,50 500,0"/></g></svg>',Oe='<svg viewBox="0 0 200 160" width="200" height="160" aria-hidden="true"><defs><linearGradient id="ill9g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#34E89E"/><stop offset="1" stop-color="#12B06E"/></linearGradient><linearGradient id="ill9b" x1="1" y1="1" x2="0" y2="0"><stop offset="0" stop-color="#00BCF2"/><stop offset="1" stop-color="#00A0EB"/></linearGradient></defs><rect x="26" y="26" width="148" height="104" rx="10" fill="#fff" stroke="#E2E8F0" stroke-width="2"/><rect x="26" y="26" width="148" height="20" rx="10" fill="#F8FAFC"/><circle cx="40" cy="36" r="3" fill="#E2E8F0"/><circle cx="50" cy="36" r="3" fill="#E2E8F0"/><rect x="62" y="32" width="70" height="8" rx="4" fill="#fff" stroke="#E2E8F0"/><path d="M124 88a24 24 0 1 1-7-17" fill="none" stroke="url(#ill9b)" stroke-width="6" stroke-linecap="round"/><path d="M120 58v14h-14" fill="none" stroke="#00A0EB" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/></svg>',Pe='<svg viewBox="0 0 200 160" width="200" height="160" aria-hidden="true"><defs><linearGradient id="ill10g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#34E89E"/><stop offset="1" stop-color="#12B06E"/></linearGradient><linearGradient id="ill10b" x1="1" y1="1" x2="0" y2="0"><stop offset="0" stop-color="#00BCF2"/><stop offset="1" stop-color="#00A0EB"/></linearGradient></defs><rect x="24" y="34" width="152" height="94" rx="12" fill="#fff" stroke="#0F172A" stroke-width="2.5"/><rect x="38" y="52" width="40" height="48" rx="6" fill="#F8FAFC" stroke="#E2E8F0" stroke-width="2"/><circle cx="58" cy="70" r="8" fill="#E2E8F0"/><rect x="90" y="54" width="70" height="7" rx="3.5" fill="#E2E8F0"/><rect x="90" y="72" width="54" height="10" rx="5" fill="url(#ill10g)"/><rect x="90" y="90" width="64" height="10" rx="5" fill="url(#ill10b)"/><rect x="90" y="108" width="40" height="7" rx="3.5" fill="#E2E8F0"/></svg>';var Ne=`
:host {
    all: initial;
    position: fixed;
    inset: 0;
    z-index: 2147483647;
    font-family: 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
    color: #0F172A;
    background: #fff;
    -webkit-font-smoothing: antialiased;
    -moz-osx-font-smoothing: grayscale;
    overflow-y: auto;
    opacity: 0;
    animation: fadeIn 0.15s ease forwards;
}
@keyframes fadeIn { to { opacity: 1; } }
*, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }

/* Close button \u2014 top right */
.btn-close {
    position: absolute;
    top: 24px;
    right: 24px;
    z-index: 10;
    width: 40px;
    height: 40px;
    display: flex;
    align-items: center;
    justify-content: center;
    border: none;
    border-radius: 50%;
    background: transparent;
    cursor: pointer;
    color: #94A3B8;
    transition: background 0.15s, color 0.15s;
}
.btn-close:hover { background: #F1F5F9; color: #64748B; }
.btn-close svg { width: 20px; height: 20px; }

/* Back button \u2014 top of auth panel */
.btn-back {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    border: none;
    background: transparent;
    cursor: pointer;
    font-family: inherit;
    font-size: 13px;
    color: #64748B;
    padding: 6px 10px 6px 4px;
    border-radius: 8px;
    margin-bottom: 24px;
    transition: background 0.15s, color 0.15s;
    align-self: flex-start;
}
.btn-back:hover { background: #F1F5F9; color: #0F172A; }
.btn-back svg { width: 16px; height: 16px; }

/* Full-screen two-column layout */
.page {
    display: grid;
    grid-template-columns: 1fr 1fr;
    grid-template-rows: 1fr auto;
    width: 100%;
    min-height: 100vh;
}

/* Left: brand panel */
.brand-panel {
    display: flex;
    flex-direction: column;
    justify-content: center;
    padding: 64px 48px 64px 64px;
    min-width: 360px;
    max-width: 560px;
    margin-left: auto;
}
.brand-panel-header {
    display: flex;
    align-items: center;
    gap: 14px;
    margin-bottom: 32px;
}
.brand-panel-logo {
    width: 44px;
    height: 44px;
    flex-shrink: 0;
}
.brand-panel-logo svg { width: 100%; height: 100%; display: block; }
.brand-panel-name {
    font-size: 22px;
    font-weight: 700;
    letter-spacing: -0.02em;
    color: #0F172A;
}
.brand-panel-desc {
    font-size: 17px;
    color: #64748B;
    line-height: 1.6;
    max-width: 400px;
}

/* Right: auth panel */
.auth-panel {
    display: flex;
    flex-direction: column;
    justify-content: center;
    padding: 64px 64px 64px 48px;
    max-width: 460px;
}
.auth-panel-heading {
    font-size: 20px;
    font-weight: 600;
    color: #0F172A;
    letter-spacing: -0.01em;
    margin-bottom: 28px;
}
/* Center content in auth panel for non-idle states */
.auth-panel--centered {
    align-items: center;
    text-align: center;
}

/* Mobile: single column, compact brand header */
@media (max-width: 768px) {
    .page {
        grid-template-columns: 1fr;
        grid-template-rows: auto 1fr auto;
        min-height: 100vh;
    }
    .brand-panel {
        padding: 20px 24px;
        padding-right: 56px;
        flex-direction: row;
        align-items: center;
        max-width: none;
        margin: 0;
    }
    .brand-panel-header { margin-bottom: 0; }
    .brand-panel-logo { width: 28px; height: 28px; }
    .brand-panel-name { font-size: 16px; }
    .brand-panel-desc { display: none; }
    .auth-panel {
        padding: 0 24px 32px;
        max-width: 420px;
        margin: 0 auto;
        justify-content: center;
    }
    .auth-panel--centered { margin: 0 auto; }
    .btn-close { top: 14px; right: 16px; width: 36px; height: 36px; }
    .btn-hint { display: none; }
    .footer { padding: 16px 24px; }
}

/* Inline presentation \u2014 embedded in an adopter-provided container. The
   embedding page owns the surrounding chrome (brand content, dismissal),
   so render a single compact column; the host sizes the iframe to the
   column's height (AuthUIConfig.onContentHeight). Brand panel and close button
   are not rendered in this mode (see AuthUI.render). */
:host(.inline) .page {
    grid-template-columns: 1fr;
    grid-template-rows: 1fr auto;
    /* Sized by its content, not the frame's viewport: this is the height
       the embedding page is told to give the frame (AuthUI.sizeObserver). */
    min-height: 0;
}
:host(.inline) .auth-panel {
    padding: 24px 28px;
    width: 100%;
    max-width: 420px;
    margin: 0 auto;
    justify-content: center;
}
:host(.inline) .mobile-progress-header { display: flex; }
:host(.inline) .btn-back { margin-bottom: 16px; }
:host(.inline) .btn-hint { display: none; }
:host(.inline) .footer { padding: 12px 24px; }

/* Page presentation \u2014 the SDK renders the whole gate, with the adopter's
   pitch content (constrained plain strings) in the left panel. */
:host(.page-mode) .mobile-progress-header { display: flex; }
:host(.page-mode) .page { grid-template-rows: auto 1fr auto; }
.gate-header {
    grid-column: 1 / -1;
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 14px 24px;
    border-bottom: 1px solid #E2E8F0;
    font-size: 13px;
    color: #64748B;
}
.gate-header-logo { width: 22px; height: 22px; flex-shrink: 0; }
.gate-header-logo svg { width: 100%; height: 100%; display: block; }
.gate-header-applogo {
    width: 22px;
    height: 22px;
    flex-shrink: 0;
    object-fit: contain;
}
.gate-header-brand {
    font-size: 14px;
    font-weight: 600;
    letter-spacing: -0.01em;
    color: #0F172A;
}
.gate-seal {
    margin-left: auto;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    color: #64748B;
}
.gate-seal-logo { width: 15px; height: 15px; flex-shrink: 0; }
.gate-seal-logo svg { width: 100%; height: 100%; display: block; }
.gate-seal-text strong { color: #0F172A; font-weight: 600; }
.gate-close {
    margin-left: 14px;
    display: inline-flex;
    align-items: center;
    gap: 7px;
    border: 1px solid #E2E8F0;
    border-radius: 999px;
    padding: 5px 13px;
    font-family: inherit;
    font-size: 12px;
    color: #475569;
    background: transparent;
    cursor: pointer;
    transition: background 0.15s, border-color 0.15s;
}
.gate-close:hover { background: #F1F5F9; border-color: #CBD5E1; }
.gate-close-x { font-size: 11px; color: #94A3B8; }
.gate-request {
    font-size: 13px;
    color: #64748B;
    text-align: center;
    margin-bottom: 10px;
}
.gate-request strong { color: #0F172A; font-weight: 600; }
.hint-warn { color: #B45309; }
.pitch-logo {
    display: block;
    height: 44px;
    width: auto;
    max-width: 220px;
    object-fit: contain;
    margin-bottom: 20px;
}
.pitch-title {
    font-size: 30px;
    font-weight: 600;
    letter-spacing: -0.02em;
    color: #0F172A;
    margin-bottom: 16px;
}
.pitch-desc {
    font-size: 15px;
    color: #64748B;
    line-height: 1.65;
    margin-bottom: 24px;
    max-width: 420px;
}
.pitch-bullets {
    list-style: none;
    display: flex;
    flex-direction: column;
    gap: 12px;
    max-width: 440px;
}
.pitch-bullet {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    font-size: 14px;
    color: #0F172A;
    line-height: 1.5;
}
.pitch-check {
    margin-top: 1px;
    display: flex;
    align-items: center;
    justify-content: center;
    width: 20px;
    height: 20px;
    flex-shrink: 0;
    border-radius: 50%;
    background: #00BCF2;
    color: #fff;
}
.pitch-check svg { width: 12px; height: 12px; }
@media (max-width: 768px) {
    /* Compact brand header on mobile hides the pitch body, same as the
       generic brand description; the gate header carries identity. */
    .pitch-body { display: none; }
    :host(.page-mode) .page { grid-template-rows: auto auto 1fr auto; }
    .gate-header { padding: 12px 16px; }
    /* Narrow screens: the seal collapses to the Privasys mark alone. */
    .gate-seal-text { display: none; }
}
@media (prefers-color-scheme: dark) {
    .pitch-title { color: #F1F5F9; }
    .pitch-desc { color: #94A3B8; }
    .pitch-bullet { color: #E2E8F0; }
    .gate-header { border-color: rgba(255,255,255,0.08); color: #94A3B8; }
    .gate-header-brand { color: #F1F5F9; }
    .gate-seal { color: #94A3B8; }
    .gate-seal-text strong { color: #E2E8F0; }
    .gate-close { border-color: rgba(255,255,255,0.12); color: #94A3B8; }
    .gate-close:hover { background: rgba(255,255,255,0.06); border-color: rgba(255,255,255,0.2); }
    .gate-request { color: #94A3B8; }
    .gate-request strong { color: #E2E8F0; }
    .hint-warn { color: #FBBF24; }
}

/* Provider buttons */
.btn-provider + .btn-provider { margin-top: 10px; }
.btn-provider {
    display: flex;
    align-items: center;
    width: 100%;
    gap: 12px;
    padding: 14px 16px;
    border: 1px solid #E2E8F0;
    border-radius: 12px;
    background: #fff;
    cursor: pointer;
    transition: background 0.15s, border-color 0.15s, box-shadow 0.15s, transform 0.1s;
    text-align: left;
    font-family: inherit;
    font-size: 14px;
    color: #0F172A;
    text-decoration: none; /* also rendered as an <a> (wallet handoff) */
    box-sizing: border-box;
}
.btn-provider:hover {
    background: #F8FAFC;
    border-color: #CBD5E1;
    box-shadow: 0 1px 3px rgba(15,23,42,0.04);
}
.btn-provider:active { transform: scale(0.98); }
.btn-provider > span:not(.btn-label):not(.btn-hint) {
    display: flex;
    align-items: center;
    flex-shrink: 0;
}
.btn-provider svg {
    width: 20px;
    height: 20px;
    flex-shrink: 0;
    color: #64748B;
}
.btn-provider img {
    width: 20px;
    height: 20px;
    flex-shrink: 0;
    object-fit: contain;
}
.btn-provider.primary {
    background: #0F172A;
    border-color: #0F172A;
    color: #fff;
    padding: 15px 18px;
}
.btn-provider.primary:hover {
    background: #1E293B;
    border-color: #1E293B;
    box-shadow: 0 2px 8px rgba(15,23,42,0.15);
}
.btn-provider.primary svg { color: #fff; }
.btn-provider.primary .btn-hint { color: rgba(255,255,255,0.6); }
.btn-label { font-weight: 500; flex: 1; }
.btn-hint {
    font-size: 11px;
    color: #64748B;
    flex-shrink: 0;
}

/* Divider */
.divider {
    display: flex;
    align-items: center;
    gap: 12px;
    margin: 20px 0 16px;
    color: #94A3B8;
    font-size: 12px;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    width: 100%;
}
.divider::before, .divider::after {
    content: '';
    flex: 1;
    height: 1px;
    background: #E2E8F0;
}

/* Alternative actions (push-waiting fallbacks) */
.alt-actions {
    display: flex;
    flex-direction: column;
    gap: 10px;
}

.link-btn {
    background: none;
    border: none;
    color: #2563eb;
    font-size: inherit;
    font-family: inherit;
    cursor: pointer;
    padding: 2px 0;
    min-height: 24px;
}
.link-btn:hover { text-decoration: underline; }
.link-btn.decline-btn {
    margin-top: 16px;
    font-size: 13px;
    display: block;
    text-align: center;
    width: 100%;
    color: #B91C1C;
}

/* QR section */
.qr-section {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 16px;
}
.qr-frame {
    background: #fff;
    border-radius: 12px;
    padding: 16px;
    border: 1px solid rgba(0,0,0,0.1);
    display: inline-flex;
}
.qr-frame svg { width: 200px; height: 200px; }
.scan-label {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 14px;
    font-weight: 500;
}
.pulse {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: #059669;
    animation: pulse-anim 2s ease-in-out infinite;
}
@keyframes pulse-anim {
    0%, 100% { opacity: 1; box-shadow: 0 0 0 0 rgba(5,150,105,0.4); }
    50%      { opacity: 0.7; box-shadow: 0 0 0 6px rgba(5,150,105,0); }
}
.scan-hint {
    font-size: 13px;
    color: #64748B;
    max-width: 280px;
    line-height: 1.5;
}

/* Progress / spinner */
.progress-section {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 24px;
    padding: 8px 0 16px;
}
.spinner {
    width: 44px;
    height: 44px;
    border: 3px solid rgba(0,0,0,0.08);
    border-top-color: #0F172A;
    border-radius: 50%;
    animation: spin 0.8s linear infinite;
}
@keyframes spin { to { transform: rotate(360deg); } }
.steps {
    display: flex;
    flex-direction: column;
    gap: 8px;
    text-align: left;
    width: 100%;
    max-width: 280px;
}
.step {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 13px;
    color: #94A3B8;
    transition: color 0.2s;
}
.step.active { color: #0F172A; font-weight: 500; }
.step.done   { color: #0F172A; }
.step.done .step-icon { color: #059669; }
.step-icon {
    width: 18px;
    text-align: center;
    font-weight: 600;
    flex-shrink: 0;
}

/* Success */
.success-icon { color: #059669; margin-bottom: 12px; }
.success-icon svg { width: 48px; height: 48px; }
.success-title { font-size: 20px; font-weight: 600; margin-bottom: 8px; }
.success-method {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-bottom: 20px;
}
.method-badge {
    font-size: 12px;
    font-weight: 600;
    background: rgba(5,150,105,0.06);
    color: #059669;
    border: 1px solid rgba(5,150,105,0.2);
    padding: 2px 10px;
    border-radius: 999px;
}
.method-detail { font-size: 12px; color: #64748B; }

/* Brand progress steps (left column during flow states) */
.brand-progress {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    margin-top: 28px;
}
.brand-progress .steps {
    max-width: none;
    gap: 6px;
}
.brand-progress .step {
    font-size: 14px;
    gap: 10px;
    padding: 4px 0;
}
.brand-progress .step-icon {
    width: 20px;
    font-size: 14px;
}
.brand-progress .spinner {
    width: 28px;
    height: 28px;
    border-width: 2.5px;
    margin-bottom: 8px;
}
.brand-progress .brand-progress-label {
    font-size: 14px;
    font-weight: 600;
    color: #059669;
    margin-top: 16px;
}
.brand-progress .success-method {
    margin-top: 8px;
    margin-bottom: 0;
}
@media (max-width: 768px) {
    .brand-progress { display: none; }
    .auth-panel .mobile-progress-header { display: flex; }
}
.mobile-progress-header {
    display: none;
    flex-direction: column;
    align-items: center;
    margin-bottom: 20px;
    width: 100%;
}
.mobile-progress-header .brand-progress { display: flex; align-items: center; }
.mobile-progress-header .steps { align-items: flex-start; width: 100%; max-width: 280px; }
.mobile-progress-header .step { font-size: 13px; }
.mobile-progress-header .spinner { width: 24px; height: 24px; border-width: 2px; margin-bottom: 6px; }
.mobile-progress-header .brand-progress-label {
    font-size: 13px;
    font-weight: 600;
    color: #059669;
    margin-top: 10px;
}
.mobile-progress-header .success-method {
    margin-top: 6px;
    margin-bottom: 0;
    justify-content: center;
}
.session-info {
    text-align: left;
    border: 1px solid #E2E8F0;
    border-radius: 8px;
    overflow: hidden;
    width: 100%;
}
.session-row {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 10px 14px;
    font-size: 13px;
}
.session-row + .session-row { border-top: 1px solid #E2E8F0; }
.session-label {
    font-weight: 500;
    min-width: 56px;
    color: #64748B;
    font-size: 12px;
}
.session-value {
    flex: 1;
    font-family: 'SF Mono', 'Cascadia Code', 'Fira Code', Consolas, monospace;
    font-size: 12px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

/* Error */
.error-icon { color: #dc2626; margin-bottom: 12px; }
.error-icon svg { width: 48px; height: 48px; }
.error-title { font-size: 18px; font-weight: 600; margin-bottom: 8px; }
.error-msg {
    font-size: 13px;
    color: #64748B;
    margin-bottom: 20px;
    max-width: 320px;
    line-height: 1.5;
}
.btn-retry {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 100%;
    padding: 13px 16px;
    border: 1px solid #E2E8F0;
    border-radius: 10px;
    background: #fff;
    cursor: pointer;
    font-family: inherit;
    font-size: 14px;
    font-weight: 500;
    color: #0F172A;
    transition: background 0.15s;
}
.btn-retry:hover { background: #F8FAFC; }

/* Footer */
.footer {
    grid-column: 1 / -1;
    padding: 16px 64px;
    border-top: 1px solid #E2E8F0;
    font-size: 11px;
    color: #64748B;
    text-align: center;
}

/* Visible on every button and link, in every theme. */
button:focus-visible, a:focus-visible {
    outline: 2px solid #2563EB;
    outline-offset: 2px;
}

/* Dark mode */
@media (prefers-color-scheme: dark) {
    :host { color: #E2E8F0; background: #0F172A; }
    button:focus-visible, a:focus-visible { outline-color: #93C5FD; }
    .btn-close { color: #64748B; }
    .btn-close:hover { background: rgba(255,255,255,0.06); color: #94A3B8; }
    .btn-back { color: #64748B; }
    .btn-back:hover { background: rgba(255,255,255,0.06); color: #E2E8F0; }
    .brand-panel-name { color: #F1F5F9; }
    .brand-panel-desc { color: #94A3B8; }
    .auth-panel-heading { color: #F1F5F9; }
    .btn-provider {
        background: rgba(255,255,255,0.04);
        border-color: rgba(255,255,255,0.1);
        color: #E2E8F0;
    }
    .btn-provider:hover {
        background: rgba(255,255,255,0.07);
        border-color: rgba(255,255,255,0.18);
    }
    .btn-provider svg { color: #94A3B8; }
    .btn-provider.primary {
        background: #F1F5F9;
        border-color: #F1F5F9;
        color: #0F172A;
    }
    .btn-provider.primary:hover {
        background: #E2E8F0;
        border-color: #E2E8F0;
    }
    .btn-provider.primary svg { color: #0F172A; }
    .btn-provider.primary .btn-hint { color: rgba(15,23,42,0.5); }
    /* Primary buttons invert in dark mode (light pill) \u2014 the label MUST
       invert with them or it is light-on-light and unreadable (observed
       on the mobile wallet handoff). */
    .btn-provider.primary .btn-label { color: #0F172A; }
    .btn-hint { color: #94A3B8; }
    .btn-label { color: #E2E8F0; }
    .divider { color: #475569; }
    .divider::before, .divider::after { background: rgba(255,255,255,0.08); }
    .scan-hint { color: #64748B; }
    .qr-frame { border-color: rgba(255,255,255,0.1); background: #1E293B; }
    .step { color: #64748B; }
    .step.active { color: #E2E8F0; }
    .step.done { color: #E2E8F0; }
    .step.done .step-icon { color: #34D399; }
    .spinner { border-color: rgba(255,255,255,0.08); border-top-color: #F1F5F9; }
    .session-info { border-color: rgba(255,255,255,0.08); }
    .session-row + .session-row { border-color: rgba(255,255,255,0.08); }
    .session-label { color: #64748B; }
    .method-detail { color: #64748B; }
    .error-msg { color: #64748B; }
    .btn-retry { background: rgba(255,255,255,0.04); border-color: rgba(255,255,255,0.1); color: #E2E8F0; }
    .btn-retry:hover { background: rgba(255,255,255,0.07); }
    .footer { border-color: rgba(255,255,255,0.06); color: #94A3B8; }
    .footer .link-btn { color: #93C5FD; }
    .scan-label { color: #E2E8F0; }

    .error-title { color: #E2E8F0; }
}
`;var Le={"new-version":{art:"new-version",title:"{app} has a new version",description:"The code that runs {app} changed since you last approved it. Before it opens your data again, your Privasys Wallet checks the new version against its published release.",bullets:["Your data stays sealed in the enclave meanwhile.","The wallet shows what changed before you approve.","Nothing is sent to your phone until you choose."],request:"asks you to approve its new version",heading:"Approve the new version",text:"Your wallet checks the update, then you approve it there."},platform:{art:"platform",title:"The platform {app} runs on was updated",description:"{app} runs inside a secure enclave. Its platform was updated, so your Privasys Wallet checks the new platform before {app} can reopen your secure connection.",bullets:["{app} itself did not change.","Your data stays sealed in the enclave meanwhile.","Approving takes a tap in your wallet."],request:"asks for your approval",heading:"Approve the updated platform",text:"Your wallet checks the new platform, then you approve it there."},expired:{art:"new-version",title:"Your approval of {app} has expired",description:"Approvals of an app last a limited time. Approve {app} again in your Privasys Wallet to carry on where you left off.",bullets:["Your data stays sealed in the enclave meanwhile.","Nothing is sent to your phone until you choose."],request:"asks for your approval again",heading:"Approve {app} again",text:"It takes a tap in your Privasys Wallet."},invalid:{art:"new-version",title:"Your approval of {app} can no longer be used",description:"The approval this browser holds for {app} was refused. Approve {app} again in your Privasys Wallet to carry on.",bullets:["Your data stays sealed in the enclave meanwhile.","Nothing is sent to your phone until you choose."],request:"asks for your approval again",heading:"Approve {app} again",text:"It takes a tap in your Privasys Wallet."},first:{art:"secure-channel",title:"Allow {app} to open a secure connection",description:"Your Privasys Wallet checks that {app} runs in a genuine secure enclave, then lets this browser open an encrypted channel that only {app} can read.",bullets:["The operator cannot read what you send.","Nothing is sent to your phone until you choose."],request:"asks for your approval",heading:"Approve {app}",text:"It takes a tap in your Privasys Wallet."},spend:{art:"phone",title:"Let {app} use your credits",description:"{app} pays for what it does for you with your Privasys credits. Your wallet asks you to allow it, with a monthly limit you choose.",bullets:["You choose the monthly limit.","Change or stop it at any time in your wallet.","You only pay for what you use."],request:"asks to use your credits",heading:"Allow spending",text:"Sign in again with your Privasys Wallet to set a limit."},waiting:{art:"phone",title:"Approve on your phone",description:"We sent a request to your Privasys Wallet. Open the notification and approve {app}. This page carries on by itself once you approve.",bullets:["No notification? Open the wallet and go to Approvals.","The request expires after a few minutes; you can send it again."],request:"is waiting for your approval",heading:"Check your phone",text:"Approve {app} in your Privasys Wallet."},"not-approved":{art:"not-approved",title:"{app} was not approved",description:"The request was not answered in time, so {app} stays closed for now. Nothing was opened, and your data is safe.",bullets:["You can ask again whenever your phone is with you."],request:"was not approved",heading:"Not approved",text:"The request was not answered in time."},unreachable:{art:"not-approved",title:"We could not reach your Privasys Wallet",description:"The request could not be sent to your phone, so {app} stays closed for now. Your data is safe.",bullets:["Check that your phone is online, then try again.","Signing in again with the wallet also lets this browser reach it."],request:"could not reach your wallet",heading:"Could not reach your wallet",text:"Try again in a moment."},restoring:{art:"secure-channel",title:"Opening {app} securely",description:"Before anything is sent, we check that {app} really runs in a genuine secure enclave, then open an encrypted channel that only it can read.",bullets:["The operator cannot read what you send.","The check is repeated every time you connect."],request:"is opening",heading:"Connecting securely",text:""},busy:{art:"wait",title:"{app} opens in a moment",description:"{app} was opened several times in the last minute, so it waits briefly before opening again. You don\u2019t need to do anything.",bullets:["This page opens it by itself when the time is up."],request:"opens in a moment",heading:"Opening in {time}",text:"You don\u2019t need to do anything."},"not-responding":{art:"wait",title:"{app} is not responding",description:"It may be restarting after an update. We keep trying and open it as soon as it answers. Your data is safe.",bullets:["Nothing is lost: your work stays on this page.","You can try again yourself at any time."],request:"is not responding",heading:"Trying again in {time}",text:"{app} may be restarting."},"signed-out":{art:"session",title:"Sign in again to carry on",description:"Your Privasys ID session ended. Sign in again and you carry on where you left off; your work is still on this page.",bullets:["Nothing is sent to your phone until you choose."],request:"needs you to sign in again",heading:"Your session ended",text:""},"signed-in-again":{art:"session",title:"You signed in again elsewhere",description:"You signed in to {app} again in another tab or window. Reconnect here to carry on where you left off.",bullets:["Nothing is sent to your phone until you choose."],request:"needs you to reconnect",heading:"Reconnect to carry on",text:""},"update-needed":{art:"update",title:"This page needs an update",description:"This page is older than the sign-in it uses. Reloading the page gets the latest version.",bullets:["Your session and your data are not affected."],request:"needs an update",heading:"Reload to continue",text:""},"signin-unavailable":{art:"wait",title:"Privasys ID can\u2019t be reached right now",description:"We can\u2019t open the sign-in at the moment. We try again by itself, and you can also try now.",bullets:["Nothing is lost: your work stays on this page."],request:"can\u2019t reach Privasys ID",heading:"Trying again in {time}",text:"The sign-in opens by itself."}},ct={approve:"Approve in Privasys Wallet","approve-hint":"Notification","not-now":"Not now","send-again":"Send the notification again",cancel:"Cancel","ask-again":"Ask again","try-again":"Try again","try-now":"Try now",close:"Close","sign-in":"Sign in again",reconnect:"Reconnect",reload:"Reload the page","time-left":"Time left","step-signed-in":"Signed in with Privasys ID","step-checked":"Enclave verified","step-channel":"Opening the encrypted channel",banner:"Reconnecting securely. Your work stays here.","banner-approval":"{app} needs your approval to carry on.","banner-approve":"Approve","secured-by":"Secured by "};function C(o,e,t){let r=o.split("{app}").join(e);for(let[n,s]of Object.entries(t??{}))r=r.split(`{${n}}`).join(s);return r}function _e(o,e,t,r){let n=Le[o]??Le.first,s=a=>t?.[`${o}.${a}`],i=[0,1,2,3,4].map(a=>s(`bullet${a+1}`)??n.bullets[a]).filter(a=>!!a);return{art:n.art,title:C(s("title")??n.title,e,r),description:C(s("description")??n.description,e,r),bullets:i.map(a=>C(a,e,r)),request:C(s("request")??n.request,e,r),heading:C(s("heading")??n.heading,e,r),text:C(s("text")??n.text,e,r)}}function L(o,e,t){return C(t?.[o]??ct[o]??o,e)}function Be(o){switch(o){case"workload-changed":return"new-version";case"enc-changed":return"platform";case"voucher-expired":return"expired";case"voucher-invalid":case"rejected":return"invalid";case"spend-consent-required":return"spend";default:return"first"}}function V(o){let e=Math.max(0,Math.ceil(o/1e3));return`${Math.floor(e/60)}:${String(e%60).padStart(2,"0")}`}var Me={"new-version":Ae,platform:Ce,phone:Se,"secure-channel":re,"files-locked":Re,"not-approved":Ie,wait:Fe,session:Te,update:Oe,"share-more":Pe},pt=`
:host(.in-page) { position: relative; inset: auto; z-index: auto; overflow: visible; animation: none; opacity: 1; }
:host(.in-page) .page { min-height: 0; grid-template-columns: 1fr; }
:host(.in-page) .brand-panel { display: none; }
:host(.in-page) .auth-panel { margin: 0 auto; padding: 32px 24px; max-width: 420px; width: 100%; }
.screen-illus { display: flex; justify-content: center; margin-bottom: 18px; }
.screen-illus svg { width: 170px; height: 136px; display: block; }
.screen-heading { font-size: 20px; font-weight: 600; letter-spacing: -0.01em; color: #0F172A; margin-bottom: 8px; }
.screen-text { font-size: 13px; line-height: 1.55; color: #64748B; margin-bottom: 20px; max-width: 340px; }
.screen-facts { width: 100%; border: 1px solid #E2E8F0; border-radius: 12px; padding: 4px 14px; margin-bottom: 18px; text-align: left; }
.screen-fact { display: flex; justify-content: space-between; gap: 12px; padding: 9px 0; font-size: 13px; }
.screen-fact + .screen-fact { border-top: 1px solid #F1F5F9; }
.screen-fact-label { color: #64748B; }
.screen-fact-value { color: #0F172A; font-weight: 500; text-align: right; font-variant-numeric: tabular-nums; }
.screen-steps { margin: 0 auto 20px; }
.screen-actions { width: 100%; display: flex; flex-direction: column; }
.screen-links { display: flex; justify-content: center; flex-wrap: wrap; gap: 4px 12px; margin-top: 14px; }
.screen-status { font-size: 13px; color: #64748B; min-height: 18px; margin-top: 12px; }
@media (max-width: 768px) {
    .screen-illus svg { width: 140px; height: 112px; }
    /* The gate hides the explanation on phones; the right panel stands alone. */
    .brand-panel { display: none; }
    .auth-panel { padding-top: 24px; }
}
@media (prefers-color-scheme: dark) {
    .screen-heading { color: #F1F5F9; }
    .screen-text, .screen-fact-label, .screen-status { color: #94A3B8; }
    .screen-fact-value { color: #E2E8F0; }
    .screen-facts { border-color: rgba(255,255,255,0.12); }
    .screen-fact + .screen-fact { border-color: rgba(255,255,255,0.08); }
}
`,Y=class{constructor(e){this.o=e;this.host=null;this.root=null;this.onClose=null;this.bannerHost=null;this.shownKey=""}get showing(){return this.host!==null}show(e,t){this.onClose=t??null;let r=this.o.container(),n=!!r?.isConnected;if(!this.host||(n?this.host.parentElement!==r:this.host.parentElement!==document.body)){if(this.remove(),this.host=document.createElement("div"),this.host.setAttribute("role","dialog"),this.host.setAttribute("aria-modal",n?"false":"true"),this.host.className=n?"in-page":"page-mode",this.o.theme){for(let[i,a]of Object.entries(P(this.o.theme)))this.host.style.setProperty(i,a);this.host.classList.add(...xe(this.o.theme))}this.root=this.host.attachShadow({mode:"open"}),(n?r:document.body).append(this.host),this.shownKey=""}let s=[e.art,e.title,...(e.actions??[]).map(i=>i.label),...(e.links??[]).map(i=>i.label)].join("|");s===this.shownKey&&this.update(e)||(this.shownKey=s,this.render(e,n))}update(e){let t=this.root;if(!t)return!1;let r=t.querySelector(".screen-heading"),n=t.querySelector(".screen-text"),s=Array.from(t.querySelectorAll(".screen-fact-value")),i=t.querySelector(".screen-status");return!r||!!n!=!!e.text||s.length!==(e.facts?.length??0)||!!i!=!!e.status?!1:(r.textContent=e.heading,n&&(n.textContent=e.text),s.forEach((a,l)=>{a.textContent=e.facts[l][1]}),i&&(i.textContent=e.status??""),!0)}hide(){this.onClose=null,this.remove()}banner(e,t){if(!e){this.bannerHost?.remove(),this.bannerHost=null;return}if(!this.bannerHost){this.bannerHost=document.createElement("div"),this.bannerHost.setAttribute("role","status");let n=this.bannerHost.style;n.position="fixed",n.top="12px",n.left="50%",n.transform="translateX(-50%)",n.zIndex="2147483646",n.maxWidth="calc(100% - 24px)",document.body.append(this.bannerHost)}(this.bannerHost.shadowRoot??this.bannerHost.attachShadow({mode:"open"})).replaceChildren(d("style",null,ht),d("div",{className:"bar"},d("span",{className:"dot"}),d("span",{className:"mark",trustedHtml:N}),d("span",{className:"msg"},e),t?d("button",{type:"button",className:"act",onClick:t.run},t.label):null))}remove(){this.shownKey="",this.host?.remove(),this.host=null,this.root=null}render(e,t){let r=this.o.appName,n=this.o.app?.displayName||r,s=Object.prototype.hasOwnProperty.call(Me,e.art)?Me[e.art]:re,i=d("div",{className:"page",tabindex:"-1",style:"outline:none"},t?null:d("div",{className:"gate-header"},this.o.app?.logoUrl&&/^https:\/\//.test(this.o.app.logoUrl)?d("img",{className:"gate-header-applogo",src:this.o.app.logoUrl,alt:""}):d("div",{className:"gate-header-logo",trustedHtml:N}),d("span",{className:"gate-header-brand"},n),d("span",{className:"gate-seal"},d("span",{className:"gate-seal-logo",trustedHtml:N}),d("span",{className:"gate-seal-text"},L("secured-by",r,this.o.texts),d("strong",null,"Privasys ID"))),this.onClose?d("button",{type:"button",className:"gate-close",onClick:()=>this.onClose?.()},d("span",{className:"gate-close-x"},"\u2715"),L("close",r,this.o.texts)):null),d("div",{className:"brand-panel"},d("div",{className:"pitch-body"},d("h1",{className:"pitch-title"},e.title),d("p",{className:"pitch-desc"},e.description),e.bullets.length?d("ul",{className:"pitch-bullets"},...e.bullets.map(l=>d("li",{className:"pitch-bullet"},d("span",{className:"pitch-check",trustedHtml:dt}),l))):null)),d("div",{className:"auth-panel auth-panel--centered"},d("p",{className:"gate-request"},d("strong",null,n),` ${e.request}`),d("div",{className:"screen-illus",trustedHtml:s}),d("h2",{className:"screen-heading"},e.heading),e.text?d("p",{className:"screen-text"},e.text):null,e.steps?.length?d("div",{className:"steps screen-steps"},...e.steps.map(([l,c])=>d("div",{className:`step${c==="done"?" done":c==="now"?" active":""}`},d("span",{className:"step-icon"},c==="done"?"\u2713":c==="now"?"\u2022":"\u25CB"),l))):null,e.facts?.length?d("div",{className:"screen-facts"},...e.facts.map(([l,c])=>d("div",{className:"screen-fact"},d("span",{className:"screen-fact-label"},l),d("span",{className:"screen-fact-value"},c)))):null,e.actions?.length?d("div",{className:"screen-actions"},...e.actions.map((l,c)=>d("button",{type:"button",className:`btn-provider${c===0?" primary":""}`,onClick:l.run},l.wallet?d("span",{trustedHtml:N}):null,d("span",{className:"btn-label"},l.label),l.hint?d("span",{className:"btn-hint"},l.hint):null))):null,e.links?.length?d("div",{className:"screen-links"},...e.links.map(l=>d("button",{type:"button",className:"link-btn",onClick:l.run},l.label))):null,e.status?d("p",{className:"screen-status",role:"status"},e.status):null),this.o.legal===!1||t?null:d("div",{className:"footer"},"By continuing, you agree to the ",d("a",{href:"https://privasys.org/legal/terms",target:"_blank",rel:"noopener",className:"link-btn",style:"font-size:inherit"},"Terms of Service")," and ",d("a",{href:"https://privasys.org/legal/privacy",target:"_blank",rel:"noopener",className:"link-btn",style:"font-size:inherit"},"Privacy Policy"),".")),a=Ne+pt+(this.o.theme?we(this.o.theme):"");this.root.replaceChildren(d("style",null,a),i),i.focus({preventScroll:!0})}},dt='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12 5 5L20 7"/></svg>',ht=`
.bar { display: flex; align-items: center; gap: 10px; padding: 10px 14px; border-radius: 12px; background: #fff; border: 1px solid #E2E8F0; box-shadow: 0 6px 20px rgba(15,23,42,0.12); font: 13px Inter, -apple-system, 'Segoe UI', sans-serif; color: #0F172A; }
.dot { width: 14px; height: 14px; border: 2px solid rgba(0,0,0,0.08); border-top-color: #0F172A; border-radius: 50%; animation: spin 0.8s linear infinite; flex-shrink: 0; }
.mark { width: 15px; height: 15px; display: block; flex-shrink: 0; }
.mark svg { width: 100%; height: 100%; display: block; }
.act { margin-left: 4px; border: 1px solid #0F172A; background: #0F172A; color: #fff; border-radius: 999px; padding: 4px 12px; font: inherit; font-weight: 600; cursor: pointer; }
@keyframes spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .dot { animation: none; border-top-color: #94A3B8; } }
@media (prefers-color-scheme: dark) { .bar { background: #1E293B; border-color: rgba(255,255,255,0.1); color: #F1F5F9; } .act { background: #F1F5F9; color: #0F172A; border-color: #F1F5F9; } }
`;var qe=12e4,ut=800,K=[2e3,4e3,8e3,15e3,3e4],ft="https://privasys.id",Z=class{constructor(e){this.current=null;this.known=!1;this.loading=null;this.listeners=new Set;this.gate=null;this.channels=new Map;this.opening=new Map;this.approvedAtSignIn=new Map;this.destroyed=!1;this.loadTries=0;if(!e||typeof e.clientId!="string"||!e.clientId)throw new Error("AuthFrame: clientId is required");let{authOrigin:t,framePath:r,container:n,headless:s,...i}=e;if(r!==void 0&&!/^\/([A-Za-z0-9_-]+\/)*$/.test(r))throw new Error('AuthFrame: framePath is a path that starts and ends with "/"');this.framePath=r??B,this.authOrigin=t??ft,this.container=n??null,this.headless=s??null,this.config=i,this.frame=new D(this.authOrigin,this.framePath,c=>this.onFrameEvent(c)),this.sealed=new W(this.frame),this.screens=e.screens==="app"||s?null:new Y({appName:e.app?.displayName||e.appName||e.clientId,...e.app?{app:e.app}:{},...e.theme?{theme:e.theme}:{},...e.legal===!1?{legal:!1}:{},...e.screenTexts?{texts:e.screenTexts}:{},container:()=>this.config.presentation==="inline"&&this.container?.isConnected?this.container:null});let a=`${this.authOrigin}|${e.clientId}`,l=(_.get(a)??0)+1;_.set(a,l),l>1&&console.warn(`[privasys] ${l} AuthFrame instances are alive for ${e.clientId}; keep one per page and call app() on it for every enclave.`)}get session(){return this.current}onSessionChange(e){return this.listeners.add(e),this.known||this.load().catch(()=>{}),()=>this.listeners.delete(e)}async connect(e){if(this.alive(),e?.container&&(this.container=e.container),e?.attributes?.length){let n=new Set([...this.config.attributes??[],...e.attributes]);this.config={...this.config,attributes:[...n]}}let t=await this.load().catch(Ge);if(t&&!pe(this.config,t))return this.current;let r=await this.ceremony({...e?.billingGrant?{billingGrant:e.billingGrant}:{},...e?.methods?.length?{methods:[...e.methods]}:{},...e?.apps?.length?{apps:[...new Set([...this.config.apps??[],...e.apps])]}:{}});if(!r.accessToken)throw new g("failed","The sign-in returned no session");for(let n of r.apps?.hosts??[])this.approvedAtSignIn.set(n,r.apps.waitMs);return this.apply({token:r.accessToken,method:r.method??"passkey",requestedAttributes:[...this.config.attributes??[]],scope:this.scopeString()}),await this.frame.call({type:"privasys:check-session",clientId:this.config.clientId},"privasys:session",15e3).catch(()=>{}),this.current}async token(e){let t=await this.signedIn();if(!e)return t.token;let r=await this.frame.call({type:"privasys:get-token-for-audience",clientId:this.config.clientId,audience:e},"privasys:token-for-audience:response",2e4);if(typeof r.error=="string")throw new Error(r.error);if(typeof r.accessToken!="string")throw new Error("malformed response from the sign-in frame");return r.accessToken}async renew(){await this.signedIn();let e=await this.frame.call({type:"privasys:renew-session",clientId:this.config.clientId},"privasys:renew-session:response",3e4);if(typeof e.error=="string")throw new Error(e.error);let t=U(e.session);if(!t)throw new Error("malformed response from the sign-in frame");return this.apply(t),this.current}async signOut(){this.alive(),await this.frame.call({type:"privasys:clear-session",clientId:this.config.clientId},"privasys:session-cleared",1e4).catch(()=>{}),this.apply(null)}async app(e,t){this.alive();let r=H(e),n=this.channels.get(r);if(n||(n=new z(r),this.channels.set(r,n)),t?.audience&&(n.audience=t.audience),(await this.signedIn()).method==="wallet"&&t?.transport!=="direct")return n.live("sealed")||await this.openSealed(n,t?.onApproval,t?.silent===!0),n;let i=n.audience;if(!i)throw new Error("AuthFrame: app() needs an audience (normally app:<app id>) for a direct channel");return n.live("direct")||n.use(me(r,()=>this.token(i))),n}async linkIdentity(e){if(this.alive(),!/^[A-Za-z0-9._~-]{16,256}$/.test(e))throw new Error("AuthFrame: linkIdentity needs a nonce of 16 to 256 URL-safe characters");let t=await this.ceremony({link:{nonce:e},presentation:"modal"},!0);if(!t.linked||!t.idToken)throw new Error("AuthFrame: the identity provider did not return a link");return t.idToken}async reconnect(e,t){this.alive();let r=H(e),n=this.channels.get(r),s=n?.openedOver==="sealed";if(this.current||await this.connect(t?.container?{container:t.container}:void 0),s&&this.current?.method!=="wallet")throw new g("failed",`the channel to ${r} was sealed, and this sign-in can only reach it directly: sign in with the wallet to reconnect it`);let i=await this.app(r,t?.onApproval?{onApproval:t.onApproval}:void 0);if(n&&i!==n)throw new g("failed",`the channel to ${r} came back as another object`);if(s&&i.transport!=="sealed")throw new g("failed",`the channel to ${r} was sealed and would come back direct`);return i}reconnectPrompt(e,t){this.alive();let r=H(e),n=this.channels.get(r)?.ended??(this.current?null:{needs:"sign-in",reason:"signed-out"});return this.screens&&!t?.container?this.reconnectScreen(r,n,t?.signInContainer):Ee({appName:this.config.appName,theme:this.config.theme,ended:n,reconnect:s=>this.reconnect(r,{onApproval:s,...t?.signInContainer?{container:t.signInContainer}:{}}),...t})}cancel(){this.gate?.cancel()}destroy(){if(this.destroyed)return;this.destroyed=!0,this.gate?.cancel(),this.screens?.hide(),this.screens?.banner(null),this.sealed.close(),this.frame.destroy();for(let r of this.channels.values())r.setState("signed-out");let e=`${this.authOrigin}|${this.config.clientId}`,t=(_.get(e)??1)-1;t>0?_.set(e,t):_.delete(e)}alive(){if(this.destroyed)throw new Error("AuthFrame: destroyed")}scopeString(){return(this.config.scope??["openid","offline_access"]).join(" ")}load(){if(this.loading)return this.loading;let e=this.frame.call({type:"privasys:check-session",clientId:this.config.clientId},"privasys:session",15e3).then(t=>{let r=U(t.session);return this.loadTries&&this.screens?.hide(),this.loadTries=0,this.apply(r),r},t=>{throw this.loadFailed(t),t}).finally(()=>{this.loading===e&&(this.loading=null)});return this.loading=e,e}async signedIn(){if(this.alive(),this.known||await this.load().catch(Ge),!this.current)throw new Error("AuthFrame: not signed in; call connect() first");return this.current}apply(e){let t=!this.known;this.known=!0;let r=this.current?.token??null,n=e?.token??null;if(!(r===n&&!t)){if(r!==n&&(this.current=e?ce(e,this.current):null),!e)for(let s of this.channels.values())s.setState("signed-out",{needs:"sign-in",reason:"signed-out"});for(let s of this.listeners)try{s(this.current)}catch{}}}onFrameEvent(e){if(e.type==="privasys:session-changed"){e.clientId===this.config.clientId&&this.apply(U(e.session));return}if(e.type==="privasys:session:state"){let t=this.channels.get(String(e.host));t?.transport==="sealed"&&(t.setState(de(e.status),gt(e.status,e.reason)),this.channelChanged(t));return}this.sealed.handle(e)}async ceremony(e,t=!1){if(this.gate)throw new g("failed","AuthFrame: a sign-in is already in progress");let r=this.config,n=t||!this.container?.isConnected?null:this.container,s=j({authOrigin:this.authOrigin,framePath:this.framePath,container:n,headless:t?null:this.headless,config:{appName:r.appName,clientId:r.clientId,scope:this.scopeString(),...r.attributes?{attributes:[...r.attributes]}:{},...r.audience?{audience:r.audience}:{},...r.methods?{methods:[...r.methods]}:{},...r.providers?{providers:[...r.providers]}:{},presentation:r.presentation??(n?"inline":"modal"),...r.pitch?{pitch:r.pitch}:{},...r.app?{app:r.app}:{},...r.theme?{theme:r.theme}:{},...r.legal===!1?{legal:!1}:{},...r.timeout?{timeout:r.timeout}:{},...r.brokerUrl?{brokerUrl:r.brokerUrl}:{},...r.privacyPolicyUrl?{privacyPolicyUrl:r.privacyPolicyUrl}:{},...r.billingGrant?{billingGrant:r.billingGrant}:{},...r.spend?{spend:r.spend}:{},...r.apps?.length?{apps:[...r.apps]}:{},...e}});this.gate=s;try{return await s.done}catch(i){if(i instanceof g)throw i;let a=i instanceof Error?i.message:String(i);throw a==="Authentication cancelled"?new g("cancelled",a):/timeout|timed out/i.test(a)?new g("timeout",a):new g("failed",a)}finally{this.gate=null}}openSealed(e,t,r=!1){let n=this.opening.get(e.host);if(n)return n;let s=this.establishSealed(e,t,r).finally(()=>this.opening.delete(e.host));return this.opening.set(e.host,s),s}async establishSealed(e,t,r){let n=e.host,s=this.approvedAtSignIn.get(n)??0;this.approvedAtSignIn.delete(n);let i=!r&&!t?this.screens:null,a=i?setTimeout(()=>{i.showing||i.show(this.restoringView())},ut):null;try{let l=await this.resume(n,{spend:!!this.config.spend,waitMs:s});if(l.error==="rate-limited"&&(i?l=await this.waitBusy(i,n):(await new Promise(c=>setTimeout(c,15e3)),l=await this.resume(n,{spend:!!this.config.spend,waitMs:0}))),l.error==="unavailable"&&i&&(l=await this.waitUnreachable(i,n)),l.error){let c=he(l.error,l.reason);if(c===void 0)throw new Error(l.reason?`${l.error}:${l.reason}`:l.error);if(r)throw new I(c);if(i)a&&clearTimeout(a),await this.askApproval(i,n,c);else{t?.(c);let p=await this.frame.call({type:"privasys:voucher-request",clientId:this.config.clientId,host:n,appName:this.config.appName},"privasys:voucher-request:response",15e4);if(typeof p.error=="string")throw new Error(p.error)}if(l=await this.resume(n,{spend:!1,waitMs:0}),l.error)throw new Error(l.reason?`${l.error}:${l.reason}`:l.error)}e.use(this.sealed.transport(n)),i?.banner(null)}finally{a&&clearTimeout(a),i?.hide()}}copy(e,t){return _e(e,this.screenAppName(),this.config.screenTexts,t)}w(e){return L(e,this.screenAppName(),this.config.screenTexts)}screenAppName(){return this.config.app?.displayName||this.config.appName||this.config.clientId}restoringView(){return{...this.copy("restoring"),steps:[[this.w("step-signed-in"),"done"],[this.w("step-checked"),"now"],[this.w("step-channel"),"todo"]]}}askApproval(e,t,r){let n=Be(r);return new Promise((s,i)=>{let a=0,l=null,c=()=>{l&&clearInterval(l),l=null},p=()=>{a++,c(),e.hide(),i(new g("cancelled","The approval was not given"))},u=()=>{let m=++a,b=Date.now()+qe,y=()=>{m===a&&e.show({...this.copy("waiting"),facts:[[this.w("time-left"),V(b-Date.now())]],actions:[{label:this.w("send-again"),run:u}],links:[{label:this.w("cancel"),run:p}]},p)};c(),y(),l=setInterval(y,1e3),this.frame.call({type:"privasys:voucher-request",clientId:this.config.clientId,host:t,appName:this.config.appName},"privasys:voucher-request:response",qe+3e4).then(h=>{if(m!==a)return;if(c(),typeof h.error!="string"){s();return}let f=h.error==="no-push"||h.error==="no-session"||h.error.startsWith("push failed");e.show({...this.copy(f?"unreachable":"not-approved"),actions:[{label:this.w(f?"try-again":"ask-again"),wallet:!0,hint:this.w("approve-hint"),run:u}],links:[{label:this.w("close"),run:p}]},p)},()=>{m===a&&(c(),e.show({...this.copy("not-approved"),actions:[{label:this.w("ask-again"),wallet:!0,hint:this.w("approve-hint"),run:u}],links:[{label:this.w("close"),run:p}]},p))})};if(n==="spend"){e.show({...this.copy("spend"),actions:[{label:this.w("sign-in"),wallet:!0,run:()=>{a++,e.hide(),this.signInAgain().then(()=>s(),i)}}],links:[{label:this.w("not-now"),run:p}]},p);return}e.show({...this.copy(n),actions:[{label:this.w("approve"),hint:this.w("approve-hint"),wallet:!0,run:u}],links:[{label:this.w("not-now"),run:p}]},p)})}waitBusy(e,t){return this.retryWithCountdown(e,t,"busy",()=>15e3,"rate-limited",8,!1)}waitUnreachable(e,t){return this.retryWithCountdown(e,t,"not-responding",r=>K[Math.min(r,K.length-1)],"unavailable",1/0,!0)}retryWithCountdown(e,t,r,n,s,i,a){return new Promise((l,c)=>{let p=0,u=null,m=null,b=!1,y=()=>{u&&clearInterval(u),m&&clearTimeout(m),u=m=null},h=()=>{b||(b=!0,y(),e.hide(),c(new g("cancelled",`${t}: closed while waiting`)))},f=()=>{y(),this.resume(t,{spend:!!this.config.spend,waitMs:0}).then(w=>{if(!b){if(w.error!==s||++p>=i){b=!0,l(w);return}v()}},w=>{b||(b=!0,c(w))})},v=()=>{let w=Date.now()+n(p),S=()=>{e.show({...this.copy(r,{time:V(w-Date.now())}),...a?{actions:[{label:this.w("try-now"),run:f}]}:{},links:[{label:this.w("cancel"),run:h}]},h)};S(),u=setInterval(S,1e3),m=setTimeout(f,w-Date.now())};v()})}async signInAgain(){let e=await this.ceremony({});if(!e.accessToken)throw new g("failed","The sign-in returned no session");for(let t of e.apps?.hosts??[])this.approvedAtSignIn.set(t,e.apps.waitMs);this.apply({token:e.accessToken,method:e.method??"passkey",requestedAttributes:[...this.config.attributes??[]],scope:this.scopeString()}),await this.frame.call({type:"privasys:check-session",clientId:this.config.clientId},"privasys:session",15e3).catch(()=>{})}channelChanged(e){let t=this.screens;if(!(!t||this.destroyed)){if(e.state==="reconnecting"){t.banner(this.w("banner"));return}if(e.state==="ok"){t.banner(null);return}e.state!=="signed-out"||!e.ended||t.showing||this.gate||(t.banner(null),this.reconnectScreen(e.host,e.ended).catch(()=>{e.state==="signed-out"&&t.banner(this.w("banner-approval"),{label:this.w("banner-approve"),run:()=>{t.banner(null),this.reconnectScreen(e.host,e.ended).catch(()=>{})}})}))}}async reconnectScreen(e,t,r){let n=this.screens;if(t?.needs==="sign-in"||!this.current){let s=t?.reason==="signed-in-again"?"signed-in-again":"signed-out";await new Promise((i,a)=>{let l=()=>{n.hide(),a(new g("cancelled","Reconnect closed"))};n.show({...this.copy(s),actions:[{label:this.w(s==="signed-out"?"sign-in":"reconnect"),wallet:!0,run:()=>{n.hide(),i()}}],links:[{label:this.w("not-now"),run:l}]},l)})}return this.reconnect(e,r?{container:r}:void 0)}loadFailed(e){let t=this.screens;if(!t||this.destroyed)return;if(e instanceof k){t.show({...this.copy("update-needed"),actions:[{label:this.w("reload"),run:()=>location.reload()}]});return}let r=e instanceof Error?e.message:String(e);if(!/did not load/.test(r))return;let n=K[Math.min(this.loadTries++,K.length-1)],s=Date.now()+n,i=null,a=()=>{i&&clearInterval(i),i=null,this.destroyed||this.load().catch(()=>{})},l=()=>{if(Date.now()>=s){a();return}t.show({...this.copy("signin-unavailable",{time:V(s-Date.now())}),actions:[{label:this.w("try-now"),run:a}]})};l(),i=setInterval(l,1e3)}async resume(e,t){let r=await this.frame.call({type:"privasys:session:resume",clientId:this.config.clientId,host:e,...t.spend?{spend:!0}:{},...t.waitMs?{waitMs:t.waitMs}:{}},"privasys:session:resume:response",t.waitMs+6e4);return{...typeof r.error=="string"?{error:r.error}:{},...typeof r.reason=="string"?{reason:r.reason}:{}}}},_=new Map;function gt(o,e){let t=typeof e=="string"&&e?e:void 0;if(o==="reapproval-required")return{needs:"approval",reason:t??"approval-required"};if(o==="signed-out")return{needs:"sign-in",reason:t??"signed-out"}}function Ge(o){if(o instanceof k)throw o;return null}var X=class{constructor(e){this.gate=null;if([e.deviceRequest,e.deviceSignIn,e.operationApproval,e.signinRequest].filter(Boolean).length!==1)throw new Error("IdpGate: give exactly one of deviceRequest, deviceSignIn, operationApproval, signinRequest");this.config=e}async run(){if(this.gate)throw new g("failed","IdpGate: already running");let e=this.config,t=e.operationApproval,r=e.container??null;this.gate=j({authOrigin:e.authOrigin??globalThis.location.origin,container:r,onPasskey:t?.onPasskey,config:{appName:e.appName,presentation:e.presentation??(r?"inline":"modal"),...e.pitch?{pitch:e.pitch}:{},...e.app?{app:e.app}:{},...e.theme?{theme:e.theme}:{},...e.legal===!1?{legal:!1}:{},...e.timeout?{timeout:e.timeout}:{},...e.brokerUrl?{brokerUrl:e.brokerUrl}:{},...e.deviceRequest?{deviceRequest:{userCode:e.deviceRequest.userCode}}:{},...e.signinRequest?{signinRequest:{sessionId:e.signinRequest.sessionId}}:{},...e.deviceSignIn?{deviceSignIn:{userCode:e.deviceSignIn.userCode},clientId:e.deviceSignIn.clientId,...e.deviceSignIn.methods?{methods:[...e.deviceSignIn.methods]}:{}}:{},...t?{operationApproval:{walletLink:t.walletLink,statusUrl:t.statusUrl,declineUrl:t.declineUrl,messages:t.messages,passkey:!!t.onPasskey}}:{}}});try{let n=await this.gate.done;return{approved:n.approved===!0,...n.outcome?{outcome:n.outcome}:{}}}catch(n){if(n instanceof g)throw n;let s=n instanceof Error?n.message:String(n);throw s==="Authentication cancelled"?new g("cancelled",s):/timeout|timed out/i.test(s)?new g("timeout",s):new g("failed",s)}finally{this.gate=null}}cancel(){this.gate?.cancel()}};return De(mt);})();
//# sourceMappingURL=privasys-auth-client.iife.js.map
