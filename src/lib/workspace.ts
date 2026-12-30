// Which workspace this browser tab is showing, and how it is branded.
//
// People in two workspaces can have one open in each tab. Every request names
// the tab's workspace, so nothing is ever read from or saved into the other
// one because it was switched somewhere else.
import type { Me } from '../../shared/types.ts';
import type { WorkspaceKind } from '../../shared/crm.ts';

const TAB_KEY = 'lumera.workspace';
const BRAND_KEY = 'lumera.brand';
export const COMPANY = 'Lumera Creative';

export interface Brand {
  name: string;
  kind: WorkspaceKind;
}

let tab: string | null = null;
try {
  tab = sessionStorage.getItem(TAB_KEY);
} catch {
  /* storage blocked: the server's last-used workspace applies */
}
export const tabWorkspace = {
  get: () => tab,
  set(id: string | null) {
    tab = id;
    try {
      if (id) sessionStorage.setItem(TAB_KEY, id);
      else sessionStorage.removeItem(TAB_KEY);
    } catch {
      /* kept in memory for this page */
    }
  },
};

const HOUSE: Brand = { name: COMPANY, kind: 'agency' };
let current: Brand | null = null;
/** The workspace last opened on this device, so sign-in and the lock screen carry its name. */
export function brand(): Brand {
  if (current) return current;
  try {
    const b = JSON.parse(localStorage.getItem(BRAND_KEY) ?? 'null') as Brand | null;
    if (b?.kind === 'app' && typeof b.name === 'string') return b;
  } catch {
    /* nothing remembered */
  }
  return HOUSE;
}

/** Called with every /me answer: pins the tab and remembers the name. */
export function rememberWorkspace(me: Me): Me {
  const ws = me.workspace;
  tabWorkspace.set(ws && me.workspaces.length > 1 ? ws.id : null);
  if (ws) {
    current = ws.kind === 'app' ? { name: ws.name, kind: 'app' } : HOUSE;
    try {
      if (ws.kind === 'app') localStorage.setItem(BRAND_KEY, JSON.stringify(current));
      else localStorage.removeItem(BRAND_KEY);
    } catch {
      /* storage blocked */
    }
  }
  return me;
}

/** Browser tab title: "Tasks · Lumera Creative", or the app's own name. */
export const setPageTitle = (title: string, name = brand().name) => {
  document.title = title.includes(name) ? title : `${title} · ${name}`;
};
