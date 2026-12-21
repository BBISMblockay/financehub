## Beacon remaining actions (20261221010000)

- `beacon_save_po_line_costs(po, lines)`: PO Builder's line cost save for reviewed lines; compare-and-set, all or nothing, INVOKER.
- `beacon_receive_shipment(shipment, from_status, from_received, received, lines)`: Shipments' receive (status Received, received date, units per line), compare-and-set, INVOKER.
- `beacon_approve_payment_request(id, vendor, amount, due)`: approves only while the bill still has the reviewed vendor, amount and due date; clears the safeguard owed on `approve_payment_request`.
- Catalog rows `set_po_line_costs`, `receive_shipment`, `edit_marketing_item` (new) and `draft_customer_invoice`, `approve_payment_request` (re-pointed) are canvas rows behind `beacon_create_pilot_<cap>`.
