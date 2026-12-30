import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { JoinStaffForm } from './SignUpPage.tsx';
import { AuthLayout } from './AuthLayout.tsx';
import { Button, Notice, Skeleton } from '../../components/ui.tsx';
import { api, errorMessage } from '../../lib/api.ts';
import { authClient } from '../../lib/auth.ts';
import { fetchMe, keys } from '../../lib/queries.ts';
import { tabWorkspace } from '../../lib/workspace.ts';
import { ROLE_LABEL, ROLE_SUMMARY } from '../../../shared/permissions.ts';
import type { InviteLookup } from '../../../shared/types.ts';

export function InvitePage() {
  const { token = '' } = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const invite = useQuery({ queryKey: ['invite', token], queryFn: () => api.get<InviteLookup>(`/invites/${token}`), retry: false });
  const me = useQuery({ queryKey: keys.me, queryFn: fetchMe, retry: false });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const accept = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.post(`/invites/${token}/accept`);
      // Open the workspace they just joined, not the one this tab last showed.
      tabWorkspace.set(null);
      await qc.invalidateQueries({ queryKey: keys.me });
      navigate(me.data?.profile.onboarded ? '/app' : '/onboarding', { replace: true });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  // Sign the other account out and stay here: a new teammate then sees the
  // join form, and someone who already has an account can sign in from it.
  const switchAccount = async () => {
    await authClient.signOut();
    qc.removeQueries({ queryKey: keys.me });
    await me.refetch();
  };

  if (invite.isPending || me.isPending)
    return (
      <AuthLayout title="Checking your invitation…">
        <Skeleton h={18} />
      </AuthLayout>
    );
  if (invite.isError)
    return (
      <AuthLayout title="Invitation not found" subtitle="This link isn’t valid. Check that you copied the whole link, or ask for a new invitation.">
        <Link to="/" className="btn btn-secondary btn-md">
          Go to the home page
        </Link>
      </AuthLayout>
    );

  const inv = invite.data;
  const brand = { name: inv.orgName, kind: inv.orgKind };
  if (inv.status !== 'open')
    return (
      <AuthLayout
        brand={brand}
        title={inv.status === 'accepted' ? 'Invitation already used' : inv.status === 'expired' ? 'Invitation expired' : 'Invitation cancelled'}
        subtitle={inv.status === 'accepted' ? 'This invitation has already been accepted. Sign in to open the workspace.' : `Ask ${inv.invitedBy ?? 'an admin'} to send you a new invitation to ${inv.orgName}.`}
      >
        <Link to="/signin" className="btn btn-primary btn-md">
          Sign in
        </Link>
      </AuthLayout>
    );

  if (!me.isSuccess) return <JoinStaffForm token={token} email={inv.email} brand={brand} />;
  const matches = me.data.user.email.toLowerCase() === inv.email;
  return (
    <AuthLayout brand={brand} eyebrow="Invitation" title={`Join ${inv.orgName}`} subtitle={`${inv.invitedBy ?? 'A teammate'} invited ${inv.email} to join as ${inv.role === 'member' ? 'a member' : 'an ' + ROLE_LABEL[inv.role].toLowerCase()}.`}>
      <div className="invite-role">
        <span className="tag tag-violet">{ROLE_LABEL[inv.role]}</span>
        <p>{ROLE_SUMMARY[inv.role]}</p>
      </div>
      {error && <Notice tone="danger">{error}</Notice>}
      {matches ? (
        <Button variant="primary" size="lg" onClick={accept} loading={busy}>
          Accept and open workspace
        </Button>
      ) : (
        <div className="form-grid">
          <Notice tone="warning">
            You’re signed in as {me.data.user.email}. This invitation is for {inv.email}.
          </Notice>
          <Button variant="primary" onClick={switchAccount}>
            Sign out and continue as {inv.email}
          </Button>
        </div>
      )}
    </AuthLayout>
  );
}
