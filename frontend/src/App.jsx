import { useCallback, useEffect, useState } from 'react';
import { io } from 'socket.io-client';
import { api, API_BASE } from './api';
import Auth from './Auth';
import Customer from './Customer';
import Operator from './Operator';
import { Alert, Logo } from './ui';
import './App.css';

const STORAGE_KEY='queueless-session';
const NAV = {
  CUSTOMER: [['overview','⌂','Find a service'],['tickets','▤','My tokens']],
  STAFF: [['overview','⌂','Queue overview']],
  ADMIN: [['overview','⌂','Queue overview'],['services','▦','Services'],['counters','▣','Counters'],['staff','♙','Staff accounts']],
};

function Workspace({ token,user,onLogout }) {
  const [page,setPage]=useState('overview');
  const [revision,setRevision]=useState(0);
  const [live,setLive]=useState(false);
  const [busy,setBusy]=useState(false);
  const [notice,setNotice]=useState(null);
  const refresh=useCallback(()=>setRevision(v=>v+1),[]);
  useEffect(()=>{
    const socket=io(API_BASE||window.location.origin,{auth:{token}});
    const connected=()=>{setLive(true);refresh();};
    const disconnected=()=>setLive(false);
    socket.on('connect',connected);socket.on('disconnect',disconnected);socket.on('connect_error',disconnected);
    socket.on('queue:changed',refresh);
    // Polling also catches missed events, expiry and changes during reconnection.
    const timer=setInterval(refresh,20000);
    window.addEventListener('focus',refresh);
    return ()=>{socket.disconnect();clearInterval(timer);window.removeEventListener('focus',refresh);};
  },[refresh,token]);
  useEffect(()=>{if(notice){const timer=setTimeout(()=>setNotice(null),6000);return()=>clearTimeout(timer);}},[notice]);
  async function action(operation,message) {
    if(busy)return false;
    setBusy(true);setNotice(null);
    try{await operation();setNotice({message,type:'success'});refresh();return true;}
    catch(error){setNotice({message:error.message,type:'error'});refresh();return false;}
    finally{setBusy(false);}
  }
  return <div className="workspace">
    <aside className="sidebar"><Logo/><div className="nav-label">WORKSPACE</div><nav aria-label="Workspace">
      {(NAV[user.role]||[]).map(([id,icon,label])=><button key={id} className={'nav-item '+(page===id?'active':'')} onClick={()=>{setPage(id);setNotice(null);}} aria-current={page===id?'page':undefined}><span aria-hidden="true">{icon}</span>{label}</button>)}
    </nav><div className="sidebar-bottom"><div className="connection"><span className={'connection-dot '+(live?'connected':'')}/><div><strong>{live?'Live updates active':'Polling mode'}</strong><small>{live?'Connected in real time':'Refresh every 20 seconds'}</small></div></div>
      <div className="sidebar-user"><span className="avatar">{user.name.slice(0,1).toUpperCase()}</span><div><strong>{user.name}</strong><small>{user.role.toLowerCase()}</small></div><button onClick={onLogout} title="Sign out" aria-label="Sign out">↗</button></div>
    </div></aside>
    <div className="main-wrap"><header className="topbar"><span>QueueLess <span className="breadcrumb-separator">/</span> {(NAV[user.role]||[]).find(n=>n[0]===page)?.[2]}</span><span className="top-status"><span className={'connection-dot '+(live?'connected':'')}/>{live?'Live':'Refreshing periodically'}</span></header>
      <main className="content" id="main-content">{notice&&<div className="toast"><Alert type={notice.type}>{notice.message}<button className="dismiss" onClick={()=>setNotice(null)} aria-label="Dismiss">×</button></Alert></div>}{user.role==='CUSTOMER'?<Customer {...{token,user,page,revision,refresh,action,busy}}/>:<Operator {...{token,user,page,revision,refresh,action,busy}}/>}</main>
      <footer className="workspace-footer">QueueLess · Smart Queue Management System</footer>
    </div>
  </div>;
}

export default function App() {
  const [token,setToken]=useState(()=>sessionStorage.getItem(STORAGE_KEY)||'');
  const [user,setUser]=useState(null);
  const [loading,setLoading]=useState(Boolean(token));
  const [error,setError]=useState('');
  const logout=useCallback(()=>{sessionStorage.removeItem(STORAGE_KEY);setToken('');setUser(null);setLoading(false);setError('');},[]);
  useEffect(()=>{window.addEventListener('ql-session-expired',logout);return()=>window.removeEventListener('ql-session-expired',logout);},[logout]);
  useEffect(()=>{
    if(!token){setLoading(false);return;}
    const controller=new AbortController();
    let alive=true;
    api('/auth/me',{token,signal:controller.signal}).then(({user})=>{if(alive){setUser(user);setError('');}}).catch(e=>{if(alive&&e.name!=='AbortError')setError(e.message);}).finally(()=>{if(alive)setLoading(false);});
    return()=>{alive=false;controller.abort();};
  },[token]);
  const onLogin=({token,user})=>{sessionStorage.setItem(STORAGE_KEY,token);setToken(token);setUser(user);setError('');};
  if(loading&&!user)return <main className="loading-page"><Logo/><p>Restoring your session…</p></main>;
  if(token&&!user&&error)return <main className="loading-page"><Logo/><Alert>{error}</Alert><button className="secondary" onClick={logout}>Return to sign in</button></main>;
  if(!token||!user)return <Auth onLogin={onLogin}/>;
  return <Workspace key={user.id} token={token} user={user} onLogout={logout}/>;
}
