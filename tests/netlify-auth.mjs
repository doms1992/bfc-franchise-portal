import {build} from 'esbuild';
import {mkdir} from 'node:fs/promises';
import assert from 'node:assert/strict';
const out=new URL('../.test-runtime/auth/',import.meta.url);await mkdir(out,{recursive:true});
process.env.NETLIFY_IDENTITY_URL='https://identity.portal.test/.netlify/identity';
process.env.PORTAL_ORIGIN='https://portal.test';
await build({entryPoints:['lib/netlify-auth.ts'],bundle:true,platform:'node',format:'esm',define:{'process.env.NODE_ENV':'"production"'},outfile:new URL('auth.mjs',out).pathname});
const auth=await import(new URL('auth.mjs',out));
const realFetch=globalThis.fetch;let calls=[],offline=false,providerStatus=200,userConfirmed=true;
const user={id:'verified-user-id',email:'Invited@Portal.test',confirmed_at:'2026-11-11T00:00:00Z',user_metadata:{full_name:'Verified User',role:'admin'}};
const tokens={access_token:'provider-verified-token',refresh_token:'provider-refresh-token',expires_in:3600};
globalThis.fetch=async(input,options={})=>{
 calls.push({url:String(input),...options});if(offline)throw Error('network unavailable');
 assert.ok(String(input).startsWith(process.env.NETLIFY_IDENTITY_URL));
 assert.equal(options.cache,'no-store');assert.equal(options.redirect,'error');
 if(String(input).endsWith('/user')){
  if(new Headers(options.headers).get('Authorization')!=='Bearer '+tokens.access_token)return Response.json({error:'invalid'},{status:401});
  return Response.json({...user,confirmed_at:userConfirmed?user.confirmed_at:null});
 }
 if(providerStatus!==200)return Response.json({error:'invalid'},{status:providerStatus});
 if(String(input).endsWith('/token')){const p=new URLSearchParams(options.body);if(p.get('password')==='wrong')return Response.json({error:'invalid'},{status:400});return Response.json(tokens)}
 if(String(input).endsWith('/verify'))return Response.json(tokens);
 return Response.json({});
};
let passed=0;const check=async(name,fn)=>{await fn();console.log('PASS '+name);passed++};
const request=(body={},extra={})=>new Request('https://portal.test/api/auth/login',{method:'POST',headers:{origin:'https://portal.test','Content-Type':'application/json',...extra},body:JSON.stringify(body)});
const call=(action,body={},headers={})=>auth.handleAuth(request(body,headers),action);
try{
 await check('Client identity and role headers do not authenticate a user',async()=>{await assert.rejects(auth.verifiedIdentity(request({}, {'oai-authenticated-user-id':'owner','oai-authenticated-user-email':'owner@portal.test','x-review-role':'admin'})),e=>e.status===401)});
 await check('A forged JWT cookie must pass the Identity provider, not claim decoding',async()=>{await assert.rejects(auth.verifiedIdentity(request({},{cookie:auth.ACCESS_COOKIE+'=e30.eyJzdWIiOiJvd25lciJ9.forged'})),e=>e.status===401)});
 await check('Verified identity includes only server-confirmed ID, email and display name',async()=>{assert.deepEqual(await auth.verifiedIdentity(request({},{cookie:auth.ACCESS_COOKIE+'='+tokens.access_token})),{userId:user.id,email:'invited@portal.test',name:'Verified User'})});
 await check('Unconfirmed accounts are denied',async()=>{userConfirmed=false;await assert.rejects(auth.verifiedToken(tokens.access_token),e=>e.status===403);userConfirmed=true});
 await check('Identity outage fails closed with no JWT fallback',async()=>{offline=true;await assert.rejects(auth.verifiedToken(tokens.access_token),e=>e.status===503);offline=false});
 await check('Login requires same-origin POST with Origin header',async()=>{assert.equal((await call('login',{email:user.email,password:'secret'},{origin:'https://attacker.test'})).status,403);const r=new Request('https://portal.test/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});assert.equal((await auth.handleAuth(r,'login')).status,403)});
 await check('Cross-site fetch, wrong production origin and non-JSON login are denied',async()=>{assert.equal((await call('login',{}, {'sec-fetch-site':'cross-site'})).status,403);process.env.PORTAL_ORIGIN='https://other.test';assert.equal((await call('login',{})).status,403);process.env.PORTAL_ORIGIN='https://portal.test';assert.equal((await call('login',{}, {'Content-Type':'text/plain'})).status,415)});
 await check('Login returns HttpOnly Secure host cookies without tokens in response',async()=>{const r=await call('login',{email:user.email,password:'long-unique-passphrase'});assert.equal(r.status,200);assert.deepEqual(await r.json(),{ok:true});const cookies=r.headers.getSetCookie();assert.equal(cookies.length,2);for(const c of cookies){assert.match(c,/^__Host-bfc_/);for(const flag of ['HttpOnly','Secure','SameSite=Lax','Path=/'])assert.ok(c.includes(flag));assert.ok(!c.includes('Domain='))}});
 await check('Wrong password is rejected without cookies',async()=>{const r=await call('login',{email:user.email,password:'wrong'});assert.equal(r.status,401);assert.equal(r.headers.getSetCookie().length,0)});
 await check('Provider throttling is respected',async()=>{providerStatus=429;assert.equal((await call('login',{email:user.email,password:'x'})).status,429);providerStatus=200});
 await check('Public signup has no app endpoint',async()=>assert.equal((await call('signup',{email:user.email,password:'long-password'})).status,404));
 await check('Recovery response does not disclose whether an email exists',async()=>{providerStatus=400;const r=await call('recover',{email:'unknown@portal.test'});assert.equal(r.status,200);assert.match((await r.json()).message,/If this email/);providerStatus=200});
 await check('Invitation and reset enforce strong passwords before consuming a token',async()=>{const before=calls.length;for(const action of ['invite','reset'])assert.equal((await call(action,{token:'invited',password:'short'})).status,400);assert.equal(calls.length,before)});
 await check('Invitation redemption uses the provider signup verification flow',async()=>{assert.equal((await call('invite',{token:'invited',password:'correct-long-passphrase'})).status,200);assert.ok(calls.some(c=>c.url.endsWith('/verify')&&JSON.parse(c.body).type==='signup'))});
 await check('Recovery exchanges the token and updates the password at the provider',async()=>{assert.equal((await call('reset',{token:'recovery',password:'new-long-passphrase'})).status,200);assert.ok(calls.some(c=>c.url.endsWith('/user')&&c.method==='PUT'&&JSON.parse(c.body).password==='new-long-passphrase'))});
 await check('Refresh needs a valid HttpOnly refresh cookie',async()=>{assert.equal((await call('refresh')).status,401);assert.equal((await call('refresh',{}, {cookie:auth.REFRESH_COOKIE+'='+tokens.refresh_token})).status,200)});
 await check('Logout clears both cookies even during an Identity outage',async()=>{offline=true;const r=await call('logout',{}, {cookie:auth.ACCESS_COOKIE+'='+tokens.access_token});assert.equal(r.status,200);assert.equal(r.headers.getSetCookie().length,2);for(const c of r.headers.getSetCookie())assert.match(c,/Max-Age=0/);offline=false});
 await check('Duplicate cookie names fail closed',()=>{assert.equal(auth.cookie(request({},{cookie:auth.ACCESS_COOKIE+'=one; '+auth.ACCESS_COOKIE+'=two'}),auth.ACCESS_COOKIE),'')});
 await check('Identity endpoint must be server-configured HTTPS',()=>{const previous=process.env.NETLIFY_IDENTITY_URL;process.env.NETLIFY_IDENTITY_URL='http://attacker.test/.netlify/identity';assert.throws(auth.identityUrl);process.env.NETLIFY_IDENTITY_URL=previous});
 await check('Private-project cookies stay on the configured same origin and exclude app tokens',()=>{const previous=process.env.NETLIFY_IDENTITY_URL;process.env.NETLIFY_IDENTITY_URL='https://portal.test/.netlify/identity';const r=request({},{cookie:auth.ACCESS_COOKIE+'=secret; '+auth.REFRESH_COOKIE+'=refresh; hosting_gate=gate'});assert.equal(auth.hostingCookies(r),'hosting_gate=gate');process.env.NETLIFY_IDENTITY_URL=previous;assert.equal(auth.hostingCookies(r),'')});
 await check('An unset runtime NODE_ENV still uses Secure host-only production cookies',async()=>{const previous=process.env.NODE_ENV;delete process.env.NODE_ENV;try{await build({entryPoints:['lib/netlify-auth.ts'],bundle:true,platform:'node',format:'esm',outfile:new URL('default-auth.mjs',out).pathname});const hosted=await import(new URL('default-auth.mjs',out));assert.equal(hosted.ACCESS_COOKIE,'__Host-bfc_access');const h=new Headers();hosted.appendSession(h,tokens);for(const c of h.getSetCookie())assert.match(c,/; Secure;/)}finally{if(previous===undefined)delete process.env.NODE_ENV;else process.env.NODE_ENV=previous}});
 const withEnv=async(values,fn)=>{const before=Object.fromEntries(Object.keys(values).map(k=>[k,process.env[k]]));try{for(const [k,v] of Object.entries(values)){if(v===undefined)delete process.env[k];else process.env[k]=v}await fn()}finally{for(const [k,v] of Object.entries(before)){if(v===undefined)delete process.env[k];else process.env[k]=v}}};
 await check('The Identity URL is detected from Netlify’s trusted runtime URL',()=>withEnv({NETLIFY_IDENTITY_URL:undefined,PORTAL_ORIGIN:undefined,URL:'https://portal.test/'},()=>{assert.equal(auth.identityUrl(),'https://portal.test/.netlify/identity');assert.equal(auth.configuredOrigin(),'https://portal.test')}));
 await check('A configured portal origin takes precedence over the runtime site URL',()=>withEnv({NETLIFY_IDENTITY_URL:undefined,PORTAL_ORIGIN:'https://custom.portal.test',URL:'https://portal.test'},()=>assert.equal(auth.identityUrl(),'https://custom.portal.test/.netlify/identity')));
 await check('An explicit valid Identity endpoint remains supported',()=>withEnv({NETLIFY_IDENTITY_URL:'https://identity.portal.test/.netlify/identity/',PORTAL_ORIGIN:'https://portal.test',URL:'https://other.test'},()=>assert.equal(auth.identityUrl(),'https://identity.portal.test/.netlify/identity')));
 await check('Request headers cannot supply a missing Identity target',()=>withEnv({NETLIFY_IDENTITY_URL:undefined,PORTAL_ORIGIN:undefined,URL:undefined},async()=>{const before=calls.length;const r=await call('recover',{email:user.email},{host:'attacker.test','x-forwarded-host':'attacker.test'});assert.equal(r.status,503);assert.equal(calls.length,before)}));
 await check('An invalid trusted site URL fails closed',()=>withEnv({NETLIFY_IDENTITY_URL:undefined,PORTAL_ORIGIN:undefined,URL:'http://attacker.test'},()=>assert.throws(auth.identityUrl,e=>e.status===503)));
 await check('The detected production origin rejects a different deployment origin',()=>withEnv({PORTAL_ORIGIN:undefined,URL:'https://production.portal.test'},async()=>assert.equal((await call('recover',{email:user.email})).status,403)));
 await check('Private hosting cookies work with the detected same-origin Identity endpoint',()=>withEnv({NETLIFY_IDENTITY_URL:undefined,PORTAL_ORIGIN:undefined,URL:'https://portal.test'},()=>assert.equal(auth.hostingCookies(request({},{cookie:auth.ACCESS_COOKIE+'=secret; hosting_gate=gate'})),'hosting_gate=gate')));
 await check('A disabled Identity endpoint cannot report a recovery email as sent',async()=>{providerStatus=404;try{const r=await call('recover',{email:user.email});assert.equal(r.status,503);assert.match((await r.json()).error,/enable Netlify Identity/)}finally{providerStatus=200}});
 await check('A provider HTML error is treated as unavailable, never authenticated',async()=>{const mock=globalThis.fetch;try{globalThis.fetch=async()=>new Response('<html>Not found</html>',{headers:{'content-type':'text/html'}});assert.equal((await call('recover',{email:user.email})).status,503)}finally{globalThis.fetch=mock}});
 await check('Recovery works with the detected endpoint when the service is enabled',()=>withEnv({NETLIFY_IDENTITY_URL:undefined,PORTAL_ORIGIN:undefined,URL:'https://portal.test'},async()=>{const mock=globalThis.fetch;try{let target='';globalThis.fetch=async(input)=>{target=String(input);return Response.json({})};const r=await call('recover',{email:user.email});assert.equal(r.status,200);assert.equal(target,'https://portal.test/.netlify/identity/recover')}finally{globalThis.fetch=mock}}));
 await check('Invitation and recovery accept a ten-character password',async()=>{for(const action of ['invite','reset'])assert.equal((await call(action,{token:'test-token',password:'BfcTest@10'})).status,200)});
 await check('A shorter password is rejected before an invitation token is consumed',async()=>{const before=calls.length;for(const action of ['invite','reset'])assert.equal((await call(action,{token:'test-token',password:'BfcTest@1'})).status,400);assert.equal(calls.length,before)});
 console.log(`${passed} Netlify authentication checks passed.`);
}finally{globalThis.fetch=realFetch}
