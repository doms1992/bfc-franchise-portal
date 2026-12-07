import React from 'react';
import {createRoot} from 'react-dom/client';
import LoginView from '../app/login/view';
import Portal from '../app/portal';
import PaymentPage from '../app/payment/view';
import {portalFetch} from '../lib/portal-fetch';
import '../app/globals.css';
import '../app/bfc-theme.css';
import '../app/workflows.css';

function Protected({children}:{children:React.ReactNode}){
 const [state,setState]=React.useState<'checking'|'allowed'|'failed'>('checking');
 const [error,setError]=React.useState('');
 React.useEffect(()=>{let active=true;portalFetch('/api/session',{cache:'no-store'}).then(async r=>{
  if(!active)return;
  if(r.status===401){const next=location.pathname==='/payment'?location.pathname+location.search:'/dashboard';location.replace('/login?next='+encodeURIComponent(next));return}
  if(!r.ok){const data=await r.json();throw Error(data.error||'Your account cannot access this portal.')}
  setState('allowed');
 }).catch(e=>{if(active){setError(e.message||'The portal is unavailable. Please retry.');setState('failed')}});return()=>{active=false}},[]);
 if(state==='allowed')return children;
 return <main className="payment-page"><a href="/login" className="payment-brand"><img src="/bfc-logo.webp" alt="But First, Coffee"/></a><section className="payment-page-card"><span className="eyebrow">YOUR SECURE WORKSPACE</span><h1>{state==='checking'?'Checking your access…':'Unable to open your portal'}</h1>{error&&<p role="alert" className="form-error">{error}</p>}<a className="btn primary" href="/login">Return to login</a></section></main>
}
function App(){
 const path=location.pathname.replace(/\/$/,'')||'/';
 if(path==='/dashboard')return <Protected><Portal/></Protected>;
 if(path==='/payment')return <Protected><PaymentPage/></Protected>;
 if(path==='/'||path==='/login'||path==='/index.html')return <LoginView/>;
 return <main className="payment-page"><section className="payment-page-card"><h1>Page not found</h1><p>Open your franchise portal from the login page.</p><a className="btn primary" href="/login">Open login</a></section></main>
}
createRoot(document.getElementById('root')!).render(<App/>);
