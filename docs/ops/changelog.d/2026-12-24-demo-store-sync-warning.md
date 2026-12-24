## 2026-12-24: a demo workspace's store no longer turns every Shopify sync red

The app-review store cannot renew its sign-in where the sync runs, so every scheduled run ended red while all 24 real
stores synced, and a real failure would have looked the same. On a scheduled run of every store, a store failure in a
workspace flagged `company_settings.is_demo` is now a named warning. A real store's failure still fails the run, and so
does not being able to read the flag. A run started by hand, or aimed at one store or company, still fails for a demo store.
