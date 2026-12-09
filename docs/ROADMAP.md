# Roadmap

Gia implements [MCP contract major 3](MCP-CONTRACT.md) with ten tools.

## Selected unfinished work

### Bounded native conditional record batches

Generalize the existing `reconcile_record` native Text-match protection to
`reconcile_records`, retaining explicit per-row guards, changed-only fields,
Owner and unrestricted bootstrap policy, and one bounded native request. First
qualify mixed matched/skipped slots and heterogeneous guarded action bundles
against the retained native fixture across the supported Grist versions. Then
share the existing dispatch and readback mechanism, preserving the single-row
contract and exposing partial/uncertain outcomes without claiming a batch CAS
or disclosing cell values. Do not select broader native lookup types or fall
back to unconditional writes.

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
