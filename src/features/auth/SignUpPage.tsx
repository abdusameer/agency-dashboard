import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { AuthLayout } from './AuthLayout.tsx';
import { PasswordField } from './PasswordField.tsx';
import { Button, Field, Notice, describedBy } from '../../components/ui.tsx';
import { authClient, authError, unreachable } from '../../lib/auth.ts';
import { detectTimeZone } from '../../lib/format.ts';
import type { Brand } from '../../lib/workspace.ts';
import { emailSchema, nameSchema, passwordProblem } from '../../../shared/schemas.ts';

export function JoinStaffForm({ email, token, brand }: { email: string; token: string; brand: Brand }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const errs: Record<string, string> = {};
    const n = nameSchema.safeParse(name);
    if (!n.success) errs.name = n.error.issues[0].message;
    const em = emailSchema.safeParse(email);
    if (!em.success) errs.email = em.error.issues[0].message;
    const pw = passwordProblem(password, { email });
    if (pw) errs.password = pw;
    setErrors(errs);
    setFormError(null);
    if (Object.keys(errs).length) return;
    setBusy(true);
    const extra = { timezone: detectTimeZone(), inviteToken: token };
    const { error } = await authClient.signUp.email({ name: n.data!, email: em.data!, password, ...extra } as Parameters<typeof authClient.signUp.email>[0]).catch(unreachable);
    setBusy(false);
    if (error) {
      return setFormError(authError(error));
    }
    qc.clear();
    navigate('/app', { replace: true });
  };

  return (
    <AuthLayout
      brand={brand}
      title={`Join ${brand.name}`}
      subtitle={`Set a password for ${email} to open ${brand.kind === 'app' ? 'the workspace' : 'your staff workspace'}.`}
      footer={
        <p>
          Already have an account? <Link to={`/signin?email=${encodeURIComponent(email)}&next=${encodeURIComponent('/invite/' + token)}`}>Sign in</Link>
        </p>
      }
    >
      <form className="form-grid" onSubmit={submit} noValidate>
        <Field label="Your name" htmlFor="name" error={errors.name} hint="Shown next to everything you add, so your teammates know it was you.">
          <input id="name" className="input" autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} aria-invalid={Boolean(errors.name) || undefined} aria-describedby={describedBy('name', errors.name, 'x')} maxLength={80} autoFocus />
        </Field>
        <PasswordField id="password" value={password} onChange={setPassword} autoComplete="new-password" showRules email={email} error={errors.password} />
        {formError && <Notice tone="danger">{formError}</Notice>}
        <Button type="submit" variant="primary" size="lg" loading={busy}>
          Join {brand.name}
        </Button>
      </form>
    </AuthLayout>
  );
}
