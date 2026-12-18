import { useCallback, useState } from 'react';
import { api } from './api';
import { Alert, Badge, Empty, Metric, ResourceState, SectionHead, dateLabel, tokenNumber, timeLabel, isActive, useResource } from './ui';

function Ticket({ token }) {
  const active = isActive(token);
  return <article className={'ticket card ' + (token.status === 'CALLED' ? 'called-ticket' : '')}>
    <div className="ticket-header"><div><small>{token.serviceName}</small><strong>{tokenNumber(token.number)}</strong></div><Badge status={token.status}/></div>
    {token.status === 'CALLED' && <div className="alert success">It is your turn! Please proceed to {token.counterName || 'your assigned counter'}.</div>}
    {token.status === 'SERVING' && <div className="alert info">Your service is in progress.</div>}
    {token.status === 'WAITING' && <div className="ticket-stats">
      <div><span>People ahead</span><strong>{token.peopleAhead ?? '—'}</strong></div>
      <div><span>Estimated wait</span><strong>{token.estimatedWaitingMinutes === null ? 'Unavailable' : token.estimatedWaitingMinutes + ' min'}</strong></div>
    </div>}
    <div className="ticket-footer"><span>{dateLabel(token.businessDate)}</span><span>{token.counterName || (active ? 'Counter pending' : timeLabel(token.completedAt || token.skippedAt || token.expiredAt))}</span></div>
  </article>;
}

export default function Customer({ token, user, page, revision, refresh, action, busy }) {
  const loader = useCallback(async signal => {
    const [services, mine] = await Promise.all([api('/services', { signal }), api('/queue/mine', {token, signal})]);
    return { services: services.services, ...mine };
  }, [token]);
  const resource = useResource(loader, revision);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('ALL');
  if (!resource.data) return <ResourceState resource={resource} retry={refresh}/>;
  const {services, tokens, today} = resource.data;
  const active = tokens.filter(isActive);
  const joinedToday = new Map(tokens.filter(t => t.businessDate === today).map(t => [t.serviceId, t]));
  const displayed = services.filter(s => (s.name + ' ' + s.description).toLowerCase().includes(search.trim().toLowerCase()));
  const visible = tokens.filter(t => filter === 'ALL' || (filter === 'ACTIVE' ? isActive(t) : !isActive(t)));
  return <>
    <div className="page-title"><div><p className="eyebrow">CUSTOMER WORKSPACE</p><h1>{page === 'tickets' ? 'My tokens' : 'Hello, ' + user.name.split(' ')[0] + '.'}</h1><p>{page === 'tickets' ? 'Track your active tickets and review recent visits.' : 'Join a service queue without standing in line.'}</p></div><button className="secondary" onClick={refresh}>↻ Refresh</button></div>
    <Alert>{resource.error}</Alert>
    {page === 'tickets' ? <>
      <div className="toolbar"><div className="segmented">{[['ALL','All tokens'], ['ACTIVE','Active'], ['PAST','Past']].map(([value,label]) => <button key={value} onClick={() => setFilter(value)} className={filter === value ? 'selected' : ''}>{label}</button>)}</div><small>Latest 50 tokens</small></div>
      {visible.length ? <div className="ticket-grid">{visible.map(t => <Ticket key={t.id} token={t}/>)}</div> : <div className="card"><Empty title="No tokens to show">Choose a service to receive your first digital token.</Empty></div>}
    </> : <>
      <div className="metrics"><Metric label="Available services" value={services.length}/><Metric label="Active tokens" value={active.length} accent/><Metric label="Completed visits" value={tokens.filter(t=>t.status==='COMPLETED').length} note="Recent token history"/></div>
      <section className="section">
        <SectionHead title="Your active tokens" subtitle="Queue positions update automatically."/>
        {active.length ? <div className="ticket-grid">{active.map(t => <Ticket key={t.id} token={t}/>)}</div> : <div className="card"><Empty title="You are not in a queue yet">Select an available service below to get started.</Empty></div>}
      </section>
      <section className="section">
        <SectionHead title="Available services" subtitle="One token per service per business day."><input className="search" value={search} onChange={e=>setSearch(e.target.value)} placeholder="Search services" aria-label="Search services"/></SectionHead>
        {displayed.length ? <div className="service-grid">{displayed.map(s => <article className="card service-card" key={s.id}>
          <div className="service-symbol" aria-hidden="true">{s.name.slice(0,1).toUpperCase()}</div>
          <h3>{s.name}</h3><p>{s.description || 'Get a digital queue token for this service.'}</p>
          <div className="service-meta"><span>Avg. service time</span><strong>{s.averageServiceTime} min</strong></div>
          <button className={joinedToday.has(s.id) ? 'secondary' : 'primary'} disabled={busy || joinedToday.has(s.id)} onClick={() => action(async()=> { await api('/queue/tokens', { token, method:'POST',body:{serviceId:s.id} }); }, 'Token issued successfully.')}>{joinedToday.has(s.id) ? 'Token ' + tokenNumber(joinedToday.get(s.id).number) + ' issued' : 'Get token →'}</button>
        </article>)}</div> : <div className="card"><Empty title={search ? 'No matching services' : 'No services are currently open'}>{search ? 'Try a different search.' : 'An administrator must set up a service first.'}</Empty></div>}
      </section>
    </>}
  </>;
}
