# Roadmap

Gia implements [MCP contract major 3](MCP-CONTRACT.md) with ten tools.

## Selected unfinished work

### Native choice domains

- Establish stable inspection and differential edits of common and existing
  local Choice/ChoiceList presentation (configured labels, order and supported
  styles), with opaque-neighbor preservation. Reuse the common/local field
  resolution established for conditional styles rather than inventing a new
  widget metadata system. Qualify native persisted values separately from
  configured choices and do not claim menu visibility or validation.
- Assess native RenameChoices for actual value and saved-filter migration,
  including formula/ACL/predicate dependencies, trigger effects, current
  credential authority and deployment write bounds. Expose a migration only
  if its native scope can be bounded and verified without guessing or silently
  rewriting formulas; otherwise document the limitation and compose existing
  authorized record operations. No production browser or new authority.
- On convergence absorb durable constraints into the current contract and
  remove the completed selection; reassess the next vertical evolution.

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
