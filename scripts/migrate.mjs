import {createClient} from '@libsql/client';
import {readFile,readdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
export async function migrate(db){
  await db.execute('CREATE TABLE IF NOT EXISTS portal_migrations (name TEXT PRIMARY KEY, sha256 TEXT NOT NULL, applied_at TEXT NOT NULL)');
  for(const name of (await readdir(new URL('../drizzle/',import.meta.url))).filter(n=>n.endsWith('.sql')).sort()){
    const sql=await readFile(new URL('../drizzle/'+name,import.meta.url),'utf8'),sha256=createHash('sha256').update(sql).digest('hex');
    const exists=(await db.execute({sql:'SELECT sha256 FROM portal_migrations WHERE name=?',args:[name]})).rows[0];
    if(exists){if(exists.sha256!==sha256)throw new Error('Migration changed after application: '+name);continue}
    await db.batch([...sql.split('--> statement-breakpoint').map(s=>s.trim()).filter(Boolean),{sql:'INSERT INTO portal_migrations VALUES (?,?,?)',args:[name,sha256,new Date().toISOString()]}],'write');
    console.log('Applied '+name);
  }
}
if(process.argv[1]===new URL(import.meta.url).pathname){
  if(!process.env.TURSO_DATABASE_URL)throw new Error('Set TURSO_DATABASE_URL and TURSO_AUTH_TOKEN before migrating.');
  const db=createClient({url:process.env.TURSO_DATABASE_URL,authToken:process.env.TURSO_AUTH_TOKEN});
  try{await migrate(db)}finally{db.close()}
}
