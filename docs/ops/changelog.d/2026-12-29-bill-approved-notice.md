## 2026-12-29: The requester hears that a bill was approved

- The person who raised a payment request gets a bell item, "Vendor · $125.00 was approved", under My items. Not when they approved it themselves, not when a paid one is reopened, and it never says paid. Off until a workspace has `entities.meta.bill_approved_notice = 'on'` (`20261229173000`).
- Its link opens for them. Request Manager sends departments other than exec, finance and logistics to Home, which also broke "needs more information from you". A link to a request that person raised now opens that one request, to read, with no queue, no processing fields and no buttons that change it (`data-own-record` in `dept-guard.js`).
