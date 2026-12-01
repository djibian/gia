# Roadmap

Gia implements [MCP contract major 3](MCP-CONTRACT.md) with ten tools.

## Selected unfinished work

### Native presentation ownership

- Generalize explicit common/local ownership transitions using verified stable
  section-field identities and native effects. Begin with ordinary fields
  without display or rule helpers, preserving common settings and stored
  values; local discard requires explicit confirmation.
- Assess reference-display and conditional-style helper-dependent transitions
  against native ownership, helper exclusivity and bounded writes. No shared
  helper aliases or guessed private IDs; expose only safely qualified effects.
  Assess promotion to common settings only where the wider impact can be
  bounded and explicitly represented.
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
