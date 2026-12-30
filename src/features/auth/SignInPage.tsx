import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { AuthLayout } from './AuthLayout.tsx';
import { PasswordField } from './PasswordField.tsx';
import { Button, Field, Notice } from '../../components/ui.tsx';
import { authClient, authError, unreachable } from '../../lib/auth.ts';
import { fetchMe, keys } from '../../lib/queries.ts';
import { brand as lastBrand, tabWorkspace } from '../../lib/workspace.ts';
import { api, errorMessage } from '../../lib/api.ts';

export const safeNext = (next: string | null, fallback = '/app') => (next && next.startsWith('/') && !next.startsWith('//') ? next : fallback);

export function SignInPage() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [email, setEmail] = useState(params.get('email') ?? '');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const next = safeNext(params.get('next'));
  const brand = lastBrand();

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!email.trim() || !password) return setError('Enter your email and password.');
    setBusy(true);
    const invitation = /^\/invite\/([A-Za-z0-9_-]{43})$/.exec(next);
    const { error: err } = await authClient.signIn.email({ email: email.trim(), password }, invitation ? { headers: { 'X-Lumera-Invitation': invitation[1] } } : undefined).catch(unreachable);
    setBusy(false);
    if (err) return setError(authError(err));
    if (invitation) {
      try {
        await api.post(`/invites/${invitation[1]}/accept`);
        // Open the workspace they just joined, not the one this tab last showed.
        tabWorkspace.set(null);
      } catch (err) {
        qc.clear();
        return setError(errorMessage(err));
      }
    }
    qc.clear();
    await qc.prefetchQuery({ queryKey: keys.me, queryFn: fetchMe }).catch(() => {});
    navigate(invitation ? '/app' : next, { replace: true });
  };

  return (
    <AuthLayout
      title={brand.kind === 'app' ? 'Sign in' : 'Staff sign in'}
      subtitle={`Sign in to the ${brand.name} workspace.`}
      footer={
        <p>
          {brand.kind === 'app' ? 'New here? Open the invitation sent to your email.' : 'New staff? Open the invitation emailed by a Lumera owner or admin.'}
        </p>
      }
    >
      {params.get('expired') && <Notice tone="info">Your session ended. Sign in again to continue where you left off.</Notice>}
      {params.get('reset') && <Notice tone="success">Your password was changed. Sign in with the new one.</Notice>}
      <form className="form-grid" onSubmit={submit} noValidate>
        <Field label="Email" htmlFor="email">
          <input id="email" className="input" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus />
        </Field>
        <PasswordField id="password" value={password} onChange={setPassword} autoComplete="current-password" />
        <div className="auth-row">
          <Link to={`/forgot-password${email ? `?email=${encodeURIComponent(email)}` : ''}`} className="link-sm">
            Forgot password?
          </Link>
        </div>
        {error && (
          <Notice tone="danger">
            <span>{error}</span>
          </Notice>
        )}
        <Button type="submit" variant="primary" size="lg" loading={busy}>
          Sign in
        </Button>
      </form>
    </AuthLayout>
  );
}
