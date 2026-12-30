import { useState } from 'react';
import { Navigate, useNavigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { AuthLayout } from './AuthLayout.tsx';
import { Button, Notice } from '../../components/ui.tsx';
import { Icon } from '../../lib/icons.tsx';
import { api, errorMessage } from '../../lib/api.ts';
import { authClient } from '../../lib/auth.ts';
import { keys } from '../../lib/queries.ts';
import { tabWorkspace } from '../../lib/workspace.ts';
import { ROLE_LABEL } from '../../../shared/permissions.ts';
import type { Me } from '../../../shared/types.ts';

/** Signed in, but not yet a member of any workspace. */
export function PendingPage({ me }: { me: Me }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (!me.profile.onboarded) return <Navigate to="/onboarding" replace />;
  if (me.workspace) return <Navigate to="/app" replace />;

  const refresh = async () => {
    setBusy('refresh');
    await qc.invalidateQueries({ queryKey: keys.me });
    setBusy(null);
  };

  const accept = async (id: string) => {
    setBusy(id);
    setError(null);
    try {
      await api.post(`/me/invitations/${id}/accept`);
      tabWorkspace.set(null);
      await qc.invalidateQueries({ queryKey: keys.me });
      navigate('/app', { replace: true });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const signOut = async () => {
    await authClient.signOut();
    qc.clear();
    navigate('/');
  };

  const invites = me.pendingInvitations;
  return (
    <AuthLayout
      eyebrow="Access pending"
      title={invites.length ? 'You’ve been invited' : 'Your account is ready'}
      subtitle={
        invites.length ? (
          'Accept an invitation to open the workspace.'
        ) : (
          <>
            You’re signed in as <strong>{me.user.email}</strong>. Company data stays private until you join the workspace.
          </>
        )
      }
      footer={
        <p>
          Not you?{' '}
          <button type="button" className="link-btn" onClick={signOut}>
            Sign out
          </button>
        </p>
      }
    >
      {error && <Notice tone="danger">{error}</Notice>}
      {invites.length > 0 ? (
        <ul className="pending-invites">
          {invites.map((i) => (
            <li key={i.id}>
              <div>
                <p className="pending-org">{i.orgName}</p>
                <p className="pending-sub">
                  {ROLE_LABEL[i.role]} · invited by {i.invitedBy ?? 'an admin'}
                </p>
              </div>
              <Button variant="primary" onClick={() => void accept(i.id)} loading={busy === i.id}>
                Accept
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <div className="pending-wait">
          <p className="form-section-title">Joining as a team member?</p>
          <ol className="pending-steps">
            <li>
              <Icon name="mail" size={17} />
              <span>
                Ask an owner or admin to invite <strong>{me.user.email}</strong> from Settings → Members.
              </span>
            </li>
            <li>
              <Icon name="link" size={17} />
              <span>Open the link in the invitation email to join.</span>
            </li>
          </ol>
          <Button variant="secondary" icon="refresh" onClick={refresh} loading={busy === 'refresh'}>
            Check again
          </Button>
        </div>
      )}
    </AuthLayout>
  );
}
