# ADR 3: Requests and decisions are separate, expiry is derived

Status: accepted

## Context

Overwriting a status field loses who decided and when.

## Decision

Store immutable requests and at most one decision each. Derive status from both and the clock: pending lapses after 72 h, approval after 8 h.

## Consequences

No scheduler and no lost history; concurrent decisions resolve by uniqueness. Expiry produces no event. Reads join two records.
