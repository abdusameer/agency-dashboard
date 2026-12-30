// The pipeline vocabulary, shared by the server, the interface and Lume.
//
// A workspace is either the agency or an app being built. Both keep the same
// stored stage keys (new → won), so the pipeline rules are shared; each kind
// has its own labels, services and sources.

export type WorkspaceKind = 'agency' | 'app';

export type DealStage = 'new' | 'contacted' | 'audit' | 'proposal' | 'won' | 'lost';
export type DealService = 'website' | 'receptionist' | 'text_back' | 'crm' | 'follow_up' | 'other' | 'user' | 'tester' | 'creator' | 'business' | 'investor' | 'partner';
export type DealBilling = 'one_time' | 'monthly';
export type DealSource = 'website_audit' | 'referral' | 'outreach' | 'other' | 'social' | 'in_person';
export type InteractionKind = 'call' | 'email' | 'text' | 'meeting' | 'note';

export const DEAL_STAGES: { value: DealStage; label: string; summary: string }[] = [
  { value: 'new', label: 'New lead', summary: 'Just came in. Reach out within a day.' },
  { value: 'contacted', label: 'Contacted', summary: 'First conversation done. Offer the free website audit.' },
  { value: 'audit', label: 'Audit sent', summary: 'Audit delivered. Walk them through it and find the need.' },
  { value: 'proposal', label: 'Proposal sent', summary: 'Quote is with them. Follow up until they decide.' },
  { value: 'won', label: 'Won', summary: 'Signed. Start the project.' },
  { value: 'lost', label: 'Lost', summary: 'Not this time. Note why.' },
];
export const OPEN_STAGES: DealStage[] = ['new', 'contacted', 'audit', 'proposal'];
export const isClosedStage = (s: DealStage) => s === 'won' || s === 'lost';

const APP_STAGES: typeof DEAL_STAGES = [
  { value: 'new', label: 'Interested', summary: 'They like the idea. Say hello within a day.' },
  { value: 'contacted', label: 'Talking', summary: 'You’re in conversation. Find out what they need.' },
  { value: 'audit', label: 'Testing', summary: 'They’re trying the app. Ask what works and what doesn’t.' },
  { value: 'proposal', label: 'Active', summary: 'They use it regularly, or terms are agreed.' },
  { value: 'won', label: 'Paying', summary: 'A paying user, or a signed partner or investor.' },
  { value: 'lost', label: 'Not now', summary: 'Not a fit right now. Note why.' },
];
export const dealStages = (kind: WorkspaceKind = 'agency') => (kind === 'app' ? APP_STAGES : DEAL_STAGES);
export const stageLabel = (s: DealStage, kind: WorkspaceKind = 'agency') => dealStages(kind).find((x) => x.value === s)?.label ?? s;

export const DEAL_SERVICES: { value: DealService; label: string }[] = [
  { value: 'website', label: 'Website' },
  { value: 'receptionist', label: 'Voice receptionist' },
  { value: 'text_back', label: 'Missed-call text-back' },
  { value: 'crm', label: 'Custom CRM' },
  { value: 'follow_up', label: 'Lead follow-up' },
  { value: 'other', label: 'Other' },
];
/** In an app workspace the same field says who the person is to you. */
const APP_SERVICES: typeof DEAL_SERVICES = [
  { value: 'user', label: 'User' },
  { value: 'tester', label: 'Tester' },
  { value: 'creator', label: 'Trainer or creator' },
  { value: 'business', label: 'Gym or business' },
  { value: 'investor', label: 'Investor' },
  { value: 'partner', label: 'Partner' },
  { value: 'other', label: 'Other' },
];
export const dealServices = (kind: WorkspaceKind = 'agency') => (kind === 'app' ? APP_SERVICES : DEAL_SERVICES);
export const defaultService = (kind: WorkspaceKind): DealService => (kind === 'app' ? 'user' : 'website');
export const serviceLabel = (s: DealService) => [...DEAL_SERVICES, ...APP_SERVICES].find((x) => x.value === s)?.label ?? s;

export const DEAL_SOURCES: { value: DealSource; label: string }[] = [
  { value: 'website_audit', label: 'Free audit request' },
  { value: 'referral', label: 'Referral' },
  { value: 'outreach', label: 'Our outreach' },
  { value: 'other', label: 'Other' },
];
const APP_SOURCES: typeof DEAL_SOURCES = [
  { value: 'social', label: 'Social media' },
  { value: 'in_person', label: 'Met in person' },
  { value: 'referral', label: 'Referral' },
  { value: 'outreach', label: 'Our outreach' },
  { value: 'other', label: 'Other' },
];
export const dealSources = (kind: WorkspaceKind = 'agency') => (kind === 'app' ? APP_SOURCES : DEAL_SOURCES);
export const sourceLabel = (s: DealSource) => [...DEAL_SOURCES, ...APP_SOURCES].find((x) => x.value === s)?.label ?? s;

export const INTERACTION_KINDS: { value: InteractionKind; label: string; verb: string }[] = [
  { value: 'call', label: 'Call', verb: 'called' },
  { value: 'email', label: 'Email', verb: 'emailed' },
  { value: 'text', label: 'Text', verb: 'texted' },
  { value: 'meeting', label: 'Meeting', verb: 'met with' },
  { value: 'note', label: 'Note', verb: 'noted about' },
];
export const kindLabel = (k: InteractionKind) => INTERACTION_KINDS.find((x) => x.value === k)?.label ?? k;

/** What each kind of workspace calls its records. */
export interface Words {
  client: string;
  clients: string;
  Client: string;
  Clients: string;
  deal: string;
  deals: string;
  Deal: string;
  Deals: string;
}
const WORDS: Record<WorkspaceKind, Words> = {
  agency: { client: 'client', clients: 'clients', Client: 'Client', Clients: 'Clients', deal: 'deal', deals: 'deals', Deal: 'Deal', Deals: 'Deals' },
  app: { client: 'person', clients: 'people', Client: 'Person', Clients: 'People', deal: 'lead', deals: 'leads', Deal: 'Lead', Deals: 'Leads' },
};
export const wordsFor = (kind: WorkspaceKind): Words => WORDS[kind];
