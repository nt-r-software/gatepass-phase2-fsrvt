# ADR 2: One deny-by-default policy

Status: accepted

## Context

Role checks were scattered conditionals, where a new route could forget one.

## Decision

`authorize(principal, action, resource)` allows only what a role table grants and returns a reason otherwise. Use cases call it; handlers never read roles. Nobody decides their own request.

## Consequences

Easy to review and test. Denials are explicit and audited. A policy engine (OPA, Cedar) was rejected as too much for two roles. A single admin cannot self-serve.
