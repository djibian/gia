# Roadmap

Gia implements [MCP contract major 3](MCP-CONTRACT.md) with ten tools.

## Selected unfinished work

### Native conditional styles

- Generalize differential ordered-rule transformations across native column,
  raw-row and widget-field owners; keep existing contract compatibility until
  a reviewed migration, eliminate duplicate execution paths, preserve opaque
  neighbors and sibling options, prove exclusive helper ownership before
  removal or formula changes, and verify native pre/postconditions.
- Investigate and qualify bounded native calculation observations for selected
  rows and rule helpers using the current credential. Return only classified
  results (never unrelated cell values or arbitrary helper payloads), distinguish
  persistence, calculation and visual rendering, and prove the path on the
  supported Grist matrix before exposing it. If no safe native path is proven,
  record the limitation and defer only that observation. No production browser
  or simulation engine.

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
