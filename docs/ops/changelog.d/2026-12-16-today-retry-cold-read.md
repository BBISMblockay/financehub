## 2026-12-16 -- Today: a cold read that times out is tried once more

Every Today read (checks, watch offers, their tests) now retries once when the database cancels it on
the statement timeout. A large table read cold (the new-customers watch: 8.4 s cold, 0.25 s warm as a
member) otherwise showed "could not be read" to the first person of the day. One retry, never a loop.
