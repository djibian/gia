# Roadmap

Gia implements [MCP contract major 3](MCP-CONTRACT.md) with ten tools.

## Selected unfinished work

### Complete qualified composite record creation

Allow ordinary positive typed unpaired Ref and Choice payload fields in
explicit composite-key seeds, so association rows can be created with their
additional references and statuses in one verified native creation. Reuse
stable destination identity checks for all supplied Ref columns, the existing
native value translation, exact typed readback and ordered acknowledgement.
Qualify actual native creation, preview/replay, conflict and wrong destination
refusal and target/schema preservation. Keep legacy single-key behavior,
Text/Ref key domains, one-batch bounds, unrestricted policy and engine gate;
no RefList, temporal or reciprocal lookup expansion or new authority.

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
