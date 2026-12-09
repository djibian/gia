# Roadmap

Gia implements [MCP contract major 3](MCP-CONTRACT.md) with ten tools.

## Selected unfinished work

Generalize explicit single-row native conditional reconciliation to a bounded
conjunction of stored Text fields. Match all observed selected values and row
ID in one no-add native update, writing only pending fields. Retain the same
Owner/unrestricted policy, slot corroboration and effect contract; qualify
conjunctive mismatch, concurrent guards and sparse writes on disposable Grist.
No multi-row CAS or new authority. Absorb selection on integration.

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
