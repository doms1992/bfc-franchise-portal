import * as workspace from '../../app/api/workspace/route';
import * as session from '../../app/api/session/route';
import * as action from '../../app/api/action/route';
import * as learning from '../../app/api/learning/route';
import * as salesImport from '../../app/api/sales-import/route';
import * as salesApproval from '../../app/api/sales-approval/route';
import * as payment from '../../app/api/payment/route';
import * as soa from '../../app/api/soa/route';
import * as files from '../../app/api/files/route';
import * as file from '../../app/api/files/[id]/route';
import * as dispatchQueue from '../../app/api/dispatch-queue/route';
import * as handoff from '../../app/api/handoff/route';
import * as branches from '../../app/api/branches/route';
import * as permissions from '../../app/api/permissions/route';
import * as catalog from '../../app/api/catalog/route';
import {handleAuth} from '../../lib/netlify-auth';
import {error,json} from '../../lib/server';
const routes:Record<string,any>={workspace,session,action,learning,'sales-import':salesImport,'sales-approval':salesApproval,payment,soa,files,'dispatch-queue':dispatchQueue,handoff,branches,permissions,catalog};
/** Native Netlify Function; every route retains its original server authorization. */
export default async function handler(req:Request):Promise<Response>{
 try{
  const path=new URL(req.url).pathname.replace(/^\/\.netlify\/functions\/api(?=\/|$)/,'/api');
  if(!path.startsWith('/api/'))return json({error:'API route not found.'},404);
  const parts=path.slice(5).split('/').filter(Boolean);
  if(parts[0]==='auth'){
   if(req.method!=='POST')return methodNotAllowed(['POST']);
   if(parts.length!==2)return json({error:'Authentication route not found.'},404);
   return handleAuth(req,parts[1]);
  }
  const route=parts[0]==='files'&&parts.length===2?file:parts.length===1?routes[parts[0]]:null;
  if(!route)return json({error:'API route not found.'},404);
  const allowed=['GET','POST','PUT','PATCH','DELETE'].filter(method=>typeof route[method]==='function');
  if(!allowed.includes(req.method))return methodNotAllowed(allowed);
  return await route[req.method](req,{params:Promise.resolve({id:decodeURIComponent(parts[1]||'')})});
 }catch(e){return error(e)}
}
function methodNotAllowed(methods:string[]){const res=json({error:'Method not allowed.'},405);res.headers.set('Allow',methods.join(', '));return res}
