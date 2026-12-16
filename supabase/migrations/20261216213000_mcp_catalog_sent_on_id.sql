-- A vendor's send tool that returns a message id ONLY once the message has
-- gone. SILO's generic rule refuses an id that never says "sent" (a saved
-- draft has one too), so every Gmail send -- whose send_message answers
-- { id, threadId } and no label -- was recorded "not confirmed" and a person
-- had to mark it sent by hand. Which tools keep that promise is a fact about
-- the VENDOR, so it is data on the catalog row, beside `offers`.
alter table public.silo_mcp_catalog
  add column if not exists sent_on_id text[] not null default '{}';

comment on column public.silo_mcp_catalog.sent_on_id is
  'Tool names whose returned message id alone proves the message was sent (the vendor''s documented contract). A denial in the reply (draft, queued, failed) still refuses. silo-action-run vendorSendProof.';

-- Gmail: "Sends a new email message immediately ... Returns a Message object
-- with the id, threadId" (Gmail MCP send_message). Drafts are create_draft.
update public.silo_mcp_catalog
   set sent_on_id = array['send_message']
 where slug = 'gmail' and not ('send_message' = any(sent_on_id));
