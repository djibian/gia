# Roadmap

Gia implements [MCP contract major 3](MCP-CONTRACT.md) with ten tools.

## Selected unfinished work

### Native column calculation logic

- Extend differential mutation and deterministic reconciliation of ordinary
  calculated and trigger formulas to supported native recalculation modes and
  multiple stable same-table dependency columns. Establish each native
  create/update/insert/manual-update behavior on disposable Grist before
  advertising it; preserve ownership, unrelated schema and existing values
  outside the selected native effect. Reuse the current replacement and seed
  contracts where possible and keep existing callers compatible.
- Qualify actual calculated errors, dependency-triggered, insert and manual
  update outcomes using bounded native observations and existing authorized
  record operations. Do not equate stored trigger settings or current cell
  values with a proven event. Assess a native dependency graph or explicit
  recalculate operation only if a supported bounded native channel is
  demonstrated; otherwise expose the limitation and keep lexical hints
  advisory. No Python simulator, generic actions or additional authority.
- On convergence absorb durable constraints into the current contract and
  remove the completed selection; reassess the next vertical evolution
  against the current product, not a preselected list.

## Deferred work

[#466](https://github.com/djibian/gia/issues/466) tracks deferred model-facing
qualification of native grid Ref/RefList candidate visibility. Reconsider only
when Grist provides a supported, bounded native observation interface. Any
resumption requires explicit product selection and evidence of safe current-
credential use; do not introduce a production browser or simulate predicates.
Existing native regressions and inspection/transformation remain supported.
Other selection mechanisms require their own demonstrated semantics and selection.

[#234](https://github.com/djibian/gia/issues/234) tracks the deferred authenticated
principal-isolation qualification. Its remaining NOT QUALIFIED cases are recorded
in the issue.

[#235](https://github.com/djibian/gia/issues/235) remains an evidence-first JWKS
cost/reliability investigation. Public distribution
[#58](https://github.com/djibian/gia/issues/58) remains deferred.

New work follows the selection criteria in [Product Vision](PRODUCT_VISION.md)
and the integration requirements in [AGENTS.md](../AGENTS.md).
