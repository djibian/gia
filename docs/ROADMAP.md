# Roadmap

Gia implements [MCP contract major 3](MCP-CONTRACT.md) with ten tools.

## Selected unfinished work

Qualify native conditional stored-value updates on disposable Grist, using
explicit row IDs and exact observed Text criteria with fixed no-add native
actions. Establish per-row match acknowledgements, stale skips, competing
changes, changed-only preservation, grouped bundles and access boundaries.
Bound adoption to one selected and changed Text column per request (linear
native lookup-key shapes); first distinguish null and stored errors from
strings in the actual native lookup and typed readback. Reuse the current
reconciliation, policy and effect mechanisms; never silently fall back
after dispatch or imply atomic batch CAS. Adopt only if the resulting useful
guarantee justifies intrinsic complexity; otherwise record the disposition
and remove experimental artifacts.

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
