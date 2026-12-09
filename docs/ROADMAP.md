# Roadmap

Gia implements [MCP contract major 3](MCP-CONTRACT.md) with ten tools.

## Selected unfinished work

### Native conditional identity of ordinary references

Reuse the qualified positive row-ID matching of plain stored unpaired Ref
columns on qualified native lookup engines, with the existing typed reference
identity and stable destination-schema checks in conditional reconciliation
and explicit composite-key seeding. Preserve bounded exact tuple reads,
policy, slot correlation and typed readback. Never resolve display labels or
infer target-row existence from source-cell storage. RefList, reciprocal
references, zero and arbitrary lookup objects are outside this selection.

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
