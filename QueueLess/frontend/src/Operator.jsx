import { useCallback, useState } from 'react';
import { api } from './api';
import { Alert, Badge, Empty, Field, Metric, ResourceState, SectionHead, dateLabel, tokenNumber, timeLabel, useResource } from './ui';

function CounterCard({ counter, service, current, waiting, token, role, action, busy }) {
  const root = '/queue/counters/' + counter.id;
  const call = () => action(() => api(root + '/call-next', { token, method:'POST', body:{} }), 'Next token called.');
  const transition = status => action(() => api(root + '/tokens/' + current.id + '/status', {token,method:'PATCH',body:{status}}), status === 'SERVING' ? 'Service started.' : status === 'COMPLETED' ? 'Token completed.' : 'Token skipped.');
  const [recover, setRecover] = useState(false);
  const [reason, setReason] = useState('');
  return <article className="card counter-card">
    <div className="counter-head"><div><h3>{counter.name}</h3><p>{service?.name || 'Unknown service'}</p></div><Badge active={counter.isActive}/></div>
    <div className="counter-current">
      <span>{current ? 'CURRENT TOKEN' : 'COUNTER STATUS'}</span>
      <strong>{current ? tokenNumber(current.number) : counter.isActive ? 'Ready' : 'Closed'}</strong>
      {current ? <Badge status={current.status}/> : <small>{waiting} waiting {waiting === 1 ? 'token' : 'tokens'}</small>}
    </div>
    {current?.status === 'CALLED' ? <div className="button-row"><button disabled={busy} className="primary" onClick={()=>transition('SERVING')}>Start service</button><button disabled={busy} className="secondary" onClick={()=>transition('SKIPPED')}>Skip</button></div> :
      current?.status === 'SERVING' ? <><button className="primary" disabled={busy} onClick={()=>transition('COMPLETED')}>Complete service</button>{role === 'STAFF' && <button className="text-button danger-text" onClick={()=>setRecover(!recover)}>Recover abandoned token</button>}{recover && role === 'STAFF' && <form className="recovery" onSubmit={async e=>{e.preventDefault(); const ok=await action(()=>api(root+'/tokens/'+current.id+'/recover',{token,method:'POST',body:{reason}}),'Token recovered.'); if(ok){setRecover(false);setReason('');}}}><Field label="Recovery reason"><textarea required maxLength={500} value={reason} onChange={e=>setReason(e.target.value)}/></Field><button className="danger" disabled={busy || !reason.trim()}>Confirm recovery</button></form>}</> :
      <button className="primary" disabled={busy || !counter.isActive || !waiting || !!counter.currentToken} onClick={call}>Call next token →</button>}
  </article>;
}

function Overview({ data, token, role, action, busy }) {
  const [serviceFilter, setServiceFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const { services, counters, tokens, today } = data;
  const serviceById = new Map(services.map(s=>[s.id,s]));
  const counterById = new Map(counters.map(c=>[c.id,c]));
  const tokenById = new Map(tokens.map(t=>[t.id,t]));
  const waiting = tokens.filter(t=>t.status==='WAITING');
  const filterTokens = tokens.filter(t=>(serviceFilter==='ALL'||t.serviceId===serviceFilter)&&(statusFilter==='ALL'||statusFilter===t.status));
  return <>
    <div className="metrics operator-metrics">
      <Metric label="Waiting" value={waiting.length} accent/>
      <Metric label="Being served" value={tokens.filter(t=>['CALLED','SERVING'].includes(t.status)).length}/>
      <Metric label="Completed today" value={tokens.filter(t=>t.status==='COMPLETED'&&t.businessDate===today).length}/>
      <Metric label="Active counters" value={counters.filter(c=>c.isActive).length}/>
    </div>
    <section className="section"><SectionHead title="Counter operations" subtitle="Call the next waiting token, start service, and mark completion."/>
      {counters.length ? <div className="counter-grid">{counters.map(c=><CounterCard key={c.id} counter={c} service={serviceById.get(c.service)} current={tokenById.get(c.currentToken)} waiting={waiting.filter(t=>t.serviceId===c.service).length} token={token} role={role} action={action} busy={busy}/>)}</div> : <div className="card"><Empty title="No counters configured">Create counters in the administrator workspace.</Empty></div>}
    </section>
    <section className="section"><SectionHead title="Queue activity" subtitle={'Business date: '+dateLabel(today)}/>
      <div className="card table-card">
        <div className="table-toolbar"><select aria-label="Filter by service" value={serviceFilter} onChange={e=>setServiceFilter(e.target.value)}><option value="ALL">All services</option>{services.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}</select>
          <select aria-label="Filter by token status" value={statusFilter} onChange={e=>setStatusFilter(e.target.value)}><option value="ALL">All statuses</option>{['WAITING','CALLED','SERVING','COMPLETED','SKIPPED','EXPIRED'].map(s=><option key={s} value={s}>{s[0]+s.slice(1).toLowerCase()}</option>)}</select></div>
        {filterTokens.length ? <div className="table-scroll"><table><thead><tr><th>Token</th><th>Service</th><th>Date</th><th>Status</th><th>Counter</th><th>Issued</th></tr></thead><tbody>{filterTokens.map(t=><tr key={t.id}><td><strong>{tokenNumber(t.number)}</strong></td><td>{serviceById.get(t.serviceId)?.name||'—'}</td><td>{dateLabel(t.businessDate)}</td><td><Badge status={t.status}/></td><td>{counterById.get(t.counterId)?.name||'—'}</td><td>{timeLabel(t.createdAt)}</td></tr>)}</tbody></table></div> : <Empty title="No matching tokens">Queue activity will appear here as customers join.</Empty>}
      </div>
    </section>
  </>;
}

function Services({ data, token, action, busy }) {
  const blank = {name:'',description:'',averageServiceTime:5};
  const [form, setForm] = useState(blank);
  const [editing, setEditing] = useState(null);
  const reset = ()=>{setEditing(null);setForm(blank);};
  const change = e=>setForm(v=>({...v,[e.target.name]:e.target.value}));
  async function submit(e) {
    e.preventDefault();
    const ok = await action(()=>api('/services'+(editing?'/'+editing:''),{token,method:editing?'PATCH':'POST',body:{...form,averageServiceTime:Number(form.averageServiceTime)}}),editing?'Service updated.':'Service created.');
    if(ok) reset();
  }
  return <div className="manage-grid"><section className="card form-card"><h2>{editing?'Edit service':'Add a service'}</h2><p>Configure an available service and its average duration.</p>
    <form onSubmit={submit}>
      <Field label="Service name"><input name="name" value={form.name} onChange={change} required minLength={2} maxLength={100} placeholder="e.g. Student administration"/></Field>
      <Field label="Description"><textarea name="description" value={form.description} onChange={change} maxLength={1000} placeholder="What does this service provide?" rows={3}/></Field>
      <Field label="Average service duration (minutes)"><input name="averageServiceTime" value={form.averageServiceTime} onChange={change} type="number" min="0.1" step="0.1" required/></Field>
      <div className="button-row"><button className="primary" disabled={busy}>{editing?'Save changes':'Create service'}</button>{editing&&<button type="button" className="secondary" onClick={reset}>Cancel</button>}</div>
    </form></section>
    <section className="card table-card"><SectionHead title="All services" subtitle={data.services.length+' configured'}/>
      {data.services.length ? <div className="table-scroll"><table><thead><tr><th>Service</th><th>Avg. time</th><th>Status</th><th>Actions</th></tr></thead><tbody>{data.services.map(s=><tr key={s.id}><td><strong>{s.name}</strong><small className="table-description">{s.description}</small></td><td>{s.averageServiceTime} min</td><td><Badge active={s.isActive}/></td><td><div className="table-actions"><button className="secondary small" onClick={()=>{setEditing(s.id);setForm({name:s.name,description:s.description||'',averageServiceTime:s.averageServiceTime});}}>Edit</button><button className="secondary small" disabled={busy} onClick={()=>action(()=>api('/services/'+s.id,{token,method:'PATCH',body:{isActive:!s.isActive}}),s.isActive?'Service deactivated. Existing tokens are retained.':'Service activated.')}>{s.isActive?'Disable':'Enable'}</button></div></td></tr>)}</tbody></table></div> : <Empty title="No services yet">Use the form to add your first service.</Empty>}
    </section></div>;
}

function Counters({ data, token, action, busy }) {
  const [form, setForm] = useState({name:'',service:''});
  const [editing, setEditing] = useState(null);
  const serviceById = new Map(data.services.map(s=>[s.id,s]));
  const selected = data.counters.find(c=>c.id===editing);
  const available = data.services.filter(s=>s.isActive || s.id===selected?.service);
  const reset=()=>{setForm({name:'',service:''});setEditing(null);};
  async function submit(e) {
    e.preventDefault();
    const ok=await action(()=>api('/counters'+(editing?'/'+editing:''), {token,method:editing?'PATCH':'POST',body:form}),editing?'Counter updated.':'Counter created.');
    if(ok) reset();
  }
  return <div className="manage-grid"><section className="card form-card"><h2>{editing?'Edit counter':'Add a counter'}</h2><p>Assign a counter to an existing service.</p>
    <form onSubmit={submit}><Field label="Counter name"><input value={form.name} onChange={e=>setForm(v=>({...v,name:e.target.value}))} minLength={2} maxLength={100} required placeholder="e.g. Counter 1"/></Field>
      <Field label="Service"><select value={form.service} onChange={e=>setForm(v=>({...v,service:e.target.value}))} required disabled={!!selected?.currentToken}><option value="">Select a service</option>{available.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}</select></Field>
      {!available.length&&<Alert type="info">Create or activate a service first.</Alert>}
      <div className="button-row"><button className="primary" disabled={busy||!available.length}>{editing?'Save changes':'Create counter'}</button>{editing&&<button type="button" className="secondary" onClick={reset}>Cancel</button>}</div>
    </form></section>
    <section className="card table-card"><SectionHead title="All counters" subtitle={data.counters.length+' configured'}/>
      {data.counters.length ? <div className="table-scroll"><table><thead><tr><th>Counter</th><th>Service</th><th>Status</th><th>Actions</th></tr></thead><tbody>{data.counters.map(c=><tr key={c.id}><td><strong>{c.name}</strong>{c.currentToken&&<small className="table-description">Busy</small>}</td><td>{serviceById.get(c.service)?.name||'—'}</td><td><Badge active={c.isActive}/></td><td><div className="table-actions">
        <button className="secondary small" onClick={()=>{setEditing(c.id);setForm({name:c.name,service:c.service});}}>Edit</button>
        <button className="secondary small" disabled={busy||!!c.currentToken} onClick={()=>action(()=>api('/counters/'+c.id,{token,method:'PATCH',body:{isActive:!c.isActive}}),'Counter status updated.')}>{c.isActive?'Disable':'Enable'}</button>
        <button className="secondary small danger-text" disabled={busy||!!c.currentToken} onClick={()=>{if(window.confirm('Delete '+c.name+'?'))action(()=>api('/counters/'+c.id,{token,method:'DELETE'}),'Counter deleted.');}}>Delete</button></div></td></tr>)}</tbody></table></div> : <Empty title="No counters yet">Create a service and assign a counter to it.</Empty>}
    </section></div>;
}

function Staff({ token, revision, refresh, action, busy }) {
  const loader=useCallback(signal=>api('/users/staff',{token,signal}),[token]);
  const resource=useResource(loader,revision);
  const [form,setForm]=useState({name:'',email:'',password:''});
  const change=e=>setForm(v=>({...v,[e.target.name]:e.target.value}));
  async function submit(e){e.preventDefault();const ok=await action(()=>api('/users/staff',{token,method:'POST',body:form}),'Staff account created.');if(ok)setForm({name:'',email:'',password:''});}
  return <div className="manage-grid"><section className="card form-card"><h2>Create staff account</h2><p>Staff can call, serve, complete, skip and recover queue tokens.</p><form onSubmit={submit}>
    <Field label="Full name"><input name="name" value={form.name} onChange={change} minLength={2} maxLength={100} required/></Field>
    <Field label="Email"><input name="email" value={form.email} onChange={change} type="email" required/></Field>
    <Field label="Initial password"><input name="password" value={form.password} onChange={change} type="password" minLength={8} maxLength={72} required/></Field>
    <button className="primary" disabled={busy}>Create staff account</button></form></section><section className="card table-card"><SectionHead title="Staff members"/><ResourceState resource={resource} retry={refresh}/>{resource.data&&(resource.data.staff.length?<div className="table-scroll"><table><thead><tr><th>Name</th><th>Email</th><th>Role</th></tr></thead><tbody>{resource.data.staff.map(s=><tr key={s.id}><td>{s.name}</td><td>{s.email}</td><td>{s.role}</td></tr>)}</tbody></table></div>:<Empty title="No staff accounts yet">Create an account using the form.</Empty>)}</section></div>;
}

export default function Operator({token,user,page,revision,refresh,action,busy}) {
  const loader=useCallback(signal=>api('/queue/overview',{token,signal}),[token]);
  const resource=useResource(loader,revision);
  const headings={overview:['Queue overview','Monitor service activity and operate your counters.'],services:['Services','Manage available services and estimated service durations.'],counters:['Counters','Set up and manage service counters.'],staff:['Staff accounts','Create accounts for authorized queue operators.']};
  const [heading, subtitle]=headings[page]||headings.overview;
  return <>
    <div className="page-title"><div><p className="eyebrow">{user.role==='ADMIN'?'ADMINISTRATOR':'STAFF'} WORKSPACE</p><h1>{heading}</h1><p>{subtitle}</p></div><button className="secondary" onClick={refresh}>↻ Refresh</button></div>
    <Alert>{resource.data?resource.error:''}</Alert>
    {page==='staff'?<Staff token={token} revision={revision} refresh={refresh} action={action} busy={busy}/>:!resource.data?<ResourceState resource={resource} retry={refresh}/>:page==='services'?<Services data={resource.data} token={token} action={action} busy={busy}/>:page==='counters'?<Counters data={resource.data} token={token} action={action} busy={busy}/>:<Overview data={resource.data} token={token} role={user.role} action={action} busy={busy}/>}
  </>;
}
