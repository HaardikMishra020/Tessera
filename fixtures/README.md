# Fixtures

Files used by end-to-end tests and the gate scripts. They hold synthetic data only.

| File                   | Used by                              | Notes                                                                                                                                                                                                            |
| ---------------------- | ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `transactions-500.csv` | `e2e/gate-01.spec.ts` (Spec 01 gate) | 535 rows: 520 distinct references, 15 verbatim duplicates (natural-key merge), 8 rows with bad dates (rejected), amounts with thousands separators in GBP and EUR (money normalisation). Dates are `dd/MM/yyyy`. |

Regenerate deterministically with the script in the Spec 01 gate task if columns change; keep the counts above in step with the gate assertions.
