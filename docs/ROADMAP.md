# Roadmap

Gia implements [MCP contract major 3](MCP-CONTRACT.md) with ten tools.

## Selected unfinished work

### Native column calculation logic

- Generalize deterministic trigger-column creation beyond its existing
  DEFAULT zero/one-dependency seed subset. Investigate the native create
  transport for multiple dependencies and other modes, reusing the existing
  replacement and seed mechanisms without unsafe partial retries. Assess
  other trigger column types only against demonstrated native semantics.
- Assess a native dependency graph or explicit recalculate operation only if
  a supported bounded native channel is demonstrated; otherwise expose the
  limitation and keep lexical hints advisory. Do not equate stored trigger
  settings or current cell values with a proven event. No Python simulator,
  generic actions or additional authority.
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
