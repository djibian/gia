# Security

Grist remains authoritative for the selected upstream credential's permissions.
Gia can reduce that authority through the intersection of deployment resource
ceiling, principal grants and required capability; it cannot elevate it.
The baseline vocabulary is `doc:read`, `doc:write`, `doc.schema:write`.
Native full-data copy adds the opt-in `doc:download` capability.

## Authentication and credentials

Static bearer authentication is a controlled single-principal mode. OAuth mode
verifies JWT signatures using configured HTTPS JWKS, issuer, resource audience,
expiry and optional `nbf`; rejects unsupported critical JOSE extensions; enforces
algorithm/key-family/curve compatibility and at least 2048-bit RSA keys.
Unknown or unavailable verification state fails closed. Invalid authentication
returns a sanitized challenge; JWKS availability failure returns HTTP 503.

The exact validated OAuth issuer/subject produce an opaque non-reversible principal ID;
identity strings are not trimmed or canonicalized; malformed Unicode is rejected
before UTF-8 hashing. OAuth scopes
restrict capabilities; they neither grant Grist access nor create resource authority.
Each OAuth request gets a fresh principal-bound Grist client/context/cache.
The transport access token is used only for verification and is never forwarded
to Grist; upstream credentials come exclusively from the server-side provider.

`principal-map` credentials are loaded once from a protected operator-mounted
read-only file. Missing/invalid mapping or an unmapped principal fails closed.
`GRIST_API_KEY` is forbidden in this mode. Static upstream credentials are for
controlled single-principal use, not production multi-principal isolation.
Service-account provisioning, grants, expiry, rotation and revocation remain
operator-side Grist administration. See [Operations](OPERATIONS.md).

## Enforced invariants

1. **Secret exclusion.** API keys, bearer/OAuth/refresh tokens, authorization codes,
   PKCE verifiers, cookies, encryption/session secrets, LinkKey values,
   secret-bearing LinkKey URLs, credential-map contents and raw provider subjects
   never become model outputs or committed
   artifacts. Do not log payloads, arbitrary upstream bodies or secret-bearing URLs.
2. **Principal isolation.** Credentials, clients, contexts, discovery and caches
   never cross principal boundaries. Static mode has one explicitly controlled principal.
3. **Native authority.** Local capabilities are additional restrictions. A denial
   never causes credential substitution, role/grant changes or bypass of Grist enforcement.
4. **Closed surface.** No generic HTTP/SQL, arbitrary `/apply`/UserAction, browser,
   file/system command or heterogeneous action-list input. Private native actions
   use fixed validated translations for supported semantic operations only.
5. **Explicit bounds and targets.** MCP POST requests require a parsed
   `application/json` body (unsupported or missing media type returns HTTP 415).
   The Express JSON parser limits decoded POST bodies to 100 KiB, and the MCP
   server enforces a finite ceiling of 52,000 combined array elements and object
   members before tool-schema validation. The cardinality ceiling is above what
   can fit within the JSON-body bound, preserving currently valid dense Grist
   inputs; it also applies defensively to any separately pre-parsed MCP call.
   Closed schemas additionally validate counts, stable identifiers and supported
   fields. Destructive actions require exact explicit targets.
6. **State preservation.** Read-modify-write operations preserve unrelated human
   configuration. Incomplete, censored, malformed, ambiguous or unsupported metadata
   refuses unsafe writes; native references are resolved server-side rather than guessed.
7. **Effect knowledge.** Confirmed partial writes retain completed targets/counts.
   Response loss and unverified post-state are not proven no-effect. Results forbid
   blind whole-operation replay; known created IDs are retained. No guessed cleanup.
   Schema verification failures and existing-target page, Form and trusted-widget
   single-bundle mutations distinguish acknowledged native writes (`APPLIED`,
   without a verified postcondition) from absent or insufficient acknowledgement
   (`UNCERTAIN`). Native HTTP/transport uncertainty before acknowledgement retains
   the existing typed result. Generic widget updates use the actual adapter
   dispatch acknowledgement, including empty differential plans; failed
   verification without native dispatch is a redacted readback failure, not
   an uncertain write. An existing update target is never a newly created ID.
   Verified sequential column deletion retains the verified prefix and
   separately identifies the acknowledged but unverified batch and unattempted
   suffix; censored native record identities remain private and are not treated
   as absent. Keyed no-op, creation and recovery evidence require unchanged stable
   native visible table/column identities. A matching row in a same-name replaced
   table cannot attest an effect. Keyed record creation counts only acknowledged and observed row
   identities as confirmed effects. Qualified ordinary homogeneous one-batch
   scalar seeds use fixed native create-only Text matching, never generic upsert.
   Restrict this path to verified unrestricted bootstrap policy, not Owner role
   alone; no private ACL/share data is returned. Native skip evidence requires
   unique exact visible readback, unchanged schema and unrestricted policy
   after observation; otherwise it is withheld and effects remain uncertain.
   Skipped slots are never created effects. Explicit composite Text/ordinary Ref
   keys use the same fixed create-only path with 2–4 distinct qualified stored
   key columns, exact per-tuple bounded native typed reads, homogeneous one-batch
   qualified scalar (including Choice) and ordinary Ref payloads, and renewed
   Owner/unrestricted policy evidence. All supplied Ref fields require positive
   signed 32-bit row IDs, stable ordinary visible destination identity and
   unpaired columns; convert to native IDs only for filters/PUT.
   No target-row existence or reciprocal effects are attested. No
   composite fallback or Cartesian candidate scan is permitted. Nonqualified
   single-key seeds retain legacy creation semantics.
   Recovery observations after uncertain
   dispatch are explicitly separate; definite pre-dispatch rejection is not
   response loss. Bounded stored-value reconciliation refuses unavailable typed cells
   and conflicting explicit expected values, distinguishes acknowledged but
   unverified updates from uncertain dispatch and never returns observed raw
   values in its reconciliation result. Multi-row reconciliation translates
   independently targeted row-local fields into one bounded bundle of fixed native
   BulkUpdateRecord actions on one validated ordinary table; the schema checks
   cover at most 32 distinct columns and typed cell checks cover row-local targets.
   No arbitrary
   actions, padded fields or implicit multi-request splits. Incomplete native
   bundle acknowledgement is uncertain. Acknowledged row IDs are not verified
   postconditions. The optional preview retains the write grant and all
   preflight checks and returns only pending row and column identifiers
   before any native write. Keyed creation and verified deletion previews
   likewise retain execution authorization, applicable native policy, stable
   identity and bounds; only observed row IDs, pending creation indices or
   pending deletion IDs leave Gia. No reservation, simulated native acceptance
   or persisted effect is claimed. Execution repeats preflight. Bounded
   reconciled table/column/page/widget creation previews retain the same
   schema-write grant, native prerequisites, metadata completeness, conflict
   and freshness checks as execution; disclose only requested or observed
   public IDs and pending creation status. Summary widget previews retain
   the existing native Owner and grouping checks. No creation, reservation,
   shared snapshot or native acceptance is inferred. Explicit column rename,
   column deletion and table deletion previews retain their existing schema
   grant, native current-credential target identity and initial freshness
   checks; preview source columns are public IDs. Censored/missing targets
   cannot qualify, private refs and unrelated metadata stay internal. No
   native writes, cascade prediction, canonicalization, later batch readiness
   or reservation; execution repeats checks. Ordinary table and column update
   previews retain the same schema-write grant, public target boundary,
   initial identity and reference-display plan freshness checks. Only public
   selected IDs and pending dispatch are disclosed, not private refs, option
   values, native acceptance or resulting state. Page rename, reorder,
   nesting, unnesting and layout previews retain the existing schema-write
   grant, complete metadata checks, hierarchy/layout planners and applicable
   freshness checks. Only public page selectors and pending change or
   dispatch are returned, never private positions, names or layout metadata.
   No native write, acceptance, reservation or rendering. Optional expected
   page order reuses the same authorized hierarchy-preserving planner for both
   complete public permutations, including replay; a third current order
   refuses before preview or dispatch without private position disclosure,
   new authority, extra native reads or CAS. The seven common/local differential
   presentation previews retain the existing schema-write grant, public
   column selectors, applicable Owner proof, existing local ownership,
   exact option planning and freshness check when a change is pending.
   No option values or private refs leave the preview; only target IDs,
   source and pending-change status. No dispatch or native rendering claim.
   Widget update previews retain the same schema-write grant, applicable
   native Owner proof, explicit confirmations, approved-widget restrictions
   and freshness checks as execution. The native bundle planner is pure;
   previews expose only document/page/widget IDs and pending dispatch status,
   not options, private references, native acceptance or persisted effects.
   ChoiceList
   reconciliation accepts only bounded native
   ordered label lists, including typed REST ["L"] for empty. Unpaired reference
   reconciliation accepts only bounded exact R/r typed values tied to a visible
   ordinary stable destination; ambiguous or reciprocal ownership refuses
   dispatch. Date/DateTime reconciliation accepts only bounded native typed
   epoch seconds and exact explicit timezone metadata; null is writable only
   for supported temporal columns, never a substitute for missing or censored
   cells. Other arbitrary object tags remain unsupported. Persisted
   source-cell values are not proof of target-row existence or access.
   All native lookup-based writes require the exact operator-attested qualified
   deployed engine; missing/unknown/refuted versions disable native create-only
   and conditional updates. Explicit composite/conditional requests refuse
   without fallback; legacy single-key seeds retain the documented POST path.
   Grist 1.7.16/17 have refuted cached lookup safety after error transitions.
   This deployment check does not replace native policy/identity checks.
   Explicit native conditional matching reuses fresh Owner, unrestricted
   bootstrap policy and stable schema checks. Only 1–8 selected plain stored
   Text, Choice, Bool, Int (signed 32-bit), Numeric (finite) or ordinary
   unpaired Ref (positive signed 32-bit row ID, exact stable destination)
   columns and a known row ID may form each fixed native no-add conjunction.
   Exact typed expected/desired/readback values are required; zero Ref,
   RefList, null, negative-zero input and other unsupported domains are refused.
   Ref guards and pending writes translate to IDs only after typed validation;
   no target-row existence or reciprocal effects are attested. Native numeric equality is not
   bitwise identity.
   All selected observed values are guards, even already-desired fields;
   only pending fields are written. Bounded batches group identical guard and
   patch shapes in one native bundle; no-op rows are omitted. Reserved lookup
   names are refused. Native acknowledgement must distinguish exactly the
   request-correlated matched and skipped slots; no outcome is disclosed without corroborating
   visible typed observations of all selected cells, stable schema and renewed Owner/unrestricted
   policy. Uncorroborated outcomes leave the attempted subset uncertain;
   skipped slots are never verified effects, and matched slots are not
   verified desired state without exact readback. No raw match data,
   fallback after dispatch, atomic
   schema/policy or row-incarnation claim.
   Verified record deletion reuses exact typed expectations and stable schema
   with fresh Owner and unrestricted bootstrap policy before dispatch and
   after native absence observation. A missing or censored precondition never
   authorizes deletion. Native null acknowledgement alone is not absence;
   unverified or uncertain outcomes forbid replay. No permanent row identity,
   atomicity or native cascade-preservation claim is made.
8. **Minimized output.** Selected tool help projects only numeric deployment
   limits and the native lookup write attestation status, never raw version,
   configuration, credentials or grants; no native query or permission proof.
   Inspection favors structure; rows are queried explicitly.
   Long encoded filters may use the fixed native JSON records/list read route
   under the same credential and limits. It is not generic POST forwarding;
   failed read responses never classify as uncertain native mutations.
   Optional record projection only retains requested public fields from one
   authorized native read with hidden columns disabled. It preserves censored
   markers and omitted fields, never infers hidden data or absence; malformed
   rows fail closed. Limit saturation is not a completeness or access claim.
   Bounded access matrices reuse the same authorized native current-credential
   observation as single-target/control reads, with explicit public IDs and no
   raw values. Inconsistent native row identities invalidate the whole matrix;
   missing rows and request-level refusal never prove ACL causes or existence.
   Optional explicit cell expectations compare only the same authorized native
   typed read's selected public values using the formula expectation comparator.
   At most 64 distinct pairs; no expected/observed value echo, extra authority
   or read. Missing, censored, erroneous and incompatible values are unqualified;
   request refusal or malformed row identities suppress all assertions.
   This does not attest policy, schema identity, column kind or event effects.
   Incoming dependency sets share the same native Owner and document-read
   authorization and existing redacted per-column projection for at most
   eight distinct explicit public targets. No additional authority, raw metadata,
   ACL-policy evaluation, atomic snapshot or predicted mutation effect.
   Formula, cell, comment and external content are untrusted data and cannot alter
   authorization or tool policy. Numeric compatibility output is limited to the
   supported safe shape and is distinct from stable mutation inputs.
9. **Operational isolation.** Rate limits are per authenticated principal; general
   operational events contain no principal/document identifiers. Protected audit
   identifiers never become general metric labels or a model retrieval surface.

## Native document user grants

Document-user grants are narrowly append-only: a caller with
`doc.schema:write` also needs fresh upstream Grist Owner proof. The target is
one explicit normalized individual address and a viewer/editor role, never
an owner, public group, wildcard or list. The Owner-visible native document
access list must identify the target as an **existing Grist org member** by
positive user ID, with no existing direct/inherited doc role; absent/opaque
members fail closed *before* Grist's otherwise account-creating share delta.
Native per-user access deltas are used; Gia never writes an entire access list. Existing, inherited or
ambiguous targets cannot be reassigned. Grist's readback must confirm the
target and preserve unrelated grant identities/roles or an uncertain-effect
error is returned. The full access list and personal emails of unrelated
members are kept private. All three sharing mutations use the existing typed
effect results: native response loss is `UNCERTAIN`, including a native HTTP
4xx/5xx observation where available; an acknowledged delta with failed persisted
verification is `APPLIED` with `postconditionVerified: false`, never an assertion
that access is effective. Both prohibit whole-operation replay and omit native
sharing diagnostics. Persisted grants are not represented as proof of
effective row ACL enforcement, and this operation never publishes a Form.

## Application access rules

Both ACL inspection and mutation require fresh native document metadata proving
`access === "owners"` before ACL metadata is read. Editing additionally requires
local `doc.schema:write`; native Grist Owner enforcement remains mandatory.
Ordinary group, user-attribute, targeted rule and column-resource previews
retain both authority checks and the exact strict planner and applicable
freshness check. Only document ID and pending change are disclosed; no
policy values, native refs, write, acceptance or effective enforcement.
Execution repeats preflight.

Only ordinary stable table/column groups and the contract's typed secret-safe
conditions/permission subset are writable. Explicit `record: "newRec"` is
allowed on the existing typed user/LinkKey record matches only for proposed row
creation/update; read/delete decisions with `newRec` remain protected and
non-editable. An omitted record context always means `rec`. The typed `column_change` condition compares a single stable column's old `rec` value with its proposed `newRec` value using equality/inequality only; it requires an existing Text, Choice, Int, Numeric or Bool column and is update-only (read, create and delete stay unspecified), including in nested conditions. It admits no literal or arbitrary operand. The separately bounded `match_boolean` leaf accepts only a JSON boolean against an existing Bool column; native `True`/`False` constants are not secret-bearing and can be inspected. Explicit `newRec` is create/update-only, with the same recursive permission guard as existing conditions. The `user_access_membership` leaf admits only two or three distinct native built-in roles and `in|not_in`, never arbitrary strings or model-provided identities. The `user_login_status` leaf compares only native `user.IsLoggedIn` with a JSON boolean; it never accepts arbitrary user properties, identity values, raw ACL text or extra fields. The `match_integer_flag` leaf is restricted to an existing Int column and numeric 0/1 literals, with the existing recursive `newRec` permission guard. The `match_empty_text` leaf compares only an existing Text column to the zero-length string and has no model-facing value field. Its optional `newRec` is create/update-only. Nonempty string literals, arbitrary numeric literals, arbitrary formulas and other membership operands remain protected. A bounded LinkKey name may be exposed
as structural policy metadata only when it participates in a normalized supported
record comparison; LinkKey values, secret-bearing URLs and literal-bearing opaque
formulas remain excluded. Finite `all` / `any` / `not` trees over the existing
typed leaves are bounded in width, depth, total node count and output formula
length; nested `everyone` and unrecognized expressions refuse mutation. Opaque formulas, memos, user attributes,
legacy/special/default/schema-edit policy and virtual overlays are not converted
into editable model content. Incomplete/censored/truncated metadata, overlapping
targets or lossy normalization refuses mutation. Read-only Owner inspection may
retain unrelated structural projections when ordinary resource scopes overlap
or duplicate; all affected groups are protected, no writable selector is exposed
for them, and a root marker explicitly states the global mutation block.
Read-only inspection may likewise retain verified column scopes beyond the
50-column write bound without relaxing the strict mutation snapshot or exposing
writable selectors. Wide scopes and global mutation refusal are explicitly marked.
Untargeted persisted policy is
fingerprinted internally and verified unchanged after the write.

User-attribute definitions are inspected only from the default native ACL
resource after the fresh Owner proof, as a closed structural projection with
validated existing table/column IDs and safe built-in user-property or LinkKey
**names**. The projection excludes values, raw definition JSON, formulas,
LinkKey tokens and URLs. Unknown, malformed, misplaced or duplicate-name
definitions remain protected. A separately bounded typed create/ensure/replace/delete
target in the existing access_rule_group action requires fresh Owner proof and
local doc.schema:write, refuses all native user-attribute writes whenever any
definition is opaque/ambiguous, rejects reserved names and missing stable
lookup columns, and never accepts raw JSON or arbitrary user properties.
Ensure creates an absent definition, reuses an equivalent one and refuses
conflicts. A fresh complete ACL and schema snapshot guards all actual
ordinary-group and user-attribute writes against detected stale planning
state; this preflight is not an atomic compare-and-set.
A local ordinary ACL permission patch selects one uniquely matching supported
typed rule under the same Owner and schema capability, including within a
protected mixed group. It changes only native permissionsText and verifies
all persisted ACL resource/rule fields and identities otherwise unchanged.
A local typed condition patch shares this selector and guard, preserves
permissions and all unrelated fields, and independently validates the native
derived parsed predicate. A bounded order swap selects two distinct supported
rules in the explicitly expected relative order and changes only their native
positions in one bulk update. Native position allocation is checked by
the resulting full order and exact preservation of untargeted fields;
ambiguous or insufficient position gaps are refused before writing.
Unconditional rules cannot be swapped. Local insertion adds one typed
non-unconditional rule before one unique supported anchor, refusing duplicate
supported rules, full groups and unsafe native position gaps. It verifies
the inserted definition and complete native order without changing any
pre-existing resource or rule. Local removal selects one supported
rule explicitly, refuses removal of the last rule in a group and verifies
exact preservation of all resources and remaining rule fields.
Column resource retargeting requires the complete expected ordered supported
rule group and explicit old/new nonempty same-table column scopes. It refuses
overlap with other column resources and opaque selected groups because changing
their scope could alter unrecognized semantics. Fresh Owner/schema authority,
complete stale-state preflight and exact preservation of all native rule rows
and unrelated resources are required. It does not change publication, sharing,
general/special permissions or identity authority.
Opaque rules are never accepted as writable selectors or rewritten.
Deletion and non-noop replacement refuse existing native ACL dependencies,
including opaque or noncanonical predicate forms. Typed `match_user_attribute`
ACL leaves accept only existing structurally verified attribute/field names
and comparable native primitive or Ref/id types; they expose no lookup values,
LinkKey tokens, identities or arbitrary Python. Unknown definitions and
unverifiable predicate dependencies fail closed. Writes preserve all
untargeted native ACL rows/resources, verify selected post-state and native
identity, and return uncertain/non-retryable effect on failed re-read.
Ordinary ACL writes still fingerprint and preserve user-attribute rows.
The lookup's effective results and confidentiality are not asserted.

The read-only ACL dependency projection traverses only already-normalized
closed typed conditions. It reports stable record/new-record column IDs,
built-in user-property names, LinkKey names and user-attribute name/field
pairs, deduplicated within each group. A protected or opaque group retains
unknown coverage and reports only references from independently validated
typed rules, never guesses from opaque formulas or unvalidated parsed trees.
Protected ordinary groups additionally expose a bounded ordered observation
of the persisted parsed AST and recognized permission bits; ambiguous ordering
gives no observation. For larger groups with verified order, only the first
20 rules and the total count are exposed, not a complete observation. Only fixed native node tags,
verified schema names and fixed built-in symbols may be returned. All literal
values, comments, unverified names and LinkKey operands remain redacted.
The same redaction applies to bounded persisted general and known special
resources, without resolving record fields or interpreting attribute rows
as grants. Unknown special names are counted, not returned. Permission
bits (including native aliases and schema-edit) are observational only;
absence is not evidence of implicit defaults or share-generated rules. This observation is not evidence of formula/AST
agreement or dependencies and cannot authorize mutation.
The separate Owner-gated share metadata presence observation returns no share
identifiers, options, keys or native errors and never attests dynamic rules.
Dependency lists do not imply rule reachability,
native policy validity or effective confidentiality. Read-only lint reports
only first-applicable-decision shadowing for the **same normalized condition
and permission** as `proven`; it never tries to compare arbitrary formulas or
reconstruct native authorization. Presence of LinkKey conditions produces an
explicit web-acceptance `warning`, including when a referenced user attribute
is sourced from a LinkKey. Protected/opaque groups return
`diagnostics:null` to avoid a false all-clear. No secrets, private values or
raw formulas enter model outputs.

Optional read-only `schemaImpact` inspection of one existing table/column
projects supported structural references only, including user-attribute source
table, lookup column and referenced attribute field. Independently validated
typed rules in mixed groups contribute known references without resolving
the group's unknown coverage. Unresolved ordinary groups, special/default
policy and opaque user attributes are explicitly
unknown; absence of a reported reference is not a safety guarantee. The
separate possible-condition groups and possible document-policy references
reuse the bounded redacted native AST observations (including ordered
prefixes) for opaque ordinary rules and verified user-attribute references
in general/known special policy respectively. Their verified schema identities are hints only:
formula/AST agreement is not established, and these hints cannot authorize
mutation. The same fresh native Owner proof is required. It neither writes
nor predicts native schema rewrites, effective access or confidentiality.

Focused structural ACL checks retain the same fresh Owner/read grant,
bounded normalized policy and share-presence observation. At most eight
distinct public targets/operations, projected by the existing impact and
coverage mechanisms; no full policy inventory, raw values, identity override,
atomic snapshot or effective enforcement claim.

Owner-only inspection has distinct evidence levels. The optional
`policyCoverage` classifies persisted ordinary components for the requested
operation, including protected/unknown influence. It accepts no invented
or live identity/record context and returns no predicted permission decision.
The [MCP Contract](MCP-CONTRACT.md) defines the native observation scope.

Grist decides live access. Inspection and persisted-write verification expose
structural evidence. Native regression qualification runs on
synthetic disposable Grist and identifies the version, surface and property
actually exercised. Model-facing `observe_record_access` reuses the ordinary
document grant and public-table boundary; it uses only the current native
credential, returns no cells or native error bodies and accepts no identity
override or LinkKey. It distinguishes an observed row, an empty result,
native HTTP 403 and unknown; none proves unobserved permissions or a stable
policy snapshot. Optional field observation recognizes the exact typed native
censorship marker or field presence/absence without returning values; it does
not establish indirect confidentiality. An optional distinct control row is
observed by the same bounded native query and credential; both outputs remain
value-free and a request-level refusal is not individual denial evidence.
A native API result applies to that API case. A LinkKey
browser result applies to the tested web-client context. Native production
qualification is read-only, and any unexercised case remains unqualified.

Custom widget data access requires a fresh native Grist Owner role and
`doc.schema:write`. The deployment registry grants standing authority for
`read table` or `full` on exact approved direct selections. The existing
explicit `confirmDataAccess:true` path applies to other selections, including
catalog mode where Grist can substitute a URL cached by the browser. Initial
installation still starts at `none`.

Permanent HTTPS URLs may serve evolving, operator-trusted code, including
multiple entries on one domain. The registered frame hostname must differ from
Grist's to separate the Grist origin and host cookies. Grist executes the
widget on the current user's behalf. The registry and readback verify the
configured metadata. The operator trusts the deployment, redirect behavior
and its dependencies.

Form-column writes are one-column, schema-gated, complete-snapshot
read-modify-write operations, refusing ambiguous/truncated native metadata,
preserving unrelated option keys and verifying exact persisted post-state.
An uncertain post-state must not be blindly retried. Questions exclude
link-bearing text, and Form publication/ACL behavior is not implied.

Reference-dropdown condition updates accept only the contract's validated typed
leaves, bounded Boolean composition or explicit removal on an existing Ref/RefList
column. The compiler is shared with column creation. The mutation refuses malformed
native state, checks the visible native schema and complete target options again
before submission, preserves untargeted options, and verifies visible schema
identities and complete persisted options on read-back. Detected stale state
refuses the write; this is not atomic CAS, and uncertain effects must be reconciled.
Optional expected predicates require a public source column and the same
closed native compiler on the same expanded schema. Exact expected-or-desired
persisted option comparison refuses conflicts before any dispatch, without
disclosing observed predicates or implying candidate visibility.
Optional literal no-write preview preserves the same schema-write grant,
public source selector, operand validation, strict option plan and pending
freshness check. Only target IDs and pending-change status are returned;
no raw predicate, option values, native acceptance or candidate evidence.
Dropdown filtering is not an authorization boundary.

The differential conditional-style patch additionally requires fresh native
Owner proof. It resolves the three fixed native owner types server-side,
preserves opaque paired entries and refuses incomplete ownership, shared
helper formula changes and deletion. Local widget patches never implicitly
switch a field from common to separate settings. Uncertain native effects
are not replayed. No raw action, helper identifier or arbitrary option JSON
is exposed through the patch contract. Optional expected attributes are
accepted only for an explicit update of one unique existing rule with
public target IDs and the same closed selected keys. Exact expected-or-desired
comparison refuses conflicts without disclosing native attribute values,
relaxing Owner/schema authority, or implying defaults or CAS.
Explicit no-write preview preserves
the same Owner/schema-write and initial owner, rule, exclusivity and
freshness checks, with public selectors and redacted pending status only.
It cannot qualify future helper creation or native effects. Owner-only calculation observation
uses the current native credential, at most eight explicit public table
record IDs, and only internally resolved helper columns. Typed native
responses are classified; no raw cell values, error details, helper IDs,
unrelated cells or credentials leave the adapter. Metadata drift produces
unknown. Calculation does not prove rendered appearance.

Ordinary column formula inspection requires fresh Owner proof and doc:read,
a stable visible public column and a complete bounded column snapshot. It
projects only the selected ordinary formula, stable public dependency names
and advisory hints; private column refs and unrelated metadata remain internal.
The optional calculation read uses the same bounded typed REST classification
as styles without requesting hidden cells. Unknown metadata, drift and
unreadable results never become positive qualification. No raw cells,
native error details, identity override or trigger event execution is added.
Sparse expectations on the formula-set action use only the already
authorized eligible visible cells in that same read and recheck. Explicit
selected cell pairs, at most 64, yield exact scalar or same-tag bounded
native temporal/text-list/reference match/mismatch or not_qualified without
echoing either value. Shared record validators bound epoch seconds, timezone
syntax, ordered distinct text labels and public typed reference destinations
and row IDs. No reference traversal, destination existence/incarnation proof,
cross-tag comparison, calendar conversion or choice-domain claim. Unavailable, protected, data,
censored, erroneous or unsupported cells cannot produce positive or negative
comparison evidence; metadata drift discards all assertions. No authority,
native action or production experimentation is added.
Trigger seed and replacement policies accept bounded stable dependency IDs,
resolve native refs privately and retain schema-write authority. Replacement
refuses detected stale metadata before mutation, without claiming atomic CAS.
Formula replacement previews retain the same schema-write grant, complete native
planning and applicable freshness checks; source selectors must be public
column IDs. Only selected and pending public IDs are returned, never formula
text, private metadata or cell values. No native mutation, acceptance or
trigger-event claim; execution repeats preflight. Optional explicit expected
formula and (when changing policy) complete expected trigger policy guard
only public selected fields in the same authorized native planner. Conflicts
are generic and refuse the whole plan before writes; neither formula nor
policy values are returned. The expected-or-desired comparison and fresh
snapshot do not constitute an atomic CAS or historical identity proof.
Creation does not guess newly assigned native refs for self-dependencies.

Choice inspection requires fresh Owner proof and doc:read on an ordinary
visible column; it projects bounded labels and supported colors, not raw
widget options or private refs. Choice presentation edits retain the existing
schema-write boundary and verify persisted target metadata and sibling options.
Local choice edits additionally require fresh native Owner proof, verified
section-field identity and existing separate settings. Removing a configured
label neither migrates data nor changes saved filters, ACLs or native value
validation. Unbounded native RenameChoices is not exposed.
Optional expected choice order and color guards require public selectors
and reuse existing native plans, grants and applicable local Owner check.
Exact expected-or-desired comparison refuses conflict without observed color
or label disclosure, default inference, extra authority or CAS.
Scalar format and base appearance inspection and edits require fresh native Owner proof with the
appropriate read or schema-write grant, verified public target identities and
existing separate settings for local edits. Only closed format fields are
accepted; full widget options, native IDs and stored cells are not exposed
by these projections. Combined presentation inspection retains the same
fresh Owner and read grant and only combines these three redacted domains
from one native acquisition; no raw metadata or rendering/snapshot claim.
Combined scalar-format and appearance updates retain the same native Owner,
schema-write, supported owner/type and preservation checks. Both closed
plans must succeed before the single options dispatch; preview never writes.
Optional expected patches reuse the closed planners and exactly the selected
keys. Each guarded domain must already match expected or desired native
persisted options; conflicts refuse before dispatch, including preview.
No raw option values in conflict results, additional authority or atomic CAS.
No raw options or weaker mutation authority.
Explicit presentation ownership transitions require
native Owner and schema-write, stable field identity and verified absence of
display and local-rule dependencies. Excluding verified inherited rules
requires explicit confirmation and preserves the common helper sequence;
returning to common requires confirmation of discarded local options.
Ownership previews retain those checks and the applicable freshness check,
exposing only public target IDs, requested source and pending change, never
option values or native helper references. No dispatch or rendering claim.
Local rule removal retains exclusive helper checks. No raw helper aliases,
implicit common promotion or helper-dependent reference transition. Native formatting tests operate on disposable synthetic
documents; no full-table export or local formatter is exposed as qualification.

Grouped conditional-style inspection retains the fresh native Owner and read
grant, strict public owner selectors and bounded native metadata/helper
resolution. A shared typed row read and metadata recheck expose only the
existing per-owner classifications, never raw values or private helper IDs.
Detected shared drift invalidates eligible calculations; no rendering,
atomic snapshot or new write authority is implied.

Native conditional-format changes require doc.schema:write and a verified
native owner. Formula text is a Grist column formula, not an ACL condition.
The shared executor uses fixed private native actions, preserves unrelated
widget options and refuses malformed helpers or incomplete ownership metadata.
Partial or ambiguous writes are reported uncertain and must be inspected
before replay, never blindly retried.

The separate locale operation accepts only two qualified canonical locales,
preserves unprojected native documentSettings keys and verifies the entire
post-write JSON. Missing, malformed or over-budget metadata refuses mutation;
uncertain writes cannot be blindly retried. Unprojected values never appear in
the model output.

Native Form publication is a separate bounded write, requiring an explicit
`confirmPublic:true`, Gia `doc.schema:write` and fresh upstream Owner proof.
Only an existing native Form's two recognized `shareOptions` flags may be
published, together with its required native page share. The fixed private
creation bundle uses a generated unpredictable link ID and a private
cross-action negative reference; none of these identifiers appears in MCP
output. Existing shares are accepted only when already published and uniquely
linked to the page; ambiguous, shared, unknown or unpublished native state
refuses mutation. Form layout, fields and document ACL state remain untargeted.
Readback verifies the native page/section/share graph, never anonymous
reachability or permission enforcement. Lost or unverified publication is uncertain; the
caller must not blindly replay it.

Form layout mutation and no-write preview accept the same finite, typed tree and server-side resolution of
stable column identifiers to existing native section fields. A protected,
unrecognized or partially readable existing layout refuses replacement rather
than discarding unknown attributes; destination layout has no URL-bearing or
arbitrary HTML elements. After write, the native persisted layout and stable
field bindings must match or the outcome remains uncertain. Layout changes do
not confer Form publication rights.

Native Form field-override edits are scoped to an existing verified Form widget,
column ID and unique native section field. A bounded complete metadata snapshot
is required before mutation, and the native post-state must preserve all
untargeted widget options. Input questions exclude URLs and link-like text.
An uncertain post-state is not a no-effect guarantee; native publication and
access privileges remain unchanged.
Expected patches on common and existing Form field options retain the
same schema-write grant, public selectors and initial native owner state.
Exact selected expected-or-desired comparison refuses conflict without
disclosing observed options, inferring inherited defaults or claiming CAS.
Common column and existing Form field option previews require the existing
schema-write grant, public stable targets and the same bounded initial
identity/options plan as execution. They return only public target IDs and
pending change; no native write, private field references, raw option
values, publication, native acceptance or reservation.

Hidden fields and saved filters are presentation state. A generated summary
table has its own native policy. Native roles, sharing and credential
administration remain in Grist and its deployment.

A same-document Form link requires explicit confirmation and native Owner
proof, including preview. Preview returns only public target and pending
change after the existing link resolution and freshness checks; never a
private path, share key, layout payload, publication or submission. Only the fixed Grist document-open and share-lookup messages are used.
The socket is constrained to a server-advertised worker on the configured
origin. The returned home share must match the exact native document and
document-local link identity. Gia verifies the public Form without credentials
before persisting the link and protects it in model-facing projections. No
raw share replies, credentials or public capability keys enter tool results.

## Document bootstrap

Creation/copy requires both the explicit deployment workspace ceiling and one
same-principal grant naming that workspace with `doc.schema:write`.
A document-only grant or capabilities from unrelated grants cannot manufacture
destination authority. Template copy separately requires source `doc:read`;
full-data copy requires deployment opt-in, a capability grant explicitly naming
the canonical native source ID, and fresh native Owner verification on that
same ID. A source workspace grant or URL alias is insufficient. OAuth additionally requires a verified
`doc:download` scope. Grist's native copy/download and destination `ADD`
authorization remain decisive.

Creator ownership and destination inheritance are native effects. A new document
may therefore expose full-copy data to a different audience. Copy verification
covers the observed destination and returned identifier. Sharing and publication
require separate qualification. A new document ID never widens the bridge
allowlist. Discovery is invalidated on every creation
attempt. Known created IDs survive failed membership verification; ambiguous
creation is not replayed by name or automatically deleted.

A native template is a bootstrap primitive, not a privacy scrub: it removes
user-table data, attachments/history according to Grist behavior while retaining
substantial metadata, formulas, comments/configuration and policy. Effective copied
policy is not guaranteed after referenced data is removed.

## Deployment and reporting

The process binds only to localhost behind an HTTPS reverse proxy with an explicit
host allowlist. Keep production operation limits finite, protect secret files and
audit sinks, and test native account rotation/revocation without logging keys.
No log backend, alert transport or secret database is embedded in the product.
Applicable hosted-service obligations remain in [Privacy](../PRIVACY.md),
[Terms](../TERMS.md) and [Support](../SUPPORT.md).

## Existing custom widget options

An additive bounded update can patch only inert literal `widgetOptions` keys
on an already identified custom widget. The native section and customView
identity, URL, access, mappings, and unrelated settings are preserved and
verified after write. URL, HTML/script, credential-like option names, nested
JSON and absent widget identity are rejected. This does not install or
approve a publisher, grant access, or verify remote widget execution. Lost
responses require read/reconciliation, not a blind replay.

Saved widget filter updates require complete stable native identity inventory.
Unsupported encodings remain protected: only public column IDs are projected,
not opaque filter values or private refs. Exact protected records are checked
on readback; protected targets and ambiguous inventory refuse mutations.
Saved filters are presentation rather than authorization; no unbounded
section export or local predicate evaluation is exposed for qualification.

Native chart role changes retain existing UI mutation authority, resolve only
public stable columns on the current table, and preserve retained field
metadata and unrelated section options. Omitted fields with local presentation
or display/rule dependencies are protected. No regrouping or production chart
renderer is exposed. Persisted configuration is not access or rendering proof.

Guarded standalone calendar mappings retain schema-write authority and public
stable table/column selectors. Both mappings use the same native resolver;
conflicting parsed state refuses before preview or dispatch. Fresh schema,
widget and field metadata and exact options/readback preserve untargeted
state; no private references, inferred defaults, additional authority or CAS.

Chart appearance edits share the chart UI authority and exact preflight,
change only applicable closed presentation keys, and verify all native field
metadata and untargeted widget state. Opaque role mappings and error-bar
pairings remain untouched; no renderer or additional authority is exposed.
Optional expected appearance uses the same closed keys and exact persisted
expected-or-desired comparison with the existing grant and freshness checks;
conflict refuses before preview or dispatch without raw observed values,
inferred defaults or atomic CAS.

Native reciprocal reference creation requires explicit bidirectional intent,
read/write/schema capabilities and native Owner. Only two verified empty
ordinary tables in unrestricted bootstrap documents (no custom ACL or shares)
are eligible for new binding. Refuse masked-emptiness risk; compare native
policy pre/post. No data migration or arbitrary
reverseCol metadata edits; Grist owns subsequent reciprocal propagation and
permission enforcement. Exact readback is not atomic CAS. Private numeric
metadata identities are never returned by the relation operation.

Same-endpoint reciprocal column-set inspection retains the native Owner/read
gate and explicit public endpoint/column selectors. A projected destination
conflict refuses before row reads; only verified matching reciprocal
columns receive the existing membership classifications from shared bounded
typed endpoint reads and metadata recheck. No raw cells or private refs
are disclosed; shared invalid evidence cannot qualify an eligible column.

Optional reciprocal pair qualification retains native Owner and doc:read
authority, bounds and deduplicates both current-credential typed REST
queries, rejects unexpected or duplicate rows and checks native metadata
before/after. Only classifications for explicitly supplied record pairs
are exposed; other record IDs, values and native error payloads are omitted.
Missing, censored, erroneous or invalid cells never establish non-membership.
Separate reads are not an atomic snapshot, propagation proof or cross-user
access qualification.

Native summary drill-down uses the existing UI schema-write boundary and
fixed section-link action, not data access grants. Fresh native Owner proof
is required before reading complete grouping provenance. Only independently verified
ordinary source/summary identities with complete visible grouping provenance
and same-page native grids are eligible. Two summary grids require independently
verified grouping sets, the same ordinary source, and a strict subset from
selector to target. Native ChoiceList/RefList flattening
requires exact supported generated types and public ordinary reference targets.
Cross-table links from custom widgets, hidden or unsupported grouping keys
and cycles are refused.
Readback checks unchanged native grouping/schema and untargeted widget state;
native row filtering remains Grist's responsibility, not an ACL.

Native summary-group inspection requires fresh native Owner and doc:read,
complete stable public grouping metadata and canonical native group calculation
for membership. Both explicit row-ID sets are queried with the current
credential, no hidden columns or identity override. A missing source row
cannot establish membership, even if its ID appears in a native group cell.
Only requested pairs and classifications are exposed; unrelated IDs, raw
cells and native errors remain internal. Metadata stability does not establish
atomicity or effective access in another context. No regrouping, detachment,
arbitrary group formula evaluation or additional write authority is introduced.

Native grid frozen-prefix updates use existing UI schema-write authority and
bounded grid options, not access grants. Complete unambiguous public visible
field provenance is required for the stable ordered prefix. Preflight and
readback compare native schema and field metadata and preserve untargeted
widget state. No raw field IDs or arbitrary option payloads are added. Freezing
is positional presentation state, not confidentiality or atomic CAS.

Native grid row-height modes reuse the verified grid options boundary and
preserve untargeted options, fields and schema. Only closed modes and bounded
native line counts are accepted; unsupported present row-height metadata is
not overwritten by this intention. Presentation is not access control.
