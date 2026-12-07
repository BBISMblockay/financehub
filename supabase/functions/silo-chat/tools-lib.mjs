// Ask SILO's tool definitions.
//
// WHY THESE LIVE IN THEIR OWN FILE (2026-12-07). Tool definitions are part of
// the CACHED PREFIX: the provider renders tools -> system -> messages, so the
// first cache_control breakpoint covers them. silo-chat-prompt-warm has to
// send the same bytes a real question sends, or the entry it writes is one no
// question ever reads -- so both functions build their tool list from this one
// file instead of two copies that drift.
//
// A shared import is bundled into each function that imports it, so a change
// here means BOTH silo-chat and silo-chat-prompt-warm need deploying. The warm
// function does not trust that: it compares its own prefix hash with the hash
// real questions recorded, and skips (recording the mismatch) rather than
// paying for an entry nobody will read. That check is what makes a stale deploy
// visible instead of expensive.

export const TOOLS = [
  {
    name: 'run_sql',
    description: 'Execute a single read-only Postgres SELECT or WITH statement against the SILO database. Returns { evidence_scope, rows }: evidence_scope is derived from your statement and the schema map and states what the rows are and are NOT restricted to -- which platform/campaign/channel/location values it is narrowed TO, which it EXCLUDES, which are broken out per value or pooled together, which dimensions the relation has no column for at all, what the date predicates actually bound (a window only when both ends are), and whether the result hit the per-page row cap. Read it before using a figure; it is what stops a number being published under a label the query never supported. Automatically scoped to the asking user\'s own company via row-level security.',
    input_schema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'A single SELECT or WITH statement, no semicolon.' },
      },
      required: ['query'],
    },
  },
  {
    name: 'run_silo_report',
    description: "Run one of SILO's own reports (listed under \"SILO reports\" in your instructions) for the asking user's company and get its rows. These are the definitions SILO stands behind: the same queries the Reports page and dashboards run, each reconciled by an independent check. Use this FIRST whenever a listed report produces the figure the question asks for; use run_sql only for what no report covers. Returns { silo_report, results }, where each result carries the same evidence_scope as run_sql. Pass only the parameters the report declares; omitted ones use the report's default.",
    input_schema: {
      type: 'object',
      properties: {
        report: { type: 'string', description: 'The report id from the SILO reports list (its exact title also works).' },
        parameters: {
          type: 'object',
          description: 'Values for the report\'s declared parameters, keyed by parameter key, e.g. {"date_from": "2026-09-01", "date_to": "today-1d"}.',
        },
      },
      required: ['report'],
    },
  },
  {
    name: 'describe_relations',
    description: "Get the FULL schema-map card -- every column with its type, the curated business meaning, and the MEASURED date coverage -- for tables or views you are already working with. The map in your system prompt only carries full columns for the handful of relations that matched the question's own wording; everything else is a one-line entry, and an investigation reliably ends up somewhere the opening question never named. Call this the moment you are about to query, join or draw a conclusion from a relation you only have a one-liner for -- especially before any claim about what a relation does or does not contain, or how far back it goes. Ask for the relations you are ACTUALLY using; it is not a browser. Up to 6 names per call, 3 calls per question.",
    input_schema: {
      type: 'object',
      properties: {
        relations: {
          type: 'array',
          items: { type: 'string' },
          description: 'Exact table/view names as they appear in the database map, up to 6.',
        },
      },
      required: ['relations'],
    },
  },
  {
    name: 'find_relations',
    description: "Search the WHOLE database for tables and views by topic, and get a one-line entry with every column name for each match. The index in your instructions carries only the relations this workspace has queried before -- the database has many more. Use this the moment a question needs something the index does not cover, INSTEAD of guessing a table name and instead of concluding SILO holds no such data. Pass the words of the question (\"refunds\", \"landed cost\", \"email campaign\"); it matches relation names, curated keywords, descriptions AND column names, so a term that is really a column still finds its table. Then call describe_relations on what you are going to use, for its types, meaning and measured date coverage.",
    input_schema: {
      type: 'object',
      properties: {
        terms: {
          type: 'array',
          items: { type: 'string' },
          description: 'Words or phrases from the question, e.g. ["refund", "return reason"].',
        },
      },
      required: ['terms'],
    },
  },
  {
    name: 'save_note',
    description: 'Record a piece of taught knowledge so future questions account for it. Use category "brand" for foundational brand identity/voice/positioning (e.g. a tagline, target customer, brand personality). Use category "general" (the default -- omit it) for a specific correction/fact about the data (e.g. "Pin of Month is a one-time monthly drop, not a restock signal"). Restricted to users with Ask SILO management access (exec/owner-tier, or anyone specifically granted access) -- the insert is RLS-gated, not something this tool bypasses.',
    input_schema: {
      type: 'object',
      properties: {
        note: { type: 'string', description: 'The fact/correction to remember, written as a standalone sentence future questions can rely on.' },
        category: { type: 'string', enum: ['general', 'brand', 'strategy'], description: 'Defaults to "general" if omitted. Use "brand" for foundational brand identity/voice, "strategy" for forward-looking direction the business has decided on (entering a category, a growth target, stepping back from a line), and "general" for a specific fact or correction.' },
        effective_until: { type: 'string', description: 'Optional horizon for a strategy note as YYYY-MM-DD, e.g. "2027-12-31" for a 2027 push. Omit for open-ended direction. Only meaningful with category "strategy" -- facts and brand identity do not expire the same way.' },
      },
      required: ['note'],
    },
  },
  // Anthropic's hosted server tool -- runs entirely on Anthropic's own
  // infrastructure. No client-side execution: the search (and its result
  // block) happens inside the same Messages API response, so the round-trip
  // loop below never sees or handles this tool by name. max_uses caps one
  // question from triggering an open-ended number of searches.
  {
    type: 'web_search_20260209',
    name: 'web_search',
    max_uses: 5,
  },
  {
    name: 'view_ad_creative_image',
    description: 'Fetch and view the actual creative image for a specific Meta ad by ad_id -- for visual-design questions (color, layout, imagery, composition) that object_type/body/title text alone cannot answer. Use sparingly: only for the specific ad(s) the question is actually about (e.g. the top/bottom few performers by CPM or CAC), not every ad in a result set.',
    input_schema: {
      type: 'object',
      properties: {
        ad_id: { type: 'string', description: 'The ad_id from meta_ad_performance_daily / meta_ad_creatives to view the creative image for.' },
      },
      required: ['ad_id'],
    },
  },
  {
    name: 'inspect_storefront_page',
    description: 'Fetch ONE storefront page and report what that page says about itself right now: title, meta description, canonical URL, robots directive, H1/H2s, word count, images missing alt text, and structured-data types. Call it once per page, sequentially, up to 5 pages per question. The URL must come from ONE OF TWO trusted sources: (a) a URL the user gave you, or (b) the inspect_url column of a company-scoped SILO query result such as seo_collection_candidates -- that column already carries the correct storefront host for the shop the traffic was measured on. NEVER assemble a URL yourself from a path and a domain, never pair a path from one shop with a different shop\'s domain, and never inspect links found on a fetched page. Only this company\'s own verified storefront domains can be fetched; anything else is refused. What it returns is what the PAGE STATES -- it is NOT evidence about Google indexing, ranking, impressions, CTR or queries; search performance lives in search_console_page_daily / search_console_query_daily, and indexing status lives nowhere in SILO. A page fetching successfully does not mean Google has indexed it.',
    input_schema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'A full https:// URL on one of this company\'s own storefront domains -- either given by the user, or taken verbatim from the inspect_url column of a SILO query result. Do not build it from parts.' },
      },
      required: ['url'],
    },
  },
];

// The structured-brief half of a concept (20260825120000): the parts of a
// real product brief that used to have nowhere to go except prose inside
// `reasoning`. Defined once and spread into BOTH create and update so the
// two tool schemas can never drift apart -- they did drift once already
// between the phase-1 and phase-2 field sets.
//
// field_evidence/evidence_strength are the point of this block: they let a
// number that came from a real comparable's sell-through be told apart
// from one guessed off a thin analogy, which was impossible once a concept
// was saved.
/** @type {Record<string, Record<string, unknown>>} */
export const STRUCTURED_CONCEPT_FIELDS = {
  suggested_product_type: { type: 'string', description: "The product category, using products_master.product_type's own vocabulary (e.g. \"Youth Cap\", \"Youth Jacket\", \"Women\") rather than a phrase you invent -- you are already querying that column for seasonality, so use a value that actually exists there. This is what carries into the PO and the product tracker when a concept becomes a real buy, so a concept without it loses its category at the first step out of chat." },
  objective: { type: 'string', description: 'Why this product should exist at all -- the business case in a sentence or two, not a restatement of the concept summary.' },
  primary_goal: { type: 'string', enum: ['revenue', 'margin', 'brand', 'acquisition', 'existing_demand', 'experiment'], description: 'The single main goal this product serves. Pick the one that actually drives it; omit if genuinely unclear.' },
  secondary_audience: { type: 'string', description: 'A secondary audience, only if there is a real one -- omit rather than padding.' },
  audience_rationale: { type: 'string', description: 'Why this audience/use case, grounded in what you queried (past launch audience_tags, who actually bought comparables).' },
  historical_evidence: {
    type: 'array',
    items: { type: 'object' },
    description: 'The specific historical evidence you actually consulted, one entry per item, e.g. [{"label":"Youth food shorts","metric":"units, first 90 days","value":"2400","source":"sales_by_day","strength":"strong"}]. Only real queried results belong here -- never invent an entry to make the list look fuller, and leave the array out entirely if nothing comparable exists.',
  },
  evidence_strength: { type: 'string', enum: ['strong', 'moderate', 'early'], description: 'Overall qualitative confidence in the concept: "strong" = direct historical SKU/sales evidence; "moderate" = reasonable inference from adjacent data; "early" = mostly thesis, comparables are weak or absent. Never express this as a percentage -- the column rejects one.' },
  buy_rationale: { type: 'string', description: 'Why suggested_qty is that number and not another -- name the comparable and the figure it came from.' },
  supply_notes: { type: 'string', description: 'Production/lead-time considerations for this factory and product type.' },
  supply_constraints: { type: 'string', description: 'Known supply constraints or dependencies (MOQ, lead time vs. launch date, single-source risk).' },
  economics: { type: 'object', description: 'Unit economics where supported by data, e.g. {"unit_cost":12.40,"msrp":48,"gross_margin_pct":74,"inventory_investment":22320,"revenue_expectation":86400}. Omit ANY key you cannot ground -- a missing key means "unavailable" and is the correct output; a guessed cost is not.' },
  forecast: { type: 'object', description: 'Three-scenario forecast with the assumption behind each, e.g. {"conservative":{"units":900,"revenue":43200,"assumptions":"..."},"base":{...},"upside":{...}}. State the assumption that separates the scenarios, not just three numbers.' },
  creative_story: { type: 'string', description: 'The core creative story -- distinct from marketing_angle (the one-line hook) and suggested_marketing_copy (draft copy).' },
  visual_direction: { type: 'string', description: 'Visual/design direction. Reference any attached inspiration images here when they informed it.' },
  brand_fit: { type: 'string', description: 'Why this fits the brand and customer, grounded in taught brand context rather than generic praise.' },
  risks: { type: 'array', items: { type: 'object' }, description: 'Risks and unknowns, e.g. [{"category":"data","detail":"no comparable launch has week-level revenue"}]. Categories worth using: data, comparable, assumption, dependency, timing, licensing, forecast.' },
  unknowns: { type: 'array', items: { type: 'object' }, description: 'Template fields you deliberately left blank and why, e.g. [{"field":"economics.unit_cost","why":"no prior PO for this factory + product type"}]. Fill this in rather than quietly omitting a field -- an explicit unknown is a valid, useful answer; a fabricated value is not.' },
  recommendation: { type: 'string', enum: ['proceed', 'proceed_with_changes', 'refine', 'hold', 'reject'], description: 'Your overall call on the concept.' },
  recommendation_reasoning: { type: 'string', description: 'Concise reasoning for that call -- two or three sentences.' },
  next_decision: { type: 'string', description: 'The next HUMAN decision needed to move this forward, e.g. "Approve opening buy", "Confirm factory", "Wait for the Snack Shack actuals". Always fill this in -- a concept with no identified next decision is not finished.' },
  field_evidence: {
    type: 'object',
    description: 'Per-field evidence classification, keyed by the concept column name, e.g. {"suggested_qty":{"class":"RECOMMENDATION","strength":"moderate","note":"derived from youth cap 90-day sell-through"},"title":{"class":"INPUT"}}. class is one of INPUT (the user told you), DATA (a real queried SILO figure), ASSUMPTION (needed for planning, not directly supported), RECOMMENDATION (your own derived judgment). Classify at least the values a reviewer would question -- suggested_qty, suggested_launch_date, suggested_factory_id, and anything in economics/forecast.',
  },
  provenance: {
    type: 'array',
    items: { type: 'object' },
    description: 'What backed each significant claim, so "why did SILO recommend 1,800 units?" is answerable later, e.g. [{"claim":"suggested_qty","tables":["sales_by_day","launch_calendar"],"date_range":"2025-09-01..2026-08-01","metrics":["units_90d"],"skus":["YTH-CAP-001"],"note":"..."}]. Record the source tables and date ranges you actually queried -- not raw SQL.',
  },
};

// The launch-plan fields that define phase 2. Writing any of them is what
// moves a concept from 'core_draft' to 'full_brief' (20260825140000) --
// phase is inferred from content rather than asserted, so the row can
// never claim a completeness it does not have.
export const PHASE_2_FIELDS = [
  'suggested_size_breakdown', 'suggested_channel_split', 'suggested_marketing_spend',
  'suggested_weekly_revenue_projection', 'suggested_email_sms_plan',
  'suggested_marketing_copy', 'economics', 'forecast',
];

// Column names accepted by update_product_concept, kept next to the schema
// so adding a field is a one-place change.
export const CONCEPT_UPDATABLE_FIELDS = [
  'title', 'concept_summary', 'marketing_angle', 'audience', 'audience_tags',
  'suggested_qty', 'suggested_factory_id', 'suggested_channels',
  'suggested_retail_dtc_notes', 'suggested_launch_date', 'suggested_launch_notes',
  'suggested_launch_time', 'suggested_size_breakdown', 'suggested_channel_split',
  'suggested_marketing_spend', 'suggested_weekly_revenue_projection',
  'suggested_email_sms_plan', 'suggested_marketing_copy',
  'reasoning', 'notes', 'reference_image_urls', 'parent_concept_id',
  ...Object.keys(STRUCTURED_CONCEPT_FIELDS),
  'revision_note',
];

// Product Concepts write tools -- appended to the request's tool list
// whenever conceptsEnabled is true (see above). Deliberately narrow, single-
// purpose inserts/updates against product_concepts, same philosophy as
// save_note: no general-purpose write tool, one tool per real action.
// Reads don't need a dedicated tool -- product_concepts_v is just another
// view run_sql can already query.
export const PRODUCT_CONCEPT_TOOLS = [
  {
    name: 'create_product_concept',
    description: 'Create a new draft product concept -- the first artifact in the product-generation flow, before any PO exists. Call this once you and the user have landed on enough of a direction to draft (title + at least a rough angle/qty), not on the very first message. This is the phase 1 (fast core draft) call -- leave suggested_size_breakdown/suggested_channel_split/suggested_marketing_spend/suggested_weekly_revenue_projection/suggested_email_sms_plan/suggested_marketing_copy/suggested_launch_time unset here even if you could guess at them; those are phase 2 fields, filled in later via update_product_concept only after the user asks to build out the full launch-plan brief. After creating it, show the user the draft clearly and ask whether they want the full plan built out next.',
    input_schema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Working product title/name.' },
        concept_summary: { type: 'string', description: 'One or two sentence pitch of the idea.' },
        marketing_angle: { type: 'string', description: 'The creative story/angle, in the style of launch_calendar.marketing_angle.' },
        audience: { type: 'string', description: 'Free-text audience description.' },
        audience_tags: { type: 'array', items: { type: 'string' }, description: 'Structured audience segment tags, in the style of launch_calendar.audience_tags.' },
        suggested_qty: { type: 'integer', description: 'Suggested buy quantity, reasoned from comparable past launches -- cite what you compared it to in reasoning.' },
        suggested_factory_id: { type: 'string', description: 'UUID of a row in factories, chosen by looking at which factory has actually produced this product type before (query po_lines joined to po_headers). Omit if no clear precedent exists -- do not guess.' },
        suggested_channels: { type: 'array', items: { type: 'string' }, description: 'Suggested marketing channels, e.g. ["email","instagram","tiktok"].' },
        suggested_retail_dtc_notes: { type: 'string', description: 'Suggested retail vs. DTC/online split and why, grounded in locations.store_type sell-through for comparable products.' },
        suggested_launch_date: { type: 'string', description: 'Suggested launch date (YYYY-MM-DD), reasoned from products_master seasonality (peak_start_month/peak_end_month) for this product type when available.' },
        suggested_launch_notes: { type: 'string', description: 'Short note on why that timing.' },
        suggested_launch_time: { type: 'string', description: 'Suggested day-of-week and time-of-day for the launch (e.g. "Thursday 9:00am PT"), reasoned from when comparable past launches actually went live if that pattern is visible, otherwise a reasonable default with the assumption stated.' },
        suggested_size_breakdown: { type: 'object', description: 'Units by size, e.g. {"S":40,"M":120,"L":100,"XL":40} -- should sum to suggested_qty. Ground it in the historical size curve of a comparable past product (shopify_order_lines or po_lines.variant_title_snapshot), not an even split.' },
        suggested_channel_split: { type: 'object', description: 'Percentage allocation across DTC channels and retail, e.g. {"meta_ads":25,"tiktok_ads":20,"amazon":15,"retail_wholesale":40} -- should sum to ~100. Ground it in shopify_orders_v channel mix and marketing_kpis_daily platform efficiency for comparable past launches.' },
        suggested_marketing_spend: { type: 'object', description: 'Recommended marketing spend in dollars by platform, e.g. {"meta_ads":5000,"tiktok_ads":3000}. Ground it in marketing_kpis_daily spend/CAC/MER for comparable past launches -- should be consistent with suggested_channel_split, not sized independently of it.' },
        suggested_weekly_revenue_projection: { type: 'array', items: { type: 'object' }, description: 'Revenue projected by week per channel for the first several weeks post-launch, e.g. [{"week":1,"channel":"dtc_web","revenue":8000}, ...]. Ground it in a comparable launch\'s actual week-over-week revenue shape where available; if none has week-level granularity, say so and give a clearly-labeled rough estimate instead.' },
        suggested_email_sms_plan: { type: 'array', items: { type: 'object' }, description: 'The email/SMS cadence and strategy around the launch, e.g. [{"channel":"email","timing":"T-7","theme":"teaser"},{"channel":"sms","timing":"T0","theme":"launch alert"}].' },
        suggested_marketing_copy: { type: 'string', description: 'A draft of actual marketing copy for the launch (headline + short body), not just the one-line marketing_angle -- grounded in brand voice/silo_chat_notes.' },
        reasoning: { type: 'string', description: 'The overall rationale, naming the specific comparable launches/data queried and any outside trend/competitor context pulled via web_search -- this is what a reviewer sees to judge the suggestion, and what next cycle’s generation should be able to learn from. Label web-sourced context as external, per the internal-vs-web-data rule.' },
        reference_image_urls: { type: 'array', items: { type: 'string' }, description: 'Public URLs of reference/inspiration images the user attached in this conversation, if any -- pass through exactly what you saw, do not invent URLs.' },
        parent_concept_id: { type: 'string', description: 'For a collection (multiple products sharing one brief, e.g. a licensed collab): the id of the parent concept this product belongs to. Omit entirely for a standalone product or for the parent concept itself -- only set this on a per-product child concept.' },
        ...STRUCTURED_CONCEPT_FIELDS,
      },
      required: ['title'],
    },
  },
  {
    name: 'update_product_concept',
    description: 'Revise an EXISTING concept in place -- always use this rather than creating a second concept when the user refines an idea you already drafted ("make the buy more conservative", "move it to November", "make this retail only"). Every update automatically creates a numbered revision preserving the prior state, so refining costs nothing and loses nothing. Only pass the fields that changed, plus a one-line revision_note describing the change.',
    input_schema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'The product_concepts.id to update.' },
        revision_note: { type: 'string', description: 'One line describing this change, e.g. "Reduced opening buy based on historical velocity." Saved onto the revision this update creates -- always pass it so the concept has a readable history.' },
        title: { type: 'string' },
        concept_summary: { type: 'string' },
        marketing_angle: { type: 'string' },
        audience: { type: 'string' },
        audience_tags: { type: 'array', items: { type: 'string' } },
        suggested_qty: { type: 'integer' },
        suggested_factory_id: { type: 'string' },
        suggested_channels: { type: 'array', items: { type: 'string' } },
        suggested_retail_dtc_notes: { type: 'string' },
        suggested_launch_date: { type: 'string' },
        suggested_launch_notes: { type: 'string' },
        suggested_launch_time: { type: 'string' },
        suggested_size_breakdown: { type: 'object' },
        suggested_channel_split: { type: 'object' },
        suggested_marketing_spend: { type: 'object' },
        suggested_weekly_revenue_projection: { type: 'array', items: { type: 'object' } },
        suggested_email_sms_plan: { type: 'array', items: { type: 'object' } },
        suggested_marketing_copy: { type: 'string' },
        reasoning: { type: 'string' },
        notes: { type: 'string' },
        reference_image_urls: { type: 'array', items: { type: 'string' } },
        parent_concept_id: { type: 'string' },
        ...STRUCTURED_CONCEPT_FIELDS,
      },
      required: ['id'],
    },
  },
  {
    name: 'approve_product_concept',
    description: 'Mark a draft product concept approved -- the human sign-off gate. Only call this when the user has explicitly confirmed approval (e.g. "approve it", "looks good, approve"), never on your own judgment or because the draft looks complete. Requires purchasing write access (the same access PO Builder requires); if the caller lacks it, tell them plainly rather than retrying.',
    input_schema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'The product_concepts.id to approve.' },
      },
      required: ['id'],
    },
  },
];
