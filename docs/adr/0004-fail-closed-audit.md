# ADR 4: State changes fail closed on audit

Status: accepted

## Context

An unrecorded approval is worse than a delayed one.

## Decision

Append the audit entry before changing state; if it fails, answer 503. Append `failed` if the store then rejects. Denials stay denied even when unrecorded, and may fill at most half the log.

## Consequences

Audit availability limits write availability. Without a transaction, an `allowed` entry can precede a change that never happened.
