# Roadmap

Gia implements [MCP contract major 3](MCP-CONTRACT.md) with ten tools.

## Selected unfinished work

### Native composite-key record seeding

Qualify exact conjunctive create-only Text matching and complete bounded
native tuple reads with the existing disposable seed fixture, including shared
components, case/whitespace, duplicate tuples, concurrent overlapping requests
and strict ordered acknowledgement. Then generalize the existing keyed record
seeding to explicit 2–4 nonempty stored Text key columns without requiring a
synthetic concatenated key column. Keep the existing single-key contract and
stable schema/readback/recovery mechanism. Composite requests require verified
Owner/unrestricted bootstrap policy and one qualified native create-only batch;
no ordinary creation fallback, unbounded cross-product search or new authority.
Select no wider key types until independently justified.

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
