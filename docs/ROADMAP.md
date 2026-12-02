# Roadmap

Gia implements [MCP contract major 3](MCP-CONTRACT.md) with ten tools.

## Selected unfinished work

### Native summary drill-down

- Expose and configure native direct links from a grouped summary grid to a
  grid on its verified ordinary source table. Reuse complete native grouping
  provenance, the existing select-by graph and fixed link mutation.
- Qualify actual native selection on a disposable web fixture with multiple
  distinct group keys; distinguish persisted links from effective filtering.
  Assess additional summary-to-summary drill-down only if stable grouping
  provenance and native behavior make it economical; no production browser,
  local filter evaluation or new authority.
- Absorb durable constraints and remove the selection on convergence.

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
