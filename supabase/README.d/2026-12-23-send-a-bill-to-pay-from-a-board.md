## A followed-up bill can go to bill pay (`20261223200000`)

- `20261223200000_send_a_bill_to_pay_from_a_board.sql`: the bill's `waiting_query` says when the bill was sent to bill
  pay and, until it was, names the catalog action `forward_bills` where `company_settings` has a provider and inbox.
