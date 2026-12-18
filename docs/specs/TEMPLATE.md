# Spec NN: <increment or feature name>

Status: Draft | Approved | In progress | Done
Owner: <person>
Approved on: <YYYY-MM-DD>
Architecture sections: <which sections of docs/ARCHITECTURE.md this implements>

## 1. Goal

One paragraph: what exists when this is done that does not exist now, and who benefits.

## 2. Gate

The working result a person must see before this spec is done. Written as a scenario that can be demonstrated, with the data it is demonstrated on.

## 3. Scope

In scope:

- ...

Out of scope (and where it is covered instead):

- ...

## 4. Requirements

Numbered, testable, in EARS form where possible:

- Ubiquitous: "The <system> shall <behaviour>."
- Event-driven: "When <trigger>, the <system> shall <behaviour>."
- State-driven: "While <state>, the <system> shall <behaviour>."
- Unwanted: "If <condition>, then the <system> shall <behaviour>."

Group by area. Each requirement has an id `R<spec>.<n>` that tests reference.

### 4.1 <Area>

- R NN.1 ...

## 5. Design

Only what the architecture document does not already say: packages and files touched, new interfaces with their TypeScript signatures, new tables with key columns, new configuration schemas with one valid example, new queues or events, UI routes. Name the ADR for any decision made here.

## 6. Tasks

Ordered checklist. Each task is one pull request where practical, names the requirements it satisfies and the tests it adds. Ids `T<spec>.<n>`.

- [ ] T NN.1 ... (R NN.1, R NN.2) Tests: ...

## 7. Test plan

The end-to-end scenario for the gate, plus any test fixtures or seed data this spec needs.

## 8. Open questions

- [ ] ... (who decides, by when)

## 9. Change log

| Date       | Change  | By  |
| ---------- | ------- | --- |
| YYYY-MM-DD | Created |     |
