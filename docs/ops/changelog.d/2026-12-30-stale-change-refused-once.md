## 2026-12-30 — An out-of-date change is refused at once

Approving a bill, marking one paid, receiving a shipment, handing work over and 18 more actions refuse a change made from
an out-of-date view. The refusal used an error code the API layer retries forever, so the page hung and the call kept
running in the database. They now answer at once with what changed.
