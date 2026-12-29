## 2026-12-29: Ask SILO checks an answer's figures before showing it

- A live answer gave a unit total that was out by exactly 1,000. The report returned a row a day and no total, the small model added the rows itself, and nothing compared the answer with them.
- A result now carries the sum of each column known to add up (`column_totals`). A column that may count something twice (distinct customers, a period total repeated on each row, a result with its own total row), or that is a largest, an average or a ratio, or a result cut off at the row cap, has none, and a sum of it is not accepted either.
- On the small model, each figure of 1,000 or more must be in a result or be a plain sum or difference of one, and each weekday must be right for its date. One that is not goes back to be written again once, then to the full model. If no one can write it again, the answer says which figure or date is not confirmed.
- Not checked: percentages, figures under 1,000, a right figure under a wrong label, and the full model's own answers.
