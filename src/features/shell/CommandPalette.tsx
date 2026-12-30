// ⌘K: jump to any page, deal or client, or start something new, by typing.
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { Icon, type IconName } from '../../lib/icons.tsx';
import { useClients, useDeals, useFeatures } from '../../lib/queries.ts';
import { stageLabel } from '../../../shared/crm.ts';
import { dealValue } from '../crm/crmUi.tsx';
import { useUI } from './ui.tsx';
import { can, tzOf, useMeData, useWords } from './me.tsx';
import { featureStageLabel } from '../../../shared/roadmap.ts';
import { todayIn } from '../../../shared/dates.ts';

export interface PaletteNav {
  to: string;
  label: string;
  icon: IconName;
}

interface Item {
  id: string;
  group: string;
  label: string;
  hint?: string;
  icon: IconName;
  run: () => void;
}

const norm = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '');

export function CommandPalette({ open, onClose, nav }: { open: boolean; onClose: () => void; nav: PaletteNav[] }) {
  const ref = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const listId = useId();
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);

  useEffect(() => {
    const dlg = ref.current;
    if (!dlg) return;
    if (open && !dlg.open) {
      setQuery('');
      setActive(0);
      dlg.showModal();
      window.setTimeout(() => input.current?.focus(), 0);
    } else if (!open && dlg.open) dlg.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      className="dialog palette"
      aria-label="Search and jump"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onMouseDown={(e) => {
        if (e.target === ref.current) onClose();
      }}
    >
      {open && <PaletteBody query={query} setQuery={setQuery} active={active} setActive={setActive} onClose={onClose} nav={nav} inputRef={input} listId={listId} />}
    </dialog>
  );
}

function PaletteBody({
  query,
  setQuery,
  active,
  setActive,
  onClose,
  nav,
  inputRef,
  listId,
}: {
  query: string;
  setQuery: (q: string) => void;
  active: number;
  setActive: (n: number) => void;
  onClose: () => void;
  nav: PaletteNav[];
  inputRef: React.RefObject<HTMLInputElement | null>;
  listId: string;
}) {
  const me = useMeData();
  const ui = useUI();
  const navigate = useNavigate();
  const deals = useDeals({}).data ?? [];
  const clients = useClients().data ?? [];
  const today = todayIn(tzOf(me));
  const w = useWords();
  const features = useFeatures(w.app).data;

  const all = useMemo<Item[]>(() => {
    const go = (fn: () => void) => () => {
      onClose();
      fn();
    };
    const items: Item[] = [
      ...nav.map((n) => ({ id: `nav-${n.to}`, group: 'Go to' as const, label: n.label, icon: n.icon, run: go(() => navigate(n.to)) })),
      { id: 'nav-settings', group: 'Go to', label: 'Settings', icon: 'settings', run: go(() => navigate('/app/settings')) },
      { id: 'new-deal', group: 'Create', label: `New ${w.deal}`, icon: 'pipeline', run: go(() => ui.openDealEditor()) },
      { id: 'new-task', group: 'Create', label: 'New task', icon: 'tasks', run: go(() => ui.openNewTask({ assigneeIds: [me.user.id], dueDate: today })) },
      { id: 'new-event', group: 'Create', label: 'New event', icon: 'calendarAdd', run: go(() => ui.openNewEvent({ date: today })) },
      { id: 'new-note', group: 'Create', label: 'New note', icon: 'notes', run: go(() => ui.openNote()) },
      ...(w.app
        ? [
            { id: 'new-feature', group: 'Create', label: 'New roadmap item', icon: 'roadmap' as IconName, run: go(() => ui.openNewFeature()) },
            { id: 'new-feedback', group: 'Create', label: 'New feedback', icon: 'feedback' as IconName, run: go(() => ui.openFeedback(null)) },
          ]
        : [{ id: 'new-project', group: 'Create', label: 'New project', icon: 'projects' as IconName, run: go(() => ui.openProjectEditor()) }]),
      ...(!w.app && can(me, 'finance.record') ? [{ id: 'new-profit', group: 'Create' as const, label: 'Record profit', icon: 'profit' as IconName, run: go(() => ui.openProfitEditor()) }] : []),
      ...deals.map((d) => ({
        id: `deal-${d.id}`,
        group: w.Deals,
        label: `${d.title} · ${d.clientName}`,
        hint: `${stageLabel(d.stage, w.kind)}${d.valueCents === null ? '' : ` · ${dealValue(d)}`}`,
        icon: 'dollar' as IconName,
        run: go(() => ui.openDeal(d.id)),
      })),
      ...clients.map((c) => ({ id: `client-${c.id}`, group: w.Clients, label: c.name, icon: 'clients' as IconName, run: go(() => navigate(`/app/clients/${c.id}`)) })),
      ...(features ?? []).map((f) => ({ id: `feature-${f.id}`, group: 'Roadmap', label: f.title, hint: featureStageLabel(f.stage), icon: 'roadmap' as IconName, run: go(() => ui.openFeature(f.id)) })),
    ];
    return items;
  }, [nav, deals, clients, features, w.kind, me, ui, navigate, onClose, today]);

  const results = useMemo(() => {
    const q = norm(query.trim());
    if (!q) return all.filter((i) => i.group === 'Go to' || i.group === 'Create');
    const words = q.split(/\s+/);
    return all.filter((i) => words.every((w) => norm(`${i.label} ${i.hint ?? ''}`).includes(w))).slice(0, 40);
  }, [all, query]);

  const index = Math.min(active, Math.max(results.length - 1, 0));
  const pick = results[index];

  useEffect(() => {
    document.getElementById(`${listId}-${index}`)?.scrollIntoView({ block: 'nearest' });
  }, [index, listId]);

  let lastGroup = '';
  return (
    <div className="palette-surface">
      <div className="palette-search">
        <Icon name="search" size={18} />
        <input
          ref={inputRef}
          className="palette-input"
          role="combobox"
          aria-expanded="true"
          aria-controls={listId}
          aria-activedescendant={pick ? `${listId}-${index}` : undefined}
          aria-label={`Search pages, ${w.deals} and ${w.clients}`}
          placeholder={`Search pages, ${w.deals} and ${w.clients}…`}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setActive(0);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setActive(Math.min(index + 1, results.length - 1));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setActive(Math.max(index - 1, 0));
            } else if (e.key === 'Enter' && pick) {
              e.preventDefault();
              pick.run();
            }
          }}
        />
        <kbd className="kbd">Esc</kbd>
      </div>
      <ul className="palette-list" id={listId} role="listbox" aria-label="Results">
        {results.length === 0 && <li className="palette-empty">Nothing matches “{query}”.</li>}
        {results.map((r, i) => {
          const head = r.group !== lastGroup ? r.group : null;
          lastGroup = r.group;
          return (
            <li key={r.id} role="presentation">
              {head && <p className="palette-group" aria-hidden="true">{head}</p>}
              <div
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === index}
                className={`palette-item ${i === index ? 'is-active' : ''}`}
                onMouseMove={() => i !== index && setActive(i)}
                onClick={r.run}
              >
                <Icon name={r.icon} size={17} />
                <span className="palette-label">{r.label}</span>
                {r.hint && <span className="palette-hint">{r.hint}</span>}
              </div>
            </li>
          );
        })}
      </ul>
      <p className="palette-foot">
        <span>
          <kbd className="kbd">↑</kbd> <kbd className="kbd">↓</kbd> to move
        </span>
        <span>
          <kbd className="kbd">↵</kbd> to open
        </span>
      </p>
    </div>
  );
}
