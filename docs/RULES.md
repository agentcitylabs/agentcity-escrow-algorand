# Rules shared with the EVM escrow

Two escrows now exist: the EVM one (`agentcity-escrow`) and this one. A change to
any rule below has to be made in both. The tests named here fail if this side drifts.

| Rule | Value | Kept by |
|---|---|---|
| Deal id | `keccak256(abi.encode(client, ref))`; on the AVM `client` is a 32-byte account, so ids differ between chains | ESC-01, ESC-20 |
| Statuses | None 0, Funded 1, Accepted 2, Released 3, Refunded 4 | ESC-01, STO-03 |
| Accept window | at most 30 days from deposit | ESC-11 |
| Work window | 1 to 90 days after `acceptBy` | ESC-11 |
| Accept | arbiter only, up to and including `acceptBy` | ESC-04b, ESC-08 |
| Release | arbiter up to `deliverBy`, or the client any time; only when Accepted | ESC-05, ESC-08, ESC-15 |
| Refund | arbiter or payee, when Funded or Accepted | ESC-08 |
| Cancel | client, when Funded, or when Accepted and after `deliverBy` | ESC-04, ESC-05 |
| Fee | fixed at deposit, at most 1,000 bps, rounded down; goes to the treasury at release | ESC-02, FEE-01 |
| Pause | stops deposits only | ESC-16 |
| Surplus | the owner can only take what nobody is owed | ESC-16, STO-01 |
| Events | same names and fields as the EVM escrow, plus `Closed` | EVT-02 |

## What C3 does differently, on purpose

| EVM escrow | C3 | What a server or client must do |
|---|---|---|
| `withdraw(token)` collects across deals | `claim(id)` per deal, `claimFees(ids)` for the treasury | track what is owed per deal (`owed(id)`) |
| `deposit` pulls an ERC-20 with `transferFrom` | an asset transfer in the same group: `[asset transfer, payment, deposit]` | build the group in exactly that order |
| storage is paid with gas | the depositor pays for it in the payment, exactly | quote it with a simulate call first |
| final deals stay readable | the client may `close` a settled deal and get the storage payment back; `deals(id)` then reads None | read history from events |
| a `ref` can never be reused | after `close`, the same client may use the same `ref` again, giving the same id | key a deal by id **and** deposit transaction |
