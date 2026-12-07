import {build} from 'esbuild';
import {mkdir,readFile,stat} from 'node:fs/promises';
import assert from 'node:assert/strict';
const out=new URL('../.test-runtime/routing/',import.meta.url);await mkdir(out,{recursive:true});
await build({entryPoints:['netlify/functions/api.ts'],bundle:true,platform:'node',format:'esm',packages:'external',define:{'process.env.NODE_ENV':'"production"'},outfile:new URL('api.mjs',out).pathname});
const {default:handler}=await import(new URL('api.mjs',out));
let checks=0;const check=async(name,fn)=>{await fn();checks++;console.log('PASS '+name)};
const request=(path,method='GET',headers={})=>new Request('https://portal.test'+path,{method,headers});
await check('Direct session and rewritten session return JSON 401 without identity',async()=>{for(const p of ['/api/session','/.netlify/functions/api/session']){const r=await handler(request(p));assert.equal(r.status,401);assert.match(r.headers.get('content-type'),/application\/json/);assert.ok((await r.json()).error)}});
await check('Every native API route rejects anonymous requests before accessing data',async()=>{for(const p of ['workspace','payment','soa','dispatch-queue','handoff'])assert.equal((await handler(request('/api/'+p))).status,401);for(const p of ['files','action','learning','sales-import','sales-approval','branches','permissions','catalog'])assert.equal((await handler(request('/api/'+p,'POST'))).status,401)});
await check('A client cannot authenticate by forging Sites identity headers',async()=>{const r=await handler(request('/api/workspace','GET',{'oai-authenticated-user-id':'owner','oai-authenticated-user-email':'owner@portal.test'}));assert.equal(r.status,401)});
await check('Unknown API paths return JSON 404, never the frontend HTML',async()=>{for(const p of ['/api/not-real','/api/files/x/extra']){const r=await handler(request(p));assert.equal(r.status,404);assert.match(r.headers.get('content-type'),/application\/json/)}});
await check('Wrong API methods return 405 with the allowed method',async()=>{let r=await handler(request('/api/session','POST'));assert.equal(r.status,405);assert.equal(r.headers.get('allow'),'GET');r=await handler(request('/api/auth/login'));assert.equal(r.status,405);assert.equal(r.headers.get('allow'),'POST')});
await check('Native authentication rejects cross-origin requests',async()=>{const r=await handler(request('/api/auth/login','POST',{origin:'https://other.test','content-type':'application/json'}));assert.equal(r.status,403)});
await check('File routes retain the server authorization gate',async()=>assert.equal((await handler(request('/api/files/FILE-PRIVATE'))).status,401));
await check('API rewrite comes before frontend login/dashboard/payment routes',async()=>{const rules=(await readFile('public/_redirects','utf8')).trim().split('\n');assert.match(rules[0],/^\/api\/\*/);assert.ok(rules.some(l=>l.startsWith('/dashboard ')));assert.ok(rules.some(l=>l.startsWith('/login ')));assert.ok(rules.some(l=>l.startsWith('/payment ')));assert.ok(!rules.some(l=>l.startsWith('/* ')));const toml=await readFile('netlify.toml','utf8');assert.match(toml,/publish = "dist"/);assert.match(toml,/functions = "netlify\/functions"/)});
await build({entryPoints:['lib/portal-fetch.ts'],bundle:true,platform:'node',format:'esm',outfile:new URL('client.mjs',out).pathname});
const {portalFetch}=await import(new URL('client.mjs',out));const original=globalThis.fetch;
try{
 await check('A missing backend produces a clear setup error instead of a JSON parsing failure',async()=>{globalThis.fetch=async()=>new Response('<h1>Page not found</h1>',{status:404,headers:{'content-type':'text/html'}});const r=await portalFetch('/api/session');assert.equal(r.status,503);assert.match((await r.json()).error,/complete the website setup/)});
 await check('A frontend fallback cannot fake successful API authentication',async()=>{globalThis.fetch=async()=>new Response('<html>Login</html>',{headers:{'content-type':'text/html'}});const r=await portalFetch('/api/auth/login',{method:'POST'});assert.equal(r.status,503)});
 await check('Protected printable documents and image downloads retain their real content type',async()=>{globalThis.fetch=async()=>new Response('<html>SOA</html>',{headers:{'content-type':'text/html'}});assert.equal((await portalFetch('/api/soa?id=SOA-X')).status,200);globalThis.fetch=async()=>new Response(new Uint8Array([1,2]),{headers:{'content-type':'image/png'}});assert.equal((await portalFetch('/api/files/FILE-X')).headers.get('content-type'),'image/png')});
}finally{globalThis.fetch=original}
console.log(`${checks} native Netlify routing and frontend checks passed.`);
