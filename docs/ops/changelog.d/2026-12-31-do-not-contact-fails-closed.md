## 2026-12-31: Affiliate Studio: a do-not-contact list that cannot be read stops the customer search

- "Find their social accounts" ignored an error while reading the do-not-contact list and carried on as if
  the list were empty. It now stops, says why, and keeps the queue for the next press.
- The list is read page by page to its end. One request returns only the API's page cap.
- Consent, do-not-contact and team are checked again just before every batch of searches (name, email
  username and follower count) and before profiles go to the AI model. Before, a customer listed after being
  queued could still be searched.
- An address typed into the list with capital letters now counts. The scan compared it exactly before.
- A search already sent to the provider is not recalled.
