# Book2 — virtual pool league (development only)

Book1 remains the host and retains its existing name, real-life league and accounts. Book2 is a dedicated in-app league; Mong Off Simulator is its match engine. No release or production migration without explicit approval.

## Gameweeks
Mirror existing Book1 fixture generation: seeded circle method, no repeat opponents within a gameweek, six rounds, standard 12-player (36 fixtures) and reduced 10-player (30 fixtures). Reuse the existing signup, draw and gameweek administration UX where possible. Book2 gameweeks have independent IDs, signups, fixtures, standings and finals. A virtual fixture is linked to a unique match; only authoritative settled results may update it. Casual/practice matches never count. Use wins, rack differential, head-to-head and a decider as the existing ranking sequence; multiway ties require explicit resolution. Match length, finals format and prize rules must be confirmed against the current league format before activation.

## Chip reserve
50,000 virtual chips per participant per gameweek. An optional ring-fenced Book2 reserve accepts transfers from the existing chip balance. Casino actions cannot debit this reserve. Available reserve and committed entries are distinct. Entering a gameweek atomically debits the reserve (or an explicitly selected main balance) and credits a gameweek escrow. No automatic top-up or negative balance. Withdrawals of uncommitted reserve to main balance may be allowed; never withdraw committed entries. Cancellation returns each entry to its originating balance. All transfers/entries/refunds/settlements are idempotent, server validated, recorded in an append-only ledger and performed in a single transaction with row locks. No cash-out functionality or real-money purchase is added. No prize distribution until the format and allocation have been confirmed; entries remain locked until a valid settlement or cancellation.

## Match authority and testing
Use separate test backend, not production. Authoritative shot inputs, versioned deterministic simulation, validated placement and turn sequence, server-owned results. Realtime only for match notifications, not individual frames; reconnect by authoritative snapshot and replay. No client-submitted winner or chip amount trusted. Test concurrent entries, duplicate requests, casino isolation, cancellation, fixture duplication, forfeits, reconnect, illegal shots and settlement. Do not deploy or rebrand Book1.

## Delivery gate
Current local prototype is unverified. Online engine, integration, security tests, league UX and reserve backend are outstanding. Release approval required.
