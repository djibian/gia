# Roadmap

Gia implements [MCP contract major 3](MCP-CONTRACT.md) with ten tools.

## Selected unfinished work

### Native reciprocal references

- Observe stable native reciprocal reference pairs independently of display
  configuration; create the native counterpart during empty-table bootstrap
  with explicit intent and exact native schema/policy readback (unrestricted
  bootstrap documents only, so filtered row absence cannot imply emptiness).
- Qualify actual bidirectional propagation via ordinary native record operations,
  and assess a bounded current-credential paired-row observation and populated
  table creation only if safe native semantics and data effects can be verified.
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
