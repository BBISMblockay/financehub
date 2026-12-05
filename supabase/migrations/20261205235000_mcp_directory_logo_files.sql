-- The directory draws the vendor's own logo, not its initials.
--
-- 20261205073000 gave the catalog a single SVG path and a colour, drawn white
-- on a brand-coloured square. Every row shipped with the colour and NONE with
-- a path, so every tile in the live directory is a lettered square -- which is
-- what a person sees first and reads as a placeholder (Blake 2026-12-05:
-- "Would like to use these servers logos not just a letter for directory
-- design").
--
-- A real mark is often several shapes in several colours, which one path in a
-- 24x24 box cannot hold. So a row may now name an image file SILO SHIPS AND
-- SERVES ITSELF, under v2/mcp-logos/. Held, never hot-linked: no request
-- leaves the page for a vendor's server, and nothing on the page changes when
-- a vendor redesigns or moves an asset.
--
-- The column holds a BARE FILENAME, not a path or a URL. The page prepends the
-- directory it serves them from, so a row can name no other location: not a
-- parent directory, not another origin, not a data: URL. mark_path stays as
-- the second choice and the lettered square as the last, so a row with no
-- mark at all still renders.

alter table public.silo_mcp_catalog
  add column if not exists icon_file text;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.silo_mcp_catalog'::regclass
      and conname = 'silo_mcp_catalog_icon_file_name'
  ) then
    alter table public.silo_mcp_catalog
      add constraint silo_mcp_catalog_icon_file_name
      check (icon_file is null or icon_file ~ '^[a-z0-9][a-z0-9-]{0,48}\.(svg|png)$');
  end if;
end $$;

comment on column public.silo_mcp_catalog.icon_file is
  'The bare filename of the vendor''s logo, as SILO ships it under v2/mcp-logos/ -- e.g. ''notion.svg''. The page prepends that directory, so this can only ever name a file SILO serves: no path, no origin, no data URL. Null falls back to mark_path, and then to a lettered square. 20261205235000.';

-- Fill it for every vendor whose own mark could be obtained as an image SILO
-- can hold. Each file was taken from the vendor's own published asset or from
-- the CC0 simple-icons set, and each was rendered and looked at before it was
-- committed. Recharge is deliberately absent: it serves no icon we could
-- fetch, so its tile stays lettered -- which is the fallback working, not a
-- gap to paper over.
update public.silo_mcp_catalog as c
   set icon_file = v.icon_file,
       updated_at = now()
  from (values
    ('amplitude',   'amplitude.svg'),
    ('atlassian',   'atlassian.svg'),
    ('attentive',   'attentive.png'),
    ('clickup',     'clickup.svg'),
    ('close',       'close.svg'),
    ('customerio',  'customerio.svg'),
    ('dropbox',     'dropbox.svg'),
    ('expensify',   'expensify.svg'),
    ('gmail',       'gmail.svg'),
    ('gorgias',     'gorgias.png'),
    ('linear',      'linear.svg'),
    ('loopreturns', 'loopreturns.png'),
    ('loops',       'loops.svg'),
    ('mailchimp',   'mailchimp.svg'),
    ('netlify',     'netlify.svg'),
    ('notion',      'notion.svg'),
    ('paypal',      'paypal.svg'),
    ('plaid',       'plaid.svg'),
    ('postscript',  'postscript.png'),
    ('ramp',        'ramp.png'),
    ('rebuy',       'rebuy.png'),
    ('resend',      'resend.svg'),
    ('sentry',      'sentry.svg'),
    ('shipbob',     'shipbob.png'),
    ('shortcut',    'shortcut.svg'),
    ('skio',        'skio.png'),
    ('smile',       'smile.png'),
    ('stripe',      'stripe.svg'),
    ('twilio',      'twilio.svg'),
    ('vercel',      'vercel.svg'),
    ('webflow',     'webflow.svg'),
    ('yotpo',       'yotpo.png'),
    ('zapier',      'zapier.svg')
  ) as v(slug, icon_file)
 where c.slug = v.slug
   and c.icon_file is distinct from v.icon_file;

-- The page reads the directory through this view, so it has to carry the new
-- column. DROPPED and recreated rather than replaced: `create or replace view`
-- may only ADD columns at the END, and a view another migration has already
-- widened cannot be appended to at all -- the failure that cost 20261205073000
-- a defect of its own. Dropping and recreating puts the column where it
-- belongs, next to the other mark columns, and the grant is restated because
-- dropping the view takes its grants with it.
drop view if exists public.silo_mcp_catalog_v;

create view public.silo_mcp_catalog_v
with (security_invoker = true) as
select c.slug,
       c.name,
       c.category,
       c.server_url,
       c.sign_in_route,
       c.mark_path,
       c.mark_hex,
       c.icon_file,
       c.docs_url,
       c.sort
  from public.silo_mcp_catalog c
 where c.active
   and c.native_provider is null
 order by c.sort, c.name;

comment on view public.silo_mcp_catalog_v is
  'The directory as the Tools overlay lists it: active catalog rows that no native SILO integration already covers. A natively covered vendor is deliberately absent -- it is offered from its own integration row, for actions only. icon_file names the logo SILO itself serves. 20261205235000.';

grant select on public.silo_mcp_catalog_v to authenticated;
