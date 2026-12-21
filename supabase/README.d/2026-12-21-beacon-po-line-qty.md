## Beacon PO line quantities (20261221030000)

`beacon_save_po_line_qty(p_po, p_lines)` changes quantities on an existing PO's lines as the person (SECURITY INVOKER). Each line carries the quantity the person reviewed; a line that changed since is refused (40001). `retail_value` is recomputed as `qty * retail_price`, as PO Builder's line save does. The canvas then runs PO Builder's own Pipeline sync. The `edit_po_lines` row is canvas, gated by `beacon_create_pilot_edit_po_lines()` (Test Company pilot), with the previous gate kept in `service_args.beacon_pilot_previous_gate`.
