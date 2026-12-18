import { useState } from 'react';
import { api } from './api';
import { Alert, Field, Logo } from './ui';

export default function Auth({onLogin}) {
  const [register, setRegister] = useState(false);
  const [form, setForm] = useState({ name: '', email: '', password: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const change = event => setForm(prev => ({ ...prev, [event.target.name]: event.target.value }));
  async function submit(event) {
    event.preventDefault();
    setBusy(true); setError('');
    try {
      if (register) {
        await api('/auth/register', { method: 'POST', body: form });
        setRegister(false);
      }
      const result = await api('/auth/login', { method: 'POST', body: { email: form.email, password: form.password } });
      onLogin(result);
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }
  function toggle() { setRegister(!register); setError(''); setForm(prev => ({ ...prev, password: '' })); }
  return <main className="auth-layout">
    <section className="auth-story">
      <Logo/>
      <div className="auth-story-center">
        <span className="auth-kicker"><span className="dot"/> DIGITAL QUEUE MANAGEMENT</span>
        <h1>Less waiting.<br/>More time for<br/><em>what matters.</em></h1>
        <p>Get a digital token, track your place in line, and arrive when it is time to be served.</p>
        <div className="story-steps">
          <div><span>1</span><div><strong>Choose a service</strong><small>Join the queue from any device.</small></div></div>
          <div><span>2</span><div><strong>Track your place</strong><small>See live status and estimated wait.</small></div></div>
          <div><span>3</span><div><strong>Get served</strong><small>Head to your assigned counter when called.</small></div></div>
        </div>
      </div>
      <p className="auth-foot">For college offices, clinics and service centres.</p>
    </section>
    <section className="auth-form-wrap">
      <div className="auth-form">
        <div className="mobile-brand"><Logo/></div>
        <h2>{register ? 'Create your account' : 'Welcome back'}</h2>
        <p>{register ? 'Register as a customer to start using digital tokens.' : 'Sign in to access your QueueLess workspace.'}</p>
        <Alert>{error}</Alert>
        <form onSubmit={submit}>
          {register && <Field label="Full name"><input name="name" value={form.name} onChange={change} minLength={2} maxLength={100} autoComplete="name" placeholder="Your name" required/></Field>}
          <Field label="Email address"><input name="email" type="email" value={form.email} onChange={change} autoComplete="email" placeholder="you@example.com" required/></Field>
          <Field label="Password"><input name="password" type="password" value={form.password} onChange={change} autoComplete={register ? 'new-password' : 'current-password'} minLength={8} maxLength={72} placeholder="At least 8 characters" required/></Field>
          <button className="primary auth-submit" disabled={busy}>{busy ? 'Please wait…' : register ? 'Create account' : 'Sign in'} <span aria-hidden="true">→</span></button>
        </form>
        <div className="auth-switch">{register ? 'Already have an account?' : 'New to QueueLess?'} <button type="button" onClick={toggle} disabled={busy}>{register ? 'Sign in' : 'Create an account'}</button></div>
        <div className="auth-note">Staff and administrator accounts are created by an authorized administrator.</div>
      </div>
    </section>
  </main>;
}
