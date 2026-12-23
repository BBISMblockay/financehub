## Built-in dashboards: wrong and blank numbers (2026-12-23)

Found by running every tile of the five boards on live data. `20261223060000` fixes, applied on merge:

- Open purchase orders shows the current ETA and what the shipments say. The tiles listed both; the report returned neither.
- Overdue orders counts days from the company's date, not UTC (one day too many every evening Pacific).
- Weeks of cover shows cover over the product types that sell. It was blank whenever one type with stock had no sales.
- Inventory by product type and by SKU show units sold; both named a column their query does not have.
- Sales by Channel groups unmapped Shopify app numbers as "Other apps".
- Email and SMS rates are blank for a campaign sent before the window, or an automation whose deliveries mostly were, instead of reading 595,586%.

Dashboards people copied keep their own tiles; the report fixes reach them, the tile fixes do not.
