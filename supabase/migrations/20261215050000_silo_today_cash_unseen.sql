-- Today: the cash -> money owed hand-off no longer says "no bank connected"
-- when the reader simply cannot see one.
--
-- The hand-off runs as the reader, under RLS. A person whose role cannot read
-- bank accounts sees zero of them, exactly as a workspace with none connected
-- does; the query cannot tell the two apart, so it must not claim either.
-- Both now read "cash not stated": no balance can be read beside the bills.
-- Shipped row only (company_entity_id null); a workspace's own row is its own.
update public.silo_area_handoffs
   set query = replace(replace(query,
         $o$then 'no bank connected'$o$,
         $n$then 'cash not stated'$n$),
         $o$'No bank account is connected, so bills are paid without a cash figure beside them.'$o$,
         $n$'No bank balance can be read here, so bills are paid without a cash figure beside them.'$n$)
 where company_entity_id is null
   and from_area = 'cash' and to_area = 'ap';
