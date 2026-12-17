# Product vision

Gia is a compact open-source MCP adaptation layer for Grist Community.
Gia enables an MCP-capable client to understand, transform and qualify Grist
applications with maximum useful autonomy and minimal intrinsic complexity.
Grist is the authority on data, calculations, permissions and native behavior;
Gia owns useful, economical deterministic adaptation and verification; the
client owns intent, reasoning and orchestration.

## Current product

Gia 0.13.0 implements [MCP contract major 3](MCP-CONTRACT.md) with exactly ten tools.
The product supports resource discovery, compact structural inspection, bounded
record/schema/document-metadata changes, stable human-facing Ref/RefList display
selection, native pages/widgets, visible fields, saved filters and sorts, Card
layouts, configured calendars, native summaries, hierarchy-preserving page
ordering and empty-document/template bootstrap. Optional expected navigation
order reuses the hierarchy-preserving reorder planner to refuse stale
permutations before preview or dispatch, without assuming historical
hierarchy or native atomic comparison.
Native application ACL support combines bounded redacted structural inspection
of ordered ordinary, general and special policy, user attributes, on-demand
schema-impact references and persisted coverage; typed compositional ordinary
rules, targeted rule/order/resource patches and bounded user-attribute changes
with opaque-neighbor preservation; and native qualification through current-
credential read observations and explicitly authorized operations. General and
special policy remain observational except for the fixed Owner schema guard.
Existing ordinary ACL group, user-attribute, targeted rule and column-resource
mutations expose their same authorized native preflight without writes,
returning only document identity and pending change, not effective policy.
Native authorization and confidentiality require separately scoped evidence;
structural coverage is not effective enforcement. Explicit bounded structural
ACL checks share one Owner-gated policy acquisition and share context,
returning only requested schema-impact and persisted coverage projections
without the full policy inventory or inferred permission. Explicit bounded row/column
access matrices share the single-target/control native read observation and
classify selected fields without exposing values or inferring ACL causes.
Sparse value expectations reuse the formula-set native typed comparison
projection within that same current-credential access read, including stored
and readable calculated cells without requiring Owner or echoing values.
This qualifies only the returned encoding, not policy or schema identity.
Native conditional styles expose independent ordered inspection of column,
raw-row and widget-field owners, persisted common/local source, advisory
formula dependencies, and bounded differential edits preserving opaque
paired neighbors. The differential style patch previews the same authorized
initial plan and existing helper ownership checks without creating helpers
or writing metadata, exposing only public owner and pending-change status.
Explicit attribute updates of an existing unique conditional rule share
the expected-or-desired comparison and existing native differential plan
across all three owners, preserving opaque attributes and neighbors without
inferred defaults, extra native reads or a rendering claim.
Native typed REST calculation observations classify
selected helper results without exposing raw cells or claiming visual rendering.
Explicit same-table style owner sets share one authorized metadata acquisition
and optional typed native row read/recheck, retaining ordered per-owner
structural projections and independent calculation classifications.
Ordinary formula inspection observes visible calculated and trigger columns,
persisted recalculation mode and stable dependency IDs, advisory lexical
references and bounded native result classifications through the same
observation mechanism as conditional styles. Explicit bounded formula sets share
one Owner-gated schema snapshot, native typed row read and metadata recheck,
with ordered eligible-column classifications and independent structural
observations for unqualified columns. Sparse explicit scalar and bounded
native typed temporal/text-list/reference expectations qualify exact calculated
or trigger results within that same observation, sharing the bounded native
value domain of record reconciliation,
without exposing values, evaluating formulas or inferring trigger events. Differential formula replacement
can also change the recognized native trigger policy on supported
ordinary columns, resolving explicit stable dependencies including self-dependency.
Bounded formula-set replacement shares the same changed-only planning,
native column PATCH and full-schema preservation checks, retaining the
single-column contract and native effect limitations. Both replacement actions
can preview that same differential plan without writes, returning only public
selected and pending column IDs, not calculated results or native acceptance.
Optional expected formula and complete requested trigger-policy guards
extend the expected-or-desired reconciliation principle to calculation
migrations, refusing stale conflicting intent before any native write.
Deterministic trigger-column seeds support the same policy for already existing
distinct dependencies, with exact native readback and replay reconciliation.
It does not infer a trigger event or simulate calculations.
Common and existing field-local Choice/ChoiceList domains expose bounded
ordered label and supported color inspection, with shared differential
presentation edits preserving independent ownership, historical values and
filters. Complete choice reordering and selected explicit label colors also
reuse the expected-or-desired comparison and existing native plans, refusing
stale permutations or conflicting persisted colors without inferring defaults.
Native data migration remains separately bounded by record operations.
Native scalar number and date/time formats use the same common/local
presentation inspection and differential reconciliation, preserving values
and unrelated options. Persisted configuration is not rendered-output proof.
Explicit bounded common/local ownership transitions let the client establish
independent presentation for ordinary fields without local rule or display
helpers, explicitly exclude inherited common rules when separating, compose
independent local rules, or deliberately return to common settings. These
transitions also expose their same authorized native preflight without writes,
returning only public target, requested owner and pending change.
Base cell/header appearance uses the same differential common/local
presentation machinery, independently of scalar formats and conditional rules.
The three presentation inspections can share one authorized acquisition and
owner resolution, retaining their independent domain projections and status.
Scalar format and base appearance changes can also compose their existing
closed differential plans for one supported native owner, with one
changed-only options write, shared preview and exact preservation readback.
Optional expected patches extend expected-or-desired reconciliation to the
entire selected scalar-format or appearance domain, including composed
updates and preview, using the existing planner as the exact comparison.
Conflicting selected options refuse before dispatch without inferred
defaults or additional native reads.
All seven shared differential common/local presentation operations can preview
their actual plan without native writes, returning public target and pending
change status only; no rendering, acceptance or reservation is inferred.
Common column and existing native Form field option mutations share one
bounded option parser and differential planner, preserving distinct native
owner identity checks and verified persistence. Both expose the same
authorized initial plan without writes, returning public target and pending
change only, not rendering, submission or access.
Both Form option owners also share the existing exact expected-or-desired
option-patch comparison, refusing conflicting selected persisted state
without assuming inherited defaults or adding native reads.
Native Form layout reconciliation likewise previews the same bounded native
field resolution and applicable confirmed published-link checks without
writing layout or disclosing private share paths or keys.
Native reference-dropdown predicate replacement and removal also preview
their actual bounded compiler and option plan without writes, exposing only
public target and pending-change status, not candidate visibility or access.
Optional expected predicates reuse that same native compiler and differential
plan to require exact expected or desired persisted text/parsed state,
including absence, without extra native reads or inferred logical equivalence.
Native page layout replacement supports optional complete expected trees
through the existing bounded compiler and exact parsed native comparison.
Implicit or unrepresentable collapsed metadata is not inferred to match;
fresh observed UI identities, no-write replay and exact layout/observed
untargeted page/widget readback preserve the existing authority boundary.
Native Card/Card List layout replacement supports an optional complete expected
tree using the same stable-column compiler twice, exact parsed native tree
comparison, no-write replay and verified widget/field preservation. Implicit
or stale-leaf layouts are not inferred to match an explicit prior tree.
Native grid visible-field reordering supports a complete expected prior order
and desired permutation of existing public fields, with no membership or width
change, fresh native metadata, no-write preview/replay and exact retained field
metadata verification shared with chart role configuration. Native frozen
count remains positional; no rendering or CAS is inferred.
Native saved widget sort also supports a standalone optional complete expected
sort, using the existing native resolver and exact persisted comparison,
no-write preview/replay, fresh schema/widget check and verified readback.
No effective row order, historical identity or atomic CAS is inferred.
Native saved widget date filters support bounded relative period ranges without
evaluating calendar semantics in Gia. Independent supported filter projection
and differential edits preserve protected neighboring native filters.
Optional expected filter patches reuse the same native differential planner
for whole selected expected-or-desired comparison with explicit pinning or
absence, no-write preview/replay, fresh native metadata and verified readback.
No effective selection, historical identity or atomic CAS is inferred.
Native bar/line/area, unsplit pie/donut and labelled unsplit scatter chart
role configuration uses existing ordered widget fields and differential
section options with stable axis, series, label and split identities.
Optional complete expected roles reuse both native differential plans for
expected-or-desired comparison with explicit role flags, protected field
ownership and no-write replay; no new renderer or historical identity guarantee.
Differential native chart appearance preserves even protected field roles
and other section options, with disposable native plot qualification.
Optional expected appearance reuses the exact selected option-patch guard
and existing freshness/readback; conflicting persisted overrides refuse
before preview or dispatch, with no inferred defaults or additional reads.
Native reciprocal references expose stable mutual identity, explicit native
counterpart creation during empty-table bootstrap and bounded current-credential
native paired-row membership observations, without a Gia relation engine.
Explicit same-endpoint reciprocal column sets share one authorized schema
acquisition and optional typed reads of both endpoints with metadata recheck,
retaining independent structural and membership classifications.
Native summary groups expose stable source/grouping identity and bounded native
membership observations, including list-valued grouping, using existing native
summary creation and source record operations rather than a local group engine.
Native summary drill-down composes verified scalar and flattened list grouping provenance and
existing direct widget links to connect a summary grid to its ordinary source
grid or a strictly finer summary of that source, with disposable native
cursor/row-selection regression; persisted
configuration alone is not interactive filtering or effective access evidence.
Complete native calendar mapping replacements support expected-or-desired
comparison using the existing stable-ID plans, exact parsed mapping and
fresh schema/widget/field readback. Explicit null optional roles are not
inferred defaults; no-write replay preserves original native encoding.
Native grid frozen columns expose the current stable visible prefix and bounded
differential configuration via native grid options, preserving field identities,
order and other options; disposable browser tests observe the native frozen
field model, not production scroll behavior.
Optional expected frozen prefix reuses that verified grid plan, validating
both current public leading field sequences and refusing clamped or conflicting
native counts before preview or dispatch, with no-write replay.
Native grid row-height configuration composes automatic, limited and uniform
modes through the same verified grid options mechanism, with disposable native
model and DOM-binding qualification, not pixel-height or access claims.
Optional prior row-height mode reuses that native observation and verified
plan, comparing active lines and mode, preserving dormant expansion and
refusing conflicting state before preview or dispatch without extra reads.
Incoming direct column dependency inspection composes native visible schema,
reciprocal identities, explicit trigger dependencies and verified summary grouping
into bounded public reverse references, without a formula engine or mutation
prediction. The same action composes native navigable-widget fields, saved sorts,
protected filter identities, cross-table select-by endpoints and supported chart,
calendar and custom mapping roles, and common or independent field-local native dropdown predicate operands
with explicit text/AST agreement, plus advisory incoming same-table and one-hop
ordinary formula and common column, raw-row or independent widget-field
conditional-style references through the
existing lexical tokenizer and verified style-helper observation. Bounded explicit
column sets across ordinary visible tables share one Owner-gated native
metadata acquisition and the same independent per-target projections, without
a graph, cache or atomic snapshot. Independent incomplete domains do not hide
known references or relax mutation requirements. Incoming common and independent
field-local reference display pointers share the persisted target matcher and
native ownership distinction. Explicit native column rename
reuses stable schema identity reconciliation, fresh preflight and acknowledged
write evidence without predicting dependent mutation effects. Explicit native
table deletion verifies original identity absence through bounded native
metadata that distinguishes ACL-censored names from absent records, without
claiming preservation of native cascades. Sequential explicit column deletion
reuses that internal identity observation and preserves verified-prefix,
acknowledged-unverified batch, uncertain dispatch and remaining-work evidence.
These three explicit native schema maintenance operations also support no-write
previews of the existing initial identity/freshness preflight, exposing only
public targets and requested rename names, not canonicalization, native
acceptance, later deletion-batch readiness or cascade effects.
Keyed record seeding binds unique matching native readback to ordered creation
acknowledgements across single and multiple seeds, retaining bounded recovery
evidence without equating matching concurrent data with verified creation.
Keyed seeding also shares stable expanded visible schema validation; no-op,
creation and recovery evidence require unchanged native table/column identity.
Native lookup-based writes require an operator-attested qualified engine;
unknown or refuted releases cannot dispatch them. A qualified one-batch
homogeneous plain scalar seed uses native create-only
Text matching on ordinary tables in verified unrestricted bootstrap documents
to reduce the concurrent duplicate window without exposing hidden lookup results.
Explicit skipped slots require corroborating visible readback and are never
counted as creation; uncorroborated outcomes remain uncertain. Other seeds
retain legacy native creation semantics and limitations for single keys.
Explicit composite Text and ordinary unpaired Ref keys share the same
qualified create-only and acknowledgement mechanism, using bounded exact typed
tuple reads rather than synthetic key columns or Cartesian candidate scans.
All supplied Ref fields, whether keys or payload, retain stable destination
identity, translating positive signed 32-bit row IDs only for native reads
and writes. Choice payloads share the same exact typed creation and readback
without changing the Text/Ref key domain. Composite requests
require one qualified native batch and unrestricted policy without fallback.
Bounded single-row and multi-row record reconciliation
share explicit expected/desired comparison, changed-only native bulk actions and
stable schema and typed readback verification for plain scalars and native
Choice/ChoiceList data (including ordered lists and the typed REST empty list),
without changing presentation options or claiming atomic CAS. Native Date and
DateTime values use the same path with exact typed epoch seconds, explicit
empty null and unchanged native timezone metadata, without local calendar
interpretation or timezone conversion. The same mechanism
supports unpaired ordinary Ref/RefList values through exact typed destination
and ordered row-ID comparison, compact native data-action translation and stable
destination schema identity verification; it does not attest referenced row
existence or reciprocal effects.
Multi-row plans accept independently selected fields per row, validate the
bounded union of stable column identities and group changed-field sets into one bounded native
bundle without padding cells or splitting requests. Homogeneous plans retain
the single bulk action underlying REST PATCH.
The bounded record lifecycle (keyed creation, typed reconciliation, verified
deletion) can be previewed under its existing execution preconditions, exposing
only observed IDs and pending creation indices, changed fields or deletion IDs
without cell values or native writes. Clients compose these previews to prepare
data migrations; execution repeats checks and no reservation, shared snapshot,
native acceptance or cross-operation transaction is claimed.
Existing widget updates also expose the shared authorized native bundle plan
without dispatch, returning only target IDs and whether the current execution
path would dispatch. The native adapter's pure bundle construction is shared
with execution; this does not attest native acceptance or changed state.
Native page rename, navigation reorder, leaf nesting/unnesting and layout
updates likewise expose their existing authorized initial plans without
writes, returning public target IDs and pending change or native dispatch.
Reconciled table, column, page and widget construction exposes the same
bounded pre-dispatch planning principle, returning only observed/requested
identities and pending creations. Clients can check incremental application
construction before mutation without a second planner or shared snapshot.
Explicit native conditional matching on 1–8 plain stored Text, Choice, Bool,
signed 32-bit Int, finite Numeric or ordinary unpaired Ref cells moves the
conjunction of observed values and row ID into the native no-add update,
including already-desired guards while writing only pending fields.
Positive signed 32-bit Ref row IDs retain exact typed destination identity
through planning and readback, translating only at native dispatch.
It shares single-row and bounded multi-row reconciliation, grouping explicit
guard and changed-field shapes into one native bundle. Strict native slot
correlation separates verified match, corroborated skip, mixed application,
no dispatch and uncertain effects under unrestricted policy. Both native slot
outcomes require corroborating visible typed readback before disclosure,
without claiming atomic batch CAS, schema/policy or row-incarnation guarantees.
Explicit verified record deletion composes the same sparse typed expected
field checks with unrestricted bootstrap policy, one native removal and
bounded native absence observation under unchanged schema. It refuses already
absent targets rather than treating a reusable row ID as permanent identity;
native cascade effects are not attested by absence.
Native document name/type, locale and timezone changes can preview their same
authorized initial plan, returning identity and pending native dispatch only,
without additional native reads or a separate planner. No native acceptance,
reservation, changed state or recalculation is inferred.
Ordinary table and column PATCH share the explicit rename's bounded fresh
identity preflight and native resulting-ID correlation. Common reference display
configuration re-resolves its native plan before dispatch and verifies both
public endpoints and source-owned native display formula after acknowledgement.
These updates also expose their same authorized initial preflight without writes,
returning only public target IDs and pending native dispatch, not native
acceptance, changed state, canonicalization or cascade effects.
Expanded visible schema identity validation is shared by relation and dependency
inspection, widget mappings and table seed reconciliation, preserving the
different consumer budgets and semantic checks. Flat and hidden inventories
retain their distinct native visibility semantics.
Bounded native record queries can explicitly project public columns, including
ID-only reads, retaining native typed values and omissions with a limit
saturation observation. Projection reduces model-facing data without
additional native reads or a query engine, and does not claim global
completeness or upstream bandwidth reduction. Long encoded filters use Grist's
fixed JSON read endpoint to preserve bounded query and keyed-seed semantics
without request-target length inflation or a new operation.
The supported subset and its limits are defined by the contract and executable tests.
Progressive help also exposes a single selected registered input-schema branch
without duplicating validators, so a client can recover the exact bounded
request shape without loading unrelated actions. Selected help also exposes
the configured native write-batch bound and the operator-attested/disabled
native lookup status without querying Grist, so clients can choose a feasible
strategy before attempting a mutation. This is not a remote engine or
document-policy qualification. Semantic safeguards remain in the current tool
guide and runtime checks.

Business applications such as teaching, stage tracking, CRM or inventory are
consumers and test cases. Their schemas and policy choices never drive core architecture.

## Target capabilities

- **Understand:** observe, represent, identify, compare and relate native
  components. Keep projections close to Grist, portable where meaningful and
  secret-safe. Compute dependencies on demand, distinguish proven references
  from possible or unknown ones, and never silently resolve ambiguous identity.
  Inspection is independent of write support; unknown or protected parts must
  not hide unrelated intelligible parts.
- **Transform:** create, patch and locally reconcile bounded targets using
  deterministic comparisons, explicit preconditions, native operations and
  verified postconditions. Preserve untargeted state, including opaque parts.
  Distinguish native atomic guarantees from preflight/read-back checks, which
  cannot eliminate races. Report uncertain effects without blind replay.
- **Qualify:** expose bounded native observations and experiments directly to
  the MCP client, without avoidable human intervention. Grist, not an internal
  simulator, is the behavioral oracle. Bind evidence to the actual policy,
  identity/context, operation, channel and observed result; distinguish
  untested, unsupported and uncertain cases from demonstrated behavior.
  Use authorized experimental targets and synthetic identities/data where
  appropriate; no generic impersonation, production test login or implicit
  elevation. Protect secrets and restricted information in all projections,
  copies, experiments, errors and evidence.

Portability, reconstruction, diagnosis, maintenance and restart recovery emerge
from composing these three capabilities, not from separate subsystems.

## Application construction

An MCP client can build, configure and qualify a Grist Community application
from an empty document. The [native application tests](DEVELOPMENT.md#native-grist-regressions)
exercise a representative stage-tracking application with synthetic data,
including document settings, UI, policy, Forms, trusted widgets and sharing.
Full native document copying serves a separate use case.

The client retains overall application specifications, intent, dependency
ordering and orchestration. Gia performs bounded deterministic local comparison,
identity resolution, reconciliation and postcondition verification where useful.
The client reconstructs actual state before resuming interrupted work. Grist
remains the source of truth. Native observations, not persisted definitions alone, qualify access boundaries.

Publication and document access changes use their own explicit authorization
and native Owner checks. The operator registry defines approved widget URLs.

Deployment operators can register trusted widgets at permanent HTTPS URLs
with evolving code. A registered direct URL supplies standing approval for the
native access the widget needs, including full access. Each grant still
requires native Grist Owner authority and the schema capability.

## Design policy

Prefer the small portion of Grist semantics that enables useful application work.
Use official Grist behavior as the functional oracle, reuse clearly licensed
components when they fit, and independently implement only the necessary translation.
Do not pursue feature parity merely because another project exposes a capability.
Maximize the ratio of useful functional power to intrinsic Gia complexity,
subject to non-negotiable security, confidentiality and reliability invariants.
Prefer effective capability probes to speculative compatibility matrices.
Compose existing experimental primitives rather than building an environment
manager. Generalize only after concrete evidence of reuse across domains;
select concrete vertical evolutions, not an anticipatory horizontal
framework.

Keep the product independently deployable and compact. Do not add an internal
LLM, planner, business workflow engine, wizard, sub-agent framework, lifecycle
scheduler, hidden orchestration database or generated-widget platform.
Do not add generic HTTP forwarding, raw SQL, arbitrary Grist actions or generic
identity/share/service-account administration.

Application-level access-rule editing is a separately bounded capability;
it does not administer Gia's identity or replace native Grist enforcement.
Document bootstrap never implies workspace grants or secret sanitization.

## Evolution policy

A new capability needs a concrete important generic task that the current
contract cannot perform, explicit product authorization, a bounded implementation,
and a justified maintenance cost. Evidence from real use and relevant ecosystem
comparison supports selection; it never creates an implicit backlog.
The Roadmap selects finite vertical work, with native qualification developed
alongside inspection and transformation. Remove superseded mechanisms in each
slice. Keep the current MCP contract until a reviewed migration demonstrates
that a different organization or major version offers a material benefit;
compatibility and tool count are not ends in themselves. A breaking change
requires an explicit migration and applicable review, not a silent removal.

Public-directory distribution is optional and inactive unless explicitly
requested. When resumed, revalidate the current product and platform requirements.
Do not preserve stale submission packages as compatibility obligations.

Every evolution must satisfy the [Convergence Invariant](../AGENTS.md):
the integrated tree contains current behavior and current constraints only.
GitHub discussions, PRs, commits, CI, tags and releases preserve decisions and history.
