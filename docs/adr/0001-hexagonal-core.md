# ADR 1: Hexagonal core where it pays off

Status: accepted

## Context

Authorization rules were mixed with HTTP routing and storage, so failures were hard to test.

## Decision

Put rules in `domain/`, orchestration in `application/`, I/O in `adapters/`. Ports only for storage, audit, documents and clock. Plain factory functions, no DI container. The BFF stays a single adapter because it holds no business rules.

## Consequences

Rules and failure paths are testable without a network. More files for a small app. Replacing memory with a database still needs a transaction design.
