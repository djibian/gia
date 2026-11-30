# Roadmap

Gia implements [MCP contract major 3](MCP-CONTRACT.md) with ten tools.

## Selected unfinished work

### Native reference selection predicates

Generalize only the native predicate mechanisms demonstrated by ACLs and
Ref/RefList dropdowns. Preserve the ten-tool MCP contract and keep Grist the
behavioral oracle. The remaining finite work is:

- Understand: expose schema-resolved dependencies, distinguish opaque or
  inconsistent native text/AST and field overrides; keep literals and unknown
  identifiers protected.
- Transform: extend the existing typed compiler with concrete Boolean
  composition and compatible record/choice comparisons, verified against
  native parsing; preserve unrelated options, opaque state and current
  authorization. Add explicit stale-state handling without claiming atomicity.
- Qualify: investigate the native selection channel on the supported Grist
  versions, then expose bounded current-credential observations through an
  existing MCP tool. Distinguish actual candidate visibility from persisted
  predicates, API row access and Form behavior; never simulate enforcement
  or enable production test login. Exercise positive, negative and unsupported
  contexts on disposable Grist. Do not introduce browser infrastructure into
  the runtime without a demonstrated, reviewed necessity.

Conditional styles use Grist Python formulas, not this predicate grammar;
saved filters and other selection mechanisms are outside this finite slice
unless demonstrated to share the same native semantics.

## Deferred work

[#234](https://github.com/djibian/gia/issues/234) tracks the deferred authenticated
principal-isolation qualification. Its remaining NOT QUALIFIED cases are recorded
in the issue.

[#235](https://github.com/djibian/gia/issues/235) remains an evidence-first JWKS
cost/reliability investigation. Public distribution
[#58](https://github.com/djibian/gia/issues/58) remains deferred.

New work follows the selection criteria in [Product Vision](PRODUCT_VISION.md)
and the integration requirements in [AGENTS.md](../AGENTS.md).
