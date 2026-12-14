## Today: live figures (20261214160000)

`silo_today_pulses` holds declared SELECTs, one for each business area. Each row of a pulse's result is one figure in the band at the top of Today: `sort, label, value, format ('usd'|'count'), note, at, banner_word`. A pulse runs as the reader through `chat_run_readonly_query`, with `{{company}}` filled in.

A pulse is re-read whenever a live event (`silo_today_events`) lands in its area. A figure that moves ticks in place. When a figure carries a `banner_word`, the move is also announced as a banner ("+3 orders · +$214 net sales").

The shipped `sales` pulse shows four figures:
- net sales today, from `sales_by_day`, which the Shopify order webhook rebuilds;
- orders today, from `shopify_orders`, counted in the company's own day;
- the same weekday last year, as a whole day;
- yesterday.

A workspace's own row overrides the shipped one. Only a migration can write to the table: it has the same query guard as `silo_today_checks` and no write policy.
