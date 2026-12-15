import type { PageType } from '@distral/shared';
/**
 * Routing evaluation corpus: a small wiki for a fictional product ("Lantern",
 * a field-notes app for drone pilots) and the kind of route requests a chatbot
 * or coding agent sends before it writes. Queries paraphrase on purpose: agents
 * rarely repeat a page's exact title.
 */
export interface RoutePage {
  path: string;
  title: string;
  page_type: PageType;
  tags: string[];
  body: string;
}

export interface RouteCase {
  id: string;
  topic: string;
  summary?: string;
  tags?: string[];
  /** Page the note belongs on, or null when it deserves a new page. */
  expect: string | null;
}

export const ROUTE_PAGES: RoutePage[] = [
  {
    path: 'wiki/lantern/sync-architecture.md',
    title: 'Sync Architecture',
    page_type: 'architecture',
    tags: ['sync', 'offline'],
    body: '# Sync Architecture\n\n## Overview\nClients keep a local SQLite copy and push changes through a queue when the device is back online.\n\n## Conflict handling\nLast writer wins per field; deletes are tombstoned for 30 days.\n\n## Transport\nChanges are batched over HTTPS with gzip, 500 changes per request.\n',
  },
  {
    path: 'wiki/lantern/pricing.md',
    title: 'Pricing and Plans',
    page_type: 'decision',
    tags: ['pricing', 'business'],
    body: '# Pricing and Plans\n\n## Tiers\nFree for one pilot, Team at 12 dollars per seat per month, Enterprise on request.\n\n## Trials\nTeam has a 14 day trial with no card.\n\n## Discounts\nNonprofits and search and rescue units get 50 percent off.\n',
  },
  {
    path: 'wiki/lantern/flight-log-format.md',
    title: 'Flight Log Format',
    page_type: 'spec',
    tags: ['flight-log', 'data'],
    body: '# Flight Log Format\n\n## Fields\nEach entry stores takeoff time, landing time, airframe serial, battery cycles and pilot id.\n\n## Export\nLogs export as CSV and as GPX tracks for mapping tools.\n',
  },
  {
    path: 'wiki/lantern/auth.md',
    title: 'Sign-in and Accounts',
    page_type: 'architecture',
    tags: ['auth', 'security'],
    body: '# Sign-in and Accounts\n\n## Methods\nEmail magic links and Sign in with Apple. No passwords stored.\n\n## Sessions\nRefresh tokens rotate on every use and expire after 30 days idle.\n\n## Team roles\nOwner, admin and pilot roles; only owners manage billing.\n',
  },
  {
    path: 'wiki/lantern/maps.md',
    title: 'Offline Maps',
    page_type: 'spec',
    tags: ['maps', 'offline'],
    body: '# Offline Maps\n\n## Tiles\nVector tiles are downloaded per region, capped at 2 GB on the device.\n\n## Airspace layers\nRestricted airspace and temporary flight restrictions are drawn on top of the base map.\n',
  },
  {
    path: 'wiki/lantern/notifications.md',
    title: 'Push Notifications',
    page_type: 'spec',
    tags: ['notifications', 'mobile'],
    body: '# Push Notifications\n\n## Triggers\nAlerts fire for expiring certifications, battery health warnings and new airspace restrictions near saved sites.\n\n## Quiet hours\nUsers can mute alerts overnight.\n',
  },
  {
    path: 'wiki/lantern/onboarding.md',
    title: 'Onboarding Flow',
    page_type: 'spec',
    tags: ['onboarding', 'ux'],
    body: '# Onboarding Flow\n\n## Steps\nNew pilots add their certificate, register an airframe and log a first flight.\n\n## Drop-off\nMost users quit at airframe registration because the serial number is hard to find.\n',
  },
  {
    path: 'wiki/lantern/compliance.md',
    title: 'Regulatory Compliance',
    page_type: 'reference',
    tags: ['compliance', 'regulation'],
    body: '# Regulatory Compliance\n\n## Remote ID\nAirframes must broadcast Remote ID; the app checks module status before takeoff.\n\n## Record keeping\nCommercial operators must keep flight records for two years.\n',
  },
  {
    path: 'wiki/lantern/release-process.md',
    title: 'Release Process',
    page_type: 'runbook',
    tags: ['release', 'mobile'],
    body: '# Release Process\n\n## Cadence\nMobile builds ship every two weeks through TestFlight and the Play internal track.\n\n## Rollback\nA bad build is halted with phased release pause; server flags disable risky features.\n',
  },
  {
    path: 'wiki/lantern/battery-analytics.md',
    title: 'Battery Health Analytics',
    page_type: 'spec',
    tags: ['battery', 'analytics'],
    body: '# Battery Health Analytics\n\n## Signals\nCycle count, voltage sag under load and cell imbalance from the flight controller.\n\n## Warnings\nPacks above 300 cycles or with 0.1 volt imbalance are flagged as retire soon.\n',
  },
  {
    path: 'wiki/lantern/customer-interviews.md',
    title: 'Customer Interview Notes',
    page_type: 'note',
    tags: ['research', 'customers'],
    body: '# Customer Interview Notes\n\n## Survey pilots\nWant faster export to their mapping software and fewer taps per log.\n\n## Search and rescue teams\nNeed shared team logs and an audit trail for incident reports.\n',
  },
  {
    path: 'wiki/ops/incident-runbook.md',
    title: 'Incident Runbook',
    page_type: 'runbook',
    tags: ['incident', 'oncall'],
    body: '# Incident Runbook\n\n## Severity\nSev1 means sync is down for all users; page the on-call engineer.\n\n## Comms\nPost on the status page within 15 minutes.\n',
  },
];

export const ROUTE_CASES: RouteCase[] = [
  // Updates to existing pages, worded the way an assistant would summarise a chat.
  { id: 'r01', topic: 'offline sync conflict resolution', summary: 'Switch from last writer wins to per-field merge for notes edited on two phones.', expect: 'wiki/lantern/sync-architecture.md' },
  { id: 'r02', topic: 'sync batch size', summary: 'Reduce the batch to 200 changes per request on cellular connections.', expect: 'wiki/lantern/sync-architecture.md' },
  { id: 'r03', topic: 'Team plan price change', summary: 'Raise Team to 15 dollars per seat from January.', expect: 'wiki/lantern/pricing.md' },
  { id: 'r04', topic: 'free trial length', summary: 'Trial for the Team tier goes from 14 to 30 days.', expect: 'wiki/lantern/pricing.md' },
  { id: 'r05', topic: 'nonprofit discount', summary: 'Search and rescue discount should also cover volunteer fire brigades.', expect: 'wiki/lantern/pricing.md' },
  { id: 'r06', topic: 'add wind speed to flight logs', summary: 'Store average wind speed with each log entry.', expect: 'wiki/lantern/flight-log-format.md' },
  { id: 'r07', topic: 'GPX export bug', summary: 'GPX tracks drop the last point when the flight ends abruptly.', expect: 'wiki/lantern/flight-log-format.md' },
  { id: 'r08', topic: 'magic link sign-in', summary: 'Magic links should expire after 15 minutes.', expect: 'wiki/lantern/auth.md' },
  { id: 'r09', topic: 'refresh token rotation', summary: 'Detect reuse of a rotated refresh token and revoke the whole session.', expect: 'wiki/lantern/auth.md' },
  { id: 'r10', topic: 'admin role permissions', summary: 'Admins should be able to invite pilots but not manage billing.', expect: 'wiki/lantern/auth.md' },
  { id: 'r11', topic: 'map tile storage limit', summary: 'Let users raise the offline tile cap to 5 GB on tablets.', expect: 'wiki/lantern/maps.md' },
  { id: 'r12', topic: 'temporary flight restriction overlay', summary: 'TFR polygons should refresh every hour while the map is open.', expect: 'wiki/lantern/maps.md' },
  { id: 'r13', topic: 'quiet hours for alerts', summary: 'Quiet hours should follow the device time zone.', expect: 'wiki/lantern/notifications.md' },
  { id: 'r14', topic: 'certification expiry reminder', summary: 'Remind pilots 30 days before their certificate expires.', expect: 'wiki/lantern/notifications.md' },
  { id: 'r15', topic: 'airframe registration drop-off', summary: 'Show a photo of where the serial number is printed during onboarding.', expect: 'wiki/lantern/onboarding.md' },
  { id: 'r16', topic: 'Remote ID module check', summary: 'Block takeoff logging when the Remote ID module reports a fault.', expect: 'wiki/lantern/compliance.md' },
  { id: 'r17', topic: 'how long to keep flight records', summary: 'Some regions require three years of records for commercial work.', expect: 'wiki/lantern/compliance.md' },
  { id: 'r18', topic: 'phased rollout pause', summary: 'Document who can pause a phased release on the Play Store.', expect: 'wiki/lantern/release-process.md' },
  { id: 'r19', topic: 'battery cell imbalance threshold', summary: 'Lower the imbalance warning to 0.08 volts for smaller packs.', expect: 'wiki/lantern/battery-analytics.md' },
  { id: 'r20', topic: 'voltage sag detection', summary: 'Measure sag only during climbs to avoid false warnings.', expect: 'wiki/lantern/battery-analytics.md' },
  { id: 'r21', topic: 'what survey pilots told us', summary: 'Three more survey pilots asked for one tap export to their mapping tool.', expect: 'wiki/lantern/customer-interviews.md' },
  { id: 'r22', topic: 'sev1 paging', summary: 'Page the secondary on-call if the primary does not acknowledge in 10 minutes.', expect: 'wiki/ops/incident-runbook.md' },
  { id: 'r23', topic: 'status page timing', summary: 'Status page post deadline moves to 10 minutes for Sev1.', expect: 'wiki/ops/incident-runbook.md' },
  { id: 'r24', topic: 'tombstone retention for deletes', summary: 'Keep deleted records for 90 days so offline phones can catch up.', expect: 'wiki/lantern/sync-architecture.md' },
  // Topics that deserve their own page, some sharing words with existing pages.
  { id: 'n01', topic: 'Android widget', summary: 'Home screen widget showing today\'s planned flights.', expect: null },
  { id: 'n02', topic: 'weather briefing integration', summary: 'Pull METAR and TAF reports for the launch site before a flight.', expect: null },
  { id: 'n03', topic: 'hiring plan for 2027', summary: 'Two mobile engineers and one designer in the first half.', expect: null },
  { id: 'n04', topic: 'insurance partner API', summary: 'Share flight hours with an insurer to get lower premiums.', expect: null },
  { id: 'n05', topic: 'Lantern brand guidelines', summary: 'Logo spacing, colours and the tone of voice for marketing copy.', expect: null },
  { id: 'n06', topic: 'drone checklist templates', summary: 'Preflight checklists that pilots can customise per airframe.', expect: null },
  { id: 'n07', topic: 'data retention for deleted accounts', summary: 'What we delete and when after an account is closed, for GDPR.', expect: null },
  { id: 'n08', topic: 'conference booth plan', summary: 'Booth layout and demo script for the commercial drone expo.', expect: null },
];
