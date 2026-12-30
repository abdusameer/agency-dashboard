import { createContext, useContext, type ReactNode } from 'react';
import type { Me, Permission } from '../../../shared/types.ts';
import { wordsFor } from '../../../shared/crm.ts';
import { useMe } from '../../lib/queries.ts';
import { NotFoundPage } from './NotFoundPage.tsx';

const Ctx = createContext<Me | null>(null);

/** Provides the current person and workspace (kept fresh by the /me query). */
export function MeProvider({ me, children }: { me: Me; children: ReactNode }) {
  const live = useMe();
  return <Ctx.Provider value={live.data ?? me}>{children}</Ctx.Provider>;
}

export function useMeData(): Me {
  const me = useContext(Ctx);
  if (!me) throw new Error('useMeData must be used inside MeProvider');
  return me;
}

/** The agency's own workspace, or one for an app being built. */
export const kindOf = (me: Me) => me.workspace?.kind ?? 'agency';

/** What this workspace calls its records, and which kind it is. */
export function useWords() {
  const kind = kindOf(useMeData());
  return { kind, app: kind === 'app', ...wordsFor(kind) };
}

export const can = (me: Me, p: Permission) => Boolean(me.workspace?.permissions.includes(p));

/** The person's time zone: their profile, or the workspace's. */
export const tzOf = (me: Me) => me.profile.timezone || me.workspace?.timezone || 'UTC';

/** Pages that exist in one kind of workspace; elsewhere the address isn't a page. */
export function OnlyIn({ kind, children }: { kind: 'agency' | 'app'; children: ReactNode }) {
  return kindOf(useMeData()) === kind ? children : <NotFoundPage />;
}
