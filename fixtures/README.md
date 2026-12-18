# Fixtures

Files used by end-to-end tests and the gate scripts. They hold synthetic data only.

| File                   | Used by                              | Notes                                                                                                                                                                                                                                                                              |
| ---------------------- | ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `transactions-500.csv` | `e2e/gate-01.spec.ts` (Spec 01 gate) | 535 rows: 520 distinct references, 15 verbatim duplicates (collapsed into one raw record each by the upload's content hash, so 520 raw records), 8 rows with bad dates (rejected), amounts with thousands separators in GBP and EUR (money normalisation). Dates are `dd/MM/yyyy`. |
| `parties.csv`          | `e2e/gate-01.spec.ts` (Spec 01 gate) | The six counterparties named in `transactions-500.csv`, one per row (`Identifier`, `Name`, `Type`), uploaded to the `party` type first so the transaction `counterparty` references resolve by the party natural key.                                                              |

Regenerate deterministically with the script in the Spec 01 gate task if columns change. The gate test computes its expected counts from the file itself; keep the numbers above in step for readers.
