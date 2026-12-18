import { cloneElement, useEffect, useId, useState } from 'react';

const STATUS = {
  WAITING: ['Waiting', 'amber'], CALLED: ['Called', 'blue'], SERVING: ['In service', 'purple'],
  COMPLETED: ['Completed', 'green'], SKIPPED: ['Skipped', 'muted'], EXPIRED: ['Expired', 'muted'],
};

export const isActive = token => ['WAITING', 'CALLED', 'SERVING'].includes(token.status);
export const tokenNumber = number => '#' + String(number).padStart(3, '0');
export const dateLabel = date => date ? new Date(date + 'T12:00:00').toLocaleDateString('en-IN', { day:'numeric', month:'short', year:'numeric' }) : '—';
export const timeLabel = value => value ? new Date(value).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }) : '—';

export function Badge({status, active}) {
  const [label, color] = status ? STATUS[status] || [status, 'muted'] : active ? ['Active', 'green'] : ['Inactive', 'muted'];
  return <span className={'badge ' + color}><span className="dot"/>{label}</span>;
}
export function Logo() {
  return <div className="brand"><span className="brand-mark" aria-hidden="true"><i/><i/><i/></span><span>Queue<span className="brand-accent">Less</span></span></div>;
}
export function Alert({children, type='error'}) {
  return children ? <div className={'alert ' + type} role={type === 'error' ? 'alert' : 'status'}>{children}</div> : null;
}
export function Empty({title, children}) {
  return <div className="empty"><span className="empty-icon" aria-hidden="true">≡</span><strong>{title}</strong>{children && <p>{children}</p>}</div>;
}
export function Metric({label, value, note, accent}) {
  return <div className={'metric card ' + (accent ? 'metric-accent' : '')}><span>{label}</span><strong>{value}</strong>{note && <small>{note}</small>}</div>;
}
export function SectionHead({title, subtitle, children}) {
  return <div className="section-head"><div><h2>{title}</h2>{subtitle && <p>{subtitle}</p>}</div>{children}</div>;
}
export function Field({label, children}) {
  const id = useId();
  return <div className="field"><label htmlFor={id}>{label}</label>{cloneElement(children, { id })}</div>;
}
export function useResource(loader, revision) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    const controller = new AbortController();
    let alive = true;
    setLoading(true);
    loader(controller.signal).then(value => {
      if (alive) { setData(value); setError(''); }
    }).catch(err => {
      if (alive && err.name !== 'AbortError') setError(err.message);
    }).finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; controller.abort(); };
  }, [loader, revision]);
  return { data, error, loading };
}
export function ResourceState({resource, retry}) {
  if (!resource.data && resource.loading) return <div className="card empty" role="status">Loading your workspace…</div>;
  if (!resource.data && resource.error) return <div className="card empty"><Alert>{resource.error}</Alert><button className="secondary" onClick={retry}>Try again</button></div>;
  return null;
}
