// Move between workspaces, and add one for an app you're building.
import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { BrandMark } from '../../components/BrandMark.tsx';
import { Dialog } from '../../components/Dialog.tsx';
import { Popover } from '../../components/extras.tsx';
import { Button, Field, Notice } from '../../components/ui.tsx';
import { useToast } from '../../components/Toast.tsx';
import { Icon } from '../../lib/icons.tsx';
import { api, ApiRequestError, errorMessage } from '../../lib/api.ts';
import { fetchMe, keys } from '../../lib/queries.ts';
import { tabWorkspace } from '../../lib/workspace.ts';
import { useMeData } from './me.tsx';

/** Opens a workspace in this tab, dropping everything loaded from the last one. */
function useOpenWorkspace() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  return async (orgId: string) => {
    await api.post('/me/active-workspace', { orgId });
    tabWorkspace.set(orgId);
    const next = await fetchMe();
    navigate('/app');
    qc.removeQueries({ predicate: (q) => q.queryKey[0] !== keys.me[0] });
    // The shell is keyed by workspace, so this replaces every page and panel.
    qc.setQueryData(keys.me, next);
  };
}

export function WorkspaceSwitcher({ variant, onNew }: { variant: 'sidebar' | 'sheet'; onNew: () => void }) {
  const me = useMeData();
  const toast = useToast();
  const open = useOpenWorkspace();
  const [shown, setShown] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const others = me.workspaces.filter((w) => w.id !== me.workspace!.id);
  if (others.length === 0 && !me.canCreateWorkspace) return null;

  const go = async (id: string) => {
    setBusy(id);
    try {
      await open(id);
    } catch (err) {
      toast({ tone: 'error', message: errorMessage(err) });
      setBusy(null);
    }
  };

  if (variant === 'sheet')
    return (
      <>
        {others.map((w) => (
          <button key={w.id} type="button" className="more-link" disabled={busy !== null} onClick={() => void go(w.id)}>
            <BrandMark brand={w} size={20} /> <span className="truncate">Switch to {w.name}</span>
          </button>
        ))}
        {me.canCreateWorkspace && (
          <button type="button" className="more-link" onClick={onNew}>
            <Icon name="add" size={19} /> New workspace
          </button>
        )}
      </>
    );

  return (
    <div className="ws-switch">
      <button type="button" className="ws-trigger" aria-expanded={shown} onClick={() => setShown((v) => !v)} data-popover-trigger>
        <Icon name="repeat" size={15} />
        <span className="truncate">{others.length ? 'Switch workspace' : 'Add a workspace'}</span>
        <Icon name="down" size={14} />
      </button>
      <Popover open={shown} onClose={() => setShown(false)} className="ws-pop" label="Workspaces">
        {me.workspaces.map((w) => {
          const current = w.id === me.workspace!.id;
          return (
            <button key={w.id} type="button" className="ws-item" aria-current={current || undefined} disabled={busy !== null} onClick={() => (current ? setShown(false) : void go(w.id))}>
              <BrandMark brand={w} size={26} />
              <span className="truncate">
                {w.name}
                {w.isDemo ? ' (demo)' : ''}
              </span>
              {current && <Icon name="checkFilled" size={16} />}
            </button>
          );
        })}
        {me.canCreateWorkspace && (
          <button
            type="button"
            className="ws-item ws-new"
            onClick={() => {
              setShown(false);
              onNew();
            }}
          >
            <Icon name="add" size={18} />
            <span>New workspace</span>
          </button>
        )}
      </Popover>
    </div>
  );
}

export function NewWorkspaceDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Dialog open={open} onClose={onClose} title="New workspace" subtitle="A separate CRM for an app you’re building. It starts with only you in it, and shares nothing with your other workspaces." size="sm" initialFocus="#nw-name">
      {open && <NewWorkspaceForm onClose={onClose} />}
    </Dialog>
  );
}

function NewWorkspaceForm({ onClose }: { onClose: () => void }) {
  const openWorkspace = useOpenWorkspace();
  const [name, setName] = useState('');
  const [about, setAbout] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (name.trim().length < 2) return setErrors({ name: 'Enter the app’s name.' });
    setErrors({});
    setFormError(null);
    setBusy(true);
    try {
      const { orgId } = await api.post<{ orgId: string }>('/me/workspaces', { name: name.trim(), about: about.trim() || null });
      await openWorkspace(orgId);
    } catch (err) {
      if (err instanceof ApiRequestError) setErrors(err.fields ?? {});
      setFormError(errorMessage(err));
      setBusy(false);
    }
  };
  return (
    <form className="form-grid" onSubmit={submit} noValidate>
      <Field label="App name" htmlFor="nw-name" error={errors.name} hint="You can change it later in Settings.">
        <input id="nw-name" className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />
      </Field>
      <Field label="What is it?" htmlFor="nw-about" optional error={errors.about} hint="A sentence is enough. Lume uses it to understand the app.">
        <textarea id="nw-about" className="textarea" rows={3} value={about} onChange={(e) => setAbout(e.target.value)} maxLength={300} />
      </Field>
      {formError && <Notice tone="danger">{formError}</Notice>}
      <div className="form-actions">
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" loading={busy}>
          Create workspace
        </Button>
      </div>
    </form>
  );
}
