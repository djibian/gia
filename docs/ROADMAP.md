# Roadmap

Gia implements [MCP contract major 3](MCP-CONTRACT.md) with ten tools.

## Selected unfinished work

### Native conditional scalar reconciliation

Qualify exact native matching of plain stored Choice, Bool, Int and Numeric
cells alongside Text using the existing disposable native no-add fixture.
Challenge wrong values, native null/error/invalid values, typed sparse writes
and competing guarded updates. Generalize the existing conditional row/batch
path only to the scalar types and storage domains supported by this evidence;
retain exact typed comparison, no-add, full selected guards, sparse writes,
Owner/unrestricted policy and slot corroboration. Do not select list, temporal
or reference lookups or introduce a generic predicate engine.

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
