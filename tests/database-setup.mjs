import {build} from 'esbuild';
import {mkdir} from 'node:fs/promises';
import assert from 'node:assert/strict';
import {createClient} from '@libsql/client';
import {createClient as webClient,LibsqlError} from '@libsql/client/web';
import {migrate} from '../scripts/migrate.mjs';

const out=new URL('../.test-runtime/database-setup/',import.meta.url);await mkdir(out,{recursive:true});
await build({stdin:{contents:`export * from './lib/netlify-db'; export {PortalDatabaseError,explainDatabaseError} from './lib/database-errors'; export {error} from './lib/server'; export {default as handler} from './netlify/functions/api';`,resolveDir:process.cwd()},bundle:true,platform:'node',format:'esm',packages:'external',define:{'process.env.NODE_ENV':'"production"'},outfile:new URL('setup.mjs',out).pathname});
const {database,PortalDatabase,PortalDatabaseError,explainDatabaseError,error,handler}=await import(new URL('setup.mjs',out));
let checks=0;const check=async(name,fn)=>{await fn();checks++;console.log('PASS '+name)};
const before={url:process.env.TURSO_DATABASE_URL,token:process.env.TURSO_AUTH_TOKEN,origin:process.env.PORTAL_ORIGIN};
const secret='synthetic-private-token-for-test';
const failureCode=fn=>assert.throws(fn,e=>e instanceof PortalDatabaseError&&e.status===503);
try{
  delete process.env.TURSO_DATABASE_URL;delete process.env.TURSO_AUTH_TOKEN;
  await check('Anonymous requests cannot inspect database setup',async()=>{
    const r=await handler(new Request('https://portal.test/api/session'));assert.equal(r.status,401);assert.doesNotMatch(await r.text(),/TURSO|DB_URL|database/i);
  });
  await check('Missing URL names the required Functions-scoped configuration',async()=>{
    assert.throws(database,e=>e.code==='DB_URL_MISSING'&&/Functions scope/.test(e.message));
  });
  await check('Production rejects local files, insecure URLs and malformed URLs',async()=>{
    for(const url of ['file:private.db','http://database.test','libsql://','libsql://db.test?tls=0','libsql://user:password@db.test']){process.env.TURSO_DATABASE_URL=url;failureCode(database)}
  });
  await check('Netlify and custom website addresses are rejected before any database request',async()=>{
    process.env.PORTAL_ORIGIN='https://portal.example.test';
    for(const url of ['libsql://bfc-franchisportal.netlify.app','https://bfc-franchisportal.netlify.app','libsql://portal.example.test']){
      process.env.TURSO_DATABASE_URL=url;assert.throws(database,e=>e.code==='DB_URL_IS_WEBSITE');
    }
  });
  await check('A valid remote URL with no token has separate setup guidance',async()=>{
    process.env.TURSO_DATABASE_URL='libsql://synthetic-db-org.turso.io';process.env.TURSO_AUTH_TOKEN='  ';
    assert.throws(database,e=>e.code==='DB_TOKEN_MISSING'&&/TURSO_AUTH_TOKEN/.test(e.message));
  });
  await check('Provider HTTP authentication failures have safe credential guidance',async()=>{
    for(const status of [401,403]){
      const client=webClient({url:'https://database.test',authToken:secret,fetch:async()=>new Response('secret provider detail '+secret,{status,headers:{'content-type':'text/plain'}})});
      try{await assert.rejects(new PortalDatabase(client).prepare('SELECT 1').first(),e=>e.code==='DB_TOKEN_REJECTED'&&!e.message.includes(secret))}finally{client.close()}
    }
  });
  await check('Provider connection failures identify database availability without leaking details',async()=>{
    for(const response of [()=>new Response('<html>private origin</html>',{status:404,headers:{'content-type':'text/html'}}),()=>{throw new TypeError('fetch failed '+secret)}]){
      const client=webClient({url:'https://database.test',authToken:secret,fetch:async()=>response()});
      try{await assert.rejects(new PortalDatabase(client).prepare('SELECT 1').first(),e=>e.code==='DB_UNAVAILABLE'&&!e.message.includes(secret))}finally{client.close()}
    }
  });
  const client=createClient({url:':memory:'});const db=new PortalDatabase(client);
  try{
    await check('An empty database gives migration instructions',async()=>{
      await assert.rejects(db.prepare('SELECT value FROM settings WHERE key=?').bind('owner_user_id').first(),e=>e.code==='DB_SCHEMA_MISSING'&&/migration script/.test(e.message));
    });
    await check('Partial schemas give migration instructions for reads and writes',async()=>{
      await client.execute('CREATE TABLE incomplete (id TEXT)');
      await assert.rejects(db.prepare('SELECT private_column FROM incomplete').all(),e=>e.code==='DB_SCHEMA_MISSING');
      await assert.rejects(db.prepare('INSERT INTO incomplete (private_column) VALUES (?)').bind('private value').run(),e=>e.code==='DB_SCHEMA_MISSING');
    });
    await check('All nine migrations restore normal database reads and atomic batches',async()=>{
      await migrate(client);const batches=await db.batch([db.prepare('INSERT INTO settings (key,value) VALUES (?,?)').bind('setup-check','ready'),db.prepare('SELECT value FROM settings WHERE key=?').bind('setup-check')]);
      assert.equal(batches[1].results[0].value,'ready');assert.equal((await db.prepare('SELECT count(*) AS n FROM portal_migrations').first()).n,9);
    });
    await check('Financial constraint errors retain existing conflict handling and rollback',async()=>{
      await assert.rejects(db.batch([db.prepare('INSERT INTO settings (key,value) VALUES (?,?)').bind('must-rollback','yes'),db.prepare('INSERT INTO settings (key,value) VALUES (?,?)').bind('setup-check','duplicate')]),e=>!(e instanceof PortalDatabaseError)&&/UNIQUE constraint/.test(e.message));
      assert.equal(await db.prepare('SELECT * FROM settings WHERE key=?').bind('must-rollback').first(),null);
    });
  }finally{client.close()}
  await check('Setup responses and server logs contain only safe static guidance and codes',async()=>{
    const logs=[],original=console.error;console.error=(...args)=>logs.push(args);
    try{
      const internal=new LibsqlError('no such table: private_branch_'+secret,'SQLITE_ERROR');
      const r=error(explainDatabaseError(internal));assert.equal(r.status,503);assert.equal(r.headers.get('cache-control'),'no-store');
      const body=await r.json();assert.equal(body.code,'DB_SCHEMA_MISSING');assert.doesNotMatch(JSON.stringify({body,logs}),new RegExp(secret+'|private_branch|SELECT'));
    }finally{console.error=original}
  });
  await check('Unknown application errors remain generic and database busy errors are retryable',async()=>{
    const unknown=new Error('private unknown '+secret);assert.equal(explainDatabaseError(unknown),unknown);
    const logs=[],original=console.error;console.error=(...args)=>logs.push(args);
    try{const r=error(unknown);assert.equal(r.status,500);assert.doesNotMatch(JSON.stringify({body:await r.json(),logs}),new RegExp(secret))}finally{console.error=original}
    assert.equal(explainDatabaseError(new LibsqlError('locked','SQLITE_BUSY')).code,'DB_BUSY');
  });
}finally{
  for(const [key,value] of [['TURSO_DATABASE_URL',before.url],['TURSO_AUTH_TOKEN',before.token],['PORTAL_ORIGIN',before.origin]]){if(value===undefined)delete process.env[key];else process.env[key]=value}
}
console.log(`${checks} database setup, migration, privacy and transaction checks passed.`);
