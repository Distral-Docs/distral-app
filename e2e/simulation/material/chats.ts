/**
 * Conversations people at Harborlight had with their assistants, and what an assistant following
 * Distral's instructions would save from each. The talk is messy on purpose; what matters is that
 * the facts come out the other end where someone will find them.
 */
export interface Chat {
  id: string;
  /** Which assistant the chat happened in. */
  with: 'claude' | 'chatgpt';
  transcript: string;
  /** What the assistant passes to capture_brainstorm. */
  capture: {
    topic: string;
    summary: string;
    workspace: string;
    page_type?: string;
    tags?: string[];
    source_client: string;
    decisions?: Array<{ decision: string; rationale: string }>;
    rejected_alternatives?: Array<{ option: string; reason_rejected: string }>;
    specifics_and_numbers?: string[];
    open_questions?: string[];
    follow_up_tickets?: Array<Record<string, string>>;
    verbatim_excerpts?: string[];
  };
  /** Things someone asks weeks later, in their own words, and a fact the page they find must hold. */
  askedLater: Array<{ question: string; fact: string }>;
}

export const CHATS: Chat[] = [
  {
    id: 'pricing',
    with: 'claude',
    transcript: `ok so. pricing. im on the ferry so typing badly
what do other booking tools charge?
> Most charge 3 to 6 percent per booking, some add a monthly fee.
hm I hate monthly fees, captains are seasonal!! nobody pays in january
what if just 4% per booking and nothing else. and free under 10 bookings a month so the tiny ones try it
> That works. Note card fees of about 2.9% come out of your 4%.
ugh right. ok 4% PLUS card fees passed through. done. dont let me reopen this
also remind me to tell lena before the hamburg fair`,
    capture: {
      topic: 'Pricing model for captains',
      workspace: 'sales',
      tags: ['pricing'],
      source_client: 'claude_mobile',
      summary:
        'Harborlight charges per booking and never per month, because captains earn seasonally and drop any tool that bills them in winter.',
      decisions: [
        { decision: 'Charge 4% per booking, with card fees passed through', rationale: 'Card fees of about 2.9% would otherwise eat most of the margin.' },
        { decision: 'Free under 10 bookings a month', rationale: 'Lets one-boat captains try it with no risk.' },
      ],
      rejected_alternatives: [{ option: 'Monthly subscription', reason_rejected: 'Captains are seasonal and earn nothing in January.' }],
      specifics_and_numbers: ['Competitors charge 3% to 6% per booking', 'Card fees are about 2.9%'],
      follow_up_tickets: [{ title: 'Brief Lena on pricing before the Hamburg fair', priority: 'high', owner: 'Maya', tracker: 'linear' }],
    },
    askedLater: [
      { question: 'how much do we charge captains per booking', fact: '4%' },
      { question: 'why no monthly subscription', fact: 'seasonal' },
    ],
  },
  {
    id: 'double-booking',
    with: 'claude',
    transcript: `a customer in Kiel got double booked AGAIN. two families, one boat. why does this keep happening
> Do two channels write availability?
yeah our app and the captain's google calendar. calendar sync is every 15 min
> So a booking made in the calendar isn't visible for up to 15 minutes.
so hold the seat? like 10 minutes hold when checkout starts
> A hold in Postgres with a unique constraint on boat and slot closes the race on your side.
do it. and calendar becomes read only from our side, we push, we dont pull. captains wont love it`,
    capture: {
      topic: 'Preventing double bookings',
      workspace: 'engineering',
      tags: ['bookings', 'postgres'],
      source_client: 'claude_code',
      summary:
        'Double bookings happen because the app and Google Calendar both write availability, and calendar sync runs only every 15 minutes.',
      decisions: [
        { decision: 'Hold a seat for 10 minutes when checkout starts', rationale: 'A unique constraint on (boat_id, slot) in Postgres closes the race.' },
        { decision: 'Push to Google Calendar, never pull from it', rationale: 'One writer for availability.' },
      ],
      open_questions: ['How do captains block a day for maintenance once the calendar is read-only?'],
      follow_up_tickets: [
        { title: 'Add seat_holds table with unique (boat_id, slot)', priority: 'urgent', owner: 'Tomás', tracker: 'linear', acceptance_criteria: 'Two parallel checkouts: one wins, one sees "taken"' },
        { title: 'Turn off calendar import | keep export', priority: 'high', tracker: 'github' },
      ],
    },
    askedLater: [
      { question: 'seat hold length during checkout', fact: '10 minutes' },
      { question: 'does google calendar write availability', fact: 'never pull' },
    ],
  },
  {
    id: 'onboarding',
    with: 'chatgpt',
    transcript: `we have a new person monday and nothing is written down lol
> What do they need on day one?
laptop, the 1password vault, linear, github. oh and the harbour visit on day 3, everybody does the harbour visit, you need to SEE a captain curse at the app
> Who owns it?
me I guess. Priya. put "Priya"`,
    capture: {
      topic: 'First week at Harborlight',
      workspace: 'handbook',
      page_type: 'guide',
      tags: ['onboarding'],
      source_client: 'chatgpt_voice',
      summary: 'What a new colleague gets and does in the first week. Priya owns this list.',
      specifics_and_numbers: [
        'Day 1: laptop, 1Password vault, Linear and GitHub access',
        'Day 3: harbour visit, watching a captain use the app',
      ],
      verbatim_excerpts: ['You need to SEE a captain curse at the app.'],
    },
    askedLater: [{ question: 'new colleague laptop 1password', fact: 'Day 1' }],
  },
  {
    id: 'weather',
    with: 'chatgpt',
    transcript: `when its windy captains cancel by phone and we find out from angry guests
could the app do it. wind over 6 beaufort -> ask captain "cancel today?"
> Which forecast? The German weather service, DWD, publishes open data.
DWD yes free. check at 6am and again at 10. refunds automatic if captain says yes. NOT automatic cancel, captain decides, they will murder us otherwise`,
    capture: {
      topic: 'Weather cancellations',
      workspace: 'product',
      page_type: 'spec',
      tags: ['weather', 'refunds'],
      source_client: 'chatgpt_voice',
      summary: 'The app watches the forecast and asks the captain whether to cancel. It never cancels by itself.',
      decisions: [
        { decision: 'Ask the captain when wind is forecast above 6 Beaufort', rationale: 'The captain is responsible for the boat and must decide.' },
        { decision: 'Refund guests automatically once the captain confirms', rationale: 'Guests should not have to call.' },
      ],
      rejected_alternatives: [{ option: 'Cancel automatically', reason_rejected: 'Captains would not accept it.' }],
      specifics_and_numbers: ['Forecast source: DWD open data', 'Checks at 06:00 and 10:00'],
    },
    askedLater: [
      { question: 'wind limit for asking captain to cancel', fact: '6 Beaufort' },
      { question: 'which forecast service DWD', fact: 'DWD open data' },
    ],
  },
  {
    id: 'deploy',
    with: 'claude',
    transcript: `how did we roll back last time?? prod is weird
> You told me: fly releases, then fly deploy with the old image.
right. write that down properly. steps:
fly releases --app harborlight-api
fly deploy --app harborlight-api --image <old>
then check /health, then post in #ops
and NEVER roll back past a migration, ask tomas`,
    capture: {
      topic: 'Rolling back the booking API',
      workspace: 'engineering',
      page_type: 'runbook',
      tags: ['deploy', 'ops'],
      source_client: 'claude_code',
      summary:
        'How to return the booking API to an earlier release.\n\n```bash\n## 1. find the last good image\nfly releases --app harborlight-api\n## 2. deploy it\nfly deploy --app harborlight-api --image "$OLD_IMAGE"\n```\n\nThen check `/health` and post in #ops.',
      specifics_and_numbers: ['Never roll back past a database migration without asking Tomás'],
    },
    askedLater: [{ question: 'rollback fly deploy old image', fact: 'fly releases --app harborlight-api' }],
  },
  {
    id: 'hamburg',
    with: 'claude',
    transcript: `notes from hamburg fair: talked to Jürgen Müller (Hafenrundfahrt Müller GmbH, 3 boats), Łucja from Gdańsk, and a guy from Tromsø w/ whale tours
Müller wants invoices in german + the Kleinunternehmer thing
Łucja: przelewy24 payments or nothing`,
    capture: {
      topic: 'Hamburg boat fair: leads',
      workspace: 'sales',
      tags: ['leads'],
      source_client: 'claude_mobile',
      summary: 'Three operators at the Hamburg fair want to try Harborlight, each with one thing missing.',
      specifics_and_numbers: [
        'Jürgen Müller, Hafenrundfahrt Müller GmbH, 3 boats: needs German invoices with the Kleinunternehmer note',
        'Łucja Wiśniewska, Gdańsk: needs Przelewy24 payments',
        'Whale tours in Tromsø: needs wind limits per boat',
      ],
    },
    askedLater: [
      { question: 'Müller', fact: 'German invoices' },
      { question: 'Gdańsk', fact: 'Przelewy24' },
      { question: 'Tromsø', fact: 'wind limits per boat' },
    ],
  },
  {
    id: 'yokohama',
    with: 'chatgpt',
    transcript: `横浜の遊覧船の会社と話した。予約は電話だけ。日本語の画面が必要。
支払いはコンビニ払いが必須だって`,
    capture: {
      topic: '横浜の遊覧船',
      workspace: 'sales',
      tags: ['leads'],
      source_client: 'chatgpt_voice',
      summary: '横浜の遊覧船の会社は電話だけで予約を受けている。日本語の画面とコンビニ払いがあれば試したいと言っている。',
      open_questions: ['コンビニ払いはStripeで使えるか'],
    },
    askedLater: [{ question: 'コンビニ払い', fact: '日本語の画面' }],
  },
  {
    id: 'yokohama-2',
    with: 'chatgpt',
    transcript: `大阪の水上バスの会社からも連絡が来た。団体予約が中心。`,
    capture: {
      topic: '大阪の水上バス',
      workspace: 'sales',
      tags: ['leads'],
      source_client: 'chatgpt_voice',
      summary: '大阪の水上バスの会社は団体予約が中心で、四十人以上の予約をまとめて管理したいと言っている。',
    },
    askedLater: [{ question: '団体予約', fact: '四十人以上' }],
  },
];

/** A later chat that belongs on a page that already exists. */
export const FOLLOW_UP = {
  topic: 'Weather cancellations: wind limit per boat',
  workspace: 'product',
  tags: ['weather'],
  source_client: 'claude_mobile',
  summary: 'The wind limit for weather cancellations should be set per boat, because a RIB and a steel ferry are not the same.',
  decisions: [{ decision: 'Let captains set the wind limit per boat, default 6 Beaufort', rationale: 'Asked for at the Hamburg fair.' }],
};

/** A recap with nothing in it. Distral asks for more instead of saving it. */
export const THIN_CHAT = { topic: 'Quick chat', summary: 'We talked about boats.', source_client: 'claude_mobile' };
