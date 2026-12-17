# MCP contract

Current contract: **Gia MCP v3**

The contract version describes the model-facing MCP tool surface. It is intentionally independent from the package/server implementation version.

The current HTTP transport supports MCP protocol `2026-07-28` via `server/discover`. Versions `2025-03-26`, `2025-06-18` and `2025-11-25` are refused, and legacy `initialize` is unavailable. A client's transport and JSON Schema dialect support are separate from its knowledge of Gia MCP v3.

## Tool surface

A v3 server exposes exactly these ten tools:

| Tool | Intent |
| --- | --- |
| `grist_discover` | discover explicitly allowed workspaces, documents, tables or columns |
| `grist_inspect` | inspect compact semantic document/page/widget/access-rule context |
| `grist_query` | query a bounded set of records or observe a native target row and optional control without cell values |
| `grist_add_records` | create a bounded record batch |
| `grist_change_records` | update, differentially reconcile or delete explicitly targeted records |
| `grist_add_structure` | create an empty document, copy an authorized source as a template or full data, or create bounded tables/columns |
| `grist_change_structure` | update bounded document metadata, update/rename/delete targeted tables/columns, or mutate one bounded ACL group |
| `grist_add_ui` | create one page or add one widget |
| `grist_change_ui` | mutate/delete explicitly targeted supported UI |
| `grist_help` | progressive disclosure of the current contract |

`grist_help` returns `contractVersion: "3"` so a client can identify the contract without relying on implementation version strings.

Unselected `grist_help({})` remains a compact ten-tool index. Selecting named tools returns actionable closed actions, key request shapes, fixed semantic safeguards, synthetic schema-validated examples, and the deployment-configured read/write/schema limits and positive `writeBatchRecords` separately from fixed ACL bounds. Selected help also returns `deploymentQualification.nativeLookupWrites` as `"operator_attested"` or `"disabled"` from the same startup setting as native lookup dispatch. This lets clients select eligible strategies and split bounded batches before attempting a mutation. It reveals neither the configured engine version nor secrets and makes no live remote version, document-policy, principal-grant or request-eligibility claim. It is guidance, not a second authorization source: the registered input schema, service checks and native Grist permissions remain authoritative. Client-side flattening of nested schema types does not authorize permissive inputs.

For targeted request discovery, `grist_help({tools:["grist_change_structure"],action:"delete_columns"})` returns the input JSON Schema of exactly one existing action, derived from the same registered Zod validator and its configured bounds, plus matching synthetic examples (possibly empty). Use `action:null` to select the actionless form of `grist_query`, `grist_add_records` or `grist_help`. The selector must identify exactly one known tool and one unambiguous branch; unknown combinations fail rather than falling back to a broader schema. The result names the tool and action, includes `contractVersion`, `inputSchema`, `examples` and a `semanticGuide` request for the full tool guide. JSON Schema cannot express every validator refinement, native precondition, authorization or effect guarantee. The full guide supplies semantic guidance, configured limits and deployment qualification; current validators, service checks and native Grist permissions remain authoritative. This static read-only help never queries Grist or changes permissions. Existing help forms remain unchanged.

The actionless `grist_query` optionally accepts `columnIds`: an array of
0–32 distinct public column IDs, with `[]` selecting row IDs only. Gia
makes the same bounded native current-credential query, with hidden columns
disabled; `hidden:true` is refused in projection mode. It then projects
the returned rows in native order to `{id,fields}` with only the requested
own fields. Native cell encodings (including typed censored markers, nulls
and errors) and omitted fields are preserved exactly, never filled or
interpreted. Malformed, duplicate or oversized native rows fail closed.
For a filtered request whose encoded record path and query exceed 4096
characters, Gia uses the fixed native JSON `POST /records/list` read route
instead of placing the filter in the URL. It preserves current-credential
authorization, filter, comma-separated sort tokens, limits, hidden and cell
format options. Short requests keep the existing GET route; no automatic
retry or write effect is inferred from a failed POST read. No larger
deployment read/write limits or pagination are introduced.

The response adds `projection:{columnIds,limit,limitReached}` to
`records`. The limit is the effective deployment-bounded requested limit;
limitReached means exactly that many rows were returned. Neither saturation
nor a smaller result establishes total row count, inaccessible-row absence
or a stable snapshot. No offset, paging, SQL, additional native read or
server-side field selection is introduced; projection minimizes model-facing
data, not Grist's upstream read cost. Filter, sort and cell format retain
their native behavior. Omit columnIds to retain the legacy response unchanged.

The additive `grist_query(action="observe_record_access")` takes a plain document
ID (not a URL), public table ID and one positive record ID. It runs the same
authorized native REST records query with the current Grist credential, a
fixed ID filter, limit one and hidden columns disabled. The result identifies
the requested document/table/record, read operation, native REST channel and
current-credential context; `policyAttested:false` explicitly excludes a
policy snapshot guarantee. Observations are `visible` (the requested row ID
was returned), `not_returned` (empty record list), `http_403` (native HTTP
refusal, cause not established), or `unknown` (other errors or inconsistent
response). Cell values, native error bodies, credentials and LinkKeys are not
returned. No identity override or LinkKey context is accepted. A missing
row is not proof of ACL denial, existence or column confidentiality; use
separately authorized controls and observations. This is one native read
observation, not whole-policy qualification or web-client evidence.
With optional `columnId` (a plain public field ID of up to 128 ASCII identifier
characters, excluding id, internal metadata and helper prefixes), the same
query requests typed cells. The result also identifies that column and reports
`fieldObservation`: `returned` (the visible row has the field), `censored`
(the exact native `["C"]` marker), `not_returned` (field absent), or `unknown`
(row not observed or response unusable). No value or error detail is returned.
A returned field is not proof of its semantic validity; an absent field is not
proof of its existence or the reason for omission. Only the observed field
and channel are covered, not indirect disclosure or other contexts.
An optional distinct positive `controlRecordId` on the same table makes one
native query with both IDs and limit two (subject to the configured read cap).
The additional `control: {recordId, observation, fieldObservation?}` reports
the same evidence for the control, including the same column if requested.
Unexpected or duplicate returned IDs make both observations unknown; a native
HTTP 403 applies to the request, not an individual row. The shared query
reduces differences between separately executed observations but does not
prove row existence, policy stability, or the cause of a missing row.

The additive `grist_query(action="observe_records_access")` generalizes the same
native observation to 1–16 distinct positive safe `recordIds` and 0–16 distinct
public `columnIds` on one explicit public table and plain document ID. The
configured read cap still applies. One native ID-filtered read with hidden
columns disabled uses typed cells when columns are selected. The result has
the same scope (documentId, tableId, operation, channel, identity,
policyAttested:false), selected columnIds and request-ordered
`rows:[{recordId,observation,fields:[{columnId,observation}]}]`. Field
observations are in request order and use the existing field classifications;
an empty selection produces empty fields arrays. Missing rows leave every
selected field unknown. Unexpected or duplicate native row IDs invalidate the
whole response; native HTTP 403 concerns the request, not individual rows.
No raw values, identity override, policy snapshot, denial/existence inference
or cross-channel evidence. The legacy single-target/control result is unchanged.

Optional `expectations:[{recordId,columnId,expected}]` on this matrix selects
1–64 distinct explicitly selected public cell pairs. It shares the exact
bounded scalar and typed d/D/L/R/r expectation domain of `column_formulas`
(including its public column selectors, excluding manualSort). The same
native typed read supplies ordered `expectations:[{recordId,columnId,result}]`
with match, mismatch or not_qualified; no expected or observed values are
returned. Unavailable, censored, erroneous, incompatible or unsupported cells
cannot qualify. Invalid native row identities or request refusal omit the
entire assertion projection. Unlike formula inspection, this observes the
returned cell encoding only, without schema or policy recheck, native Owner
requirement, column-kind attestation, reference existence or calculation-event
proof. It does not infer a cause for any unavailable value. No extra native
read or permission is introduced; omitted expectations preserve legacy output.

`grist_add_structure(action="create_tables")` requires a nonempty `columns` array per new table, matching native Grist TablePost. Missing or empty arrays are refused before any native write; Gia does not invent application columns.

The bounded `grist_add_ui(action="ensure_widget")` reconciles exactly one
native section on an existing page using its page ID, stable source table ID,
widget type and optional `groupByColumnIds`. An omitted grouping selects an
ordinary section. An empty grouping selects a grand total, and a grouping of
1–20 unique stable column IDs selects a summary of that set of columns.
Grouped reconciliation requires fresh native Owner proof. Gia verifies the
generated summary table using complete native column metadata so a hidden
grouping column cannot turn an existing section into a false grand total.
A sole existing section is reused with
its native widget ID and all configuration preserved. If absent, Gia invokes
the existing native `CreateViewSection`, verifies the returned ID and re-reads
the complete UI: earlier widget identities/settings and unrelated pages must
remain unchanged, with exactly one new matching section. Multiple matching
sections, incomplete UI state, unavailable tables, or changed pre-write
metadata fail closed. An uncertain native effect must be re-read before retry.
Use `add_widget` with client-owned stable IDs to create intentional duplicates.
The preflight and native creation are separate requests, so clients must
serialize writes to the same native UI.

The bounded `grist_add_structure(action="ensure_tables")` reconciles an
initial named-table schema when reconstructing an application from scratch.
Each table requires one or more explicit typed seed columns (`Any`, `Text`,
`Numeric`, `Int`, `Bool`, `Date`, `DateTime:UTC`, `DateTime:Europe/Paris`,
`Attachments`, `Choice`, `ChoiceList`, `Ref` or `RefList`). A legacy `fields:{type}` seed asserts type alone; a writable
initial data column uses `fields:{type,isFormula:false}` and must persist a
native `isFormula:false`. A matching computed column is a conflict before
any additional table creation. Gia reads the complete expanded native table and column identities,
rejects a missing or conflicting requested seed column on an existing table
before writing, and creates only absent tables. Before creation, it rereads
the bounded normalized table/column seed snapshot and refuses observed changes,
as for column seed reconciliation. It verifies every created stable ID, the requested column types, explicit writable intent when supplied,
and preservation of all preexisting table/column identities, types and observed
formula flags. Extra columns added later are preserved;
a repeat with the same seeds is a no-op. Incomplete metadata fails closed.
Native creation errors and unverified postconditions must be reconciled
before retry; no concurrency CAS is claimed. More advanced column properties
remain available via existing separate actions. This does not add an MCP tool.
Both `ensure_tables` and `ensure_columns` accept optional `preview:true`.
It runs the same Gia authorization, schema, conflict and applicable freshness
preflight, without native mutation. Returns `{documentId,preview:true,existingTableIds,pendingTableIds}`
or `{documentId,tableId,preview:true,existingColumnIds,pendingColumnIds}`,
respectively, preserving request order within each group. Pending IDs are
requested names, not created identities. No native acceptance, reservation,
persisted effect or cross-operation snapshot is claimed. Execution repeats
preflight.

`grist_change_structure` actions `rename_column`, `delete_columns` and
`delete_table` also accept optional literal `preview:true`. The existing
schema-write grant, public table boundary, item bounds, target identity
resolution and initial native freshness check still apply. Preview source
column IDs must be public ordinary identifiers (no metadata/helper/row IDs).
It returns `{documentId,tableId,preview:true,oldColumnId,requestedNewColumnId,pendingRename:true}`,
`{documentId,tableId,preview:true,pendingDeletionColumnIds}` (in request order),
or `{documentId,tableId,preview:true,pendingDeletionTableId}`, respectively.
No native mutation is dispatched. The rename name is requested, not a
predicted canonical ID. Censored or missing targets, ambiguous metadata and
detected drift refuse the preview. Column deletion preview checks all requested
identities at the initial preflight; subsequent per-column checks depend on
actual native effects. No later batch readiness, acceptance, dependent cascade,
reservation, persisted effect or transaction is claimed. Compose separate
dependency inspection and explicit native execution; execution repeats checks.
Omitted preview retains the existing mutation and result contract.

`grist_change_records(action="reconcile_record")` reconciles one existing
row by positive safe `recordId` and two maps `expected` and `fields` (desired
values) with identical sets of 1–32 public column IDs. It requires the existing
`doc:write` grant and fresh native Owner proof. Plain stored Text (up to 4096
characters), Int (safe integer), Numeric (finite number), Bool (boolean),
Choice (string, up to 4096 characters) and ChoiceList (typed REST
`["L", "label", ...]` with 0–64 distinct nonempty labels of at most
120 characters each) are supported with exact native types. The typed REST
empty list is `["L"]`, including when the underlying stored value is null.
ChoiceList order is significant; no sorting, deduplication, string
conversion or alternative empty representation. Null is not accepted for ChoiceList.
Choice values need not belong to configured presentation choices; the
operation changes row data, never requests option changes. Unpaired ordinary Ref and RefList columns also accept exact typed REST
`["R", "TargetTable", rowId]` and `["r", "TargetTable", [rowIds...]]`.
Ref IDs are positive safe integers or 0 for empty; RefList accepts 0–64 distinct
positive safe integers in exact order. The visible destination table must be
ordinary and its stable native identity must remain unchanged in preflight and
readback. Only explicit native `reverseCol:0` is accepted; reciprocal or opaque
ownership is refused. Gia translates changed reference values to native compact
data-action values (row ID or `["L", ...rowIds]`); readback compares exact typed values.
This verifies stored values, not referenced row existence or effective access.
Plain stored Date and DateTime columns support exact typed REST values
`["d", epochSeconds]` and `["D", epochSeconds, timezone]`, respectively.
Seconds must be finite, not negative zero, and within
[-62135596800, 253402300800). DateTime requires explicit native
`DateTime:<timezone>` metadata and the identical timezone string in every
nonempty submitted/observed value. The timezone is a bounded token of at most
128 characters (letters, digits, underscore, plus, minus and slash-separated
segments), not interpreted by Gia. Native null is accepted only for these
temporal columns, including clearing, filling and already-empty replay.
Gia translates typed temporal values to numeric epoch-second storage without
calendar parsing, timezone conversion, rounding or validating displayed dates.
This verifies exact persisted storage, not rendered time or timezone validity.
Formula/trigger columns, summary/on-demand tables, reciprocal references,
other list/object types, unknown or censored cells are not supported. The adapter checks stable visible table/column refs and typed native
readback, refuses any value matching neither expected nor desired, and sends
only fields not already desired through a fixed native `BulkUpdateRecord`
bundle on the one validated ordinary table. A homogeneous plan maps to one
native bulk action, as in REST PATCH. Acknowledgement requires one native
null return per action; missing or inconsistent acknowledgement is uncertain. It compares
fresh schema and targeted values before dispatch. Already-desired state returns
`changed:false` without dispatch; successful acknowledged updates verify exact
targeted values and stable schema and return `changed:true`. Both success shapes
include documentId, tableId, recordId and `persistedRecordVerified:true`.
No raw observed values are returned. Native permissions still apply; preflight
and readback are not atomic CAS, row lifetime guarantees or proof of absence of
native dependent effects. After acknowledged update but failed readback, report
`write_verification_failed`, `effectState:"APPLIED"`, `postconditionVerified:false`
and `retryWholeOperation:false`. Uncertain dispatch retains native uncertainty
without automatic retry. Ordinary update and delete remain unchanged.

Optional `requireNativeMatch:true` on `reconcile_record` requires an
operator-attested qualified native lookup release (see [Operations](OPERATIONS.md));
otherwise preview, no-op and execution refuse without fallback. It restricts the
request to 1–8 selected plain stored Text, Choice, Bool, Int, Numeric or
ordinary unpaired Ref columns, excluding native lookup keyword names self, sort_by and order_by.
Expected, desired and observed values must have the exact supported native
type: strings up to 4096 characters for Text/Choice, booleans for Bool,
signed 32-bit integers for Int, finite numbers for Numeric, and typed
`["R",destinationTableId,rowId]` with the exact same visible ordinary
destination and a positive signed 32-bit row ID for Ref. Zero, RefList,
reciprocal references, negative-zero input/observation, null, other lists
or temporal tags and formula/trigger columns are refused. Reference guards
and pending writes translate to native row IDs only after typed validation;
stable destination identity is rechecked and no target existence is inferred. Native numeric equality is not bitwise storage identity
(e.g. signed zero is not distinguished by native lookup). It additionally
requires verified unrestricted bootstrap ACL/share policy and fresh Owner checks.
A changed plan uses one fixed native BulkAddOrUpdateRecord with row ID and the
freshly observed supported typed value of every selected field as a conjunction, including
already-desired fields, add=false, update=true and on_many=none; only pending
cells are written. This moves the decisive selected-value conditions into the
native update rather than merely comparing before dispatch.
It neither adds a missing row nor falls back to unconditional update.
The strict native nested slot acknowledgement and unchanged stable schema,
typed desired readback and renewed Owner/policy checks are required for
`changed:true,nativeMatch:"matched"`. Already-desired state returns
`changed:false,nativeMatch:"not_dispatched"` without a native match claim.
Both matched and skipped slots require uniquely visible supported typed
observations of all selected cells, unchanged schema and renewed Owner/unrestricted policy
before their outcome can be disclosed. A corroborated skipped slot yields
`record_match_conflict`, `effectState:"NOT_APPLIED"`, recordId and
retryWholeOperation:false, without disclosing why matching failed. Either
uncorroborated slot or uncertain dispatch retains attemptedRecordIds with
uncertain_write; a corroborated matched slot with a differing visible value
retains acknowledgedRecordIds with write_verification_failed. No raw lookup values,
batch CAS, permanent row incarnation, atomic schema/policy check or guarantee
of dependent effects. Existing single/multi-row reconciliation is unchanged
when this explicit option is not requested.

`grist_change_records(action="reconcile_records")` generalizes the same
mechanism to `records:[{recordId,expected,fields}]` with 2–16 distinct positive
safe row IDs and independently selected fields per row. Each row has identical
expected/desired column sets; the union across the request is limited to 32
distinct public columns. Every row must be uniquely visible with exact
supported stored types for its own requested cells; untargeted cells are not
compared or written. Stable schema checks cover the union. All targets are planned
before dispatch; fully desired rows are omitted. All remaining changed rows
must fit one configured native write bundle. Different changed-field sets are
grouped by identical sets into fixed native bulk actions, ordered by first
occurrence of each set. No cell padding, implicit multi-request splits or
arbitrary user-action input; oversized plans are refused.
Existing deployment read/write bounds apply. Fresh typed row and stable-schema
checks cover all requested rows. Success returns documentId, tableId,
recordIds (request order), updatedRecordIds (dispatched rows in request order),
changed and persistedRecordsVerified:true. On acknowledged but unverified
write, the same verification error names reconcile_records and includes
acknowledgedRecordIds (only dispatched rows, not verified effects). Dispatch
uncertainty retains native batch evidence with attemptedRecordIds identifying
the dispatched subset, never the already-desired rows.
No automatic retry, extra authority, CAS or guarantee of dependent effects.

Optional `requireNativeMatch:true` on `reconcile_records` generalizes the same
native conditional mechanism to all selected rows (1–8 supported scalar fields
per row, 32-column union, existing 2–16 row and deployment bounds). The entire
request must fit one configured native write batch, even if some rows are
already desired. Every dispatched row uses its full freshly observed selected
scalar conjunction including already-desired fields, with only pending cells
written. Identical guard and changed-field sets share one fixed no-add native
action in a single bundle; different sets are not padded. Fully desired rows
are not dispatched. Strict per-action and per-slot native acknowledgement
is correlated back to original request order. All requested selected cells
must be uniquely visible and typed on readback under unchanged stable schema
and renewed Owner/unrestricted policy, or the whole attempted subset remains
uncertain (attemptedRecordIds, no native slot disclosure). Success requires
every dispatched slot matched and all requested fields observed desired,
adding nativeMatch:"matched" (or "not_dispatched" for a full no-op) to the
unchanged batch success shape.
Corroborated incomplete results are errors with operation:"reconcile_records",
postconditionVerified:false, retryWholeOperation:false and request-ordered
acknowledgedRecordIds (native matched), skippedRecordIds (native skipped),
verifiedRecordIds (only matched rows with exact desired readback),
unverifiedRecordIds (non-skipped requested rows whose desired readback differs,
including no-op rows), and notDispatchedRecordIds (initially desired rows).
All dispatched slots skipped yields record_match_conflict/NOT_APPLIED;
mixed matched/skipped yields partial_write/PARTIALLY_APPLIED; all matched
with unverified desired state yields write_verification_failed/APPLIED.
These states describe native acknowledged effects, not a batch CAS or proof
of causal row identity. A skipped row is never counted as verified application,
even if another writer produced the desired state. No raw values, fallback,
arbitrary lookup, schema/policy atomicity or automatic replay.

Both reconciliation actions accept optional `preview:true`. This uses the
same current-credential reads, validation, write grant, Owner proof, freshness
checks, applicable native policy and deployment bounds as execution. On success
it returns `{documentId,tableId,preview:true,recordIds,pendingChanges}` before
any write. `recordIds` follows request order. `pendingChanges` contains only
rows with pending changes, in request order, as `{recordId,columnIds}` with
sorted public column IDs and no cell values. An empty array indicates the
requested values were already observed. The preview has no write effect,
reservation, native condition result or persisted postcondition. A later
execution repeats the checks and computes its own plan.

`grist_change_records(action="delete_verified_records")` accepts
`{action,documentId,tableId,records:[{recordId,expected}]}` with 1–16 distinct
positive safe row IDs, nonempty explicit expected field maps from the same
supported typed stored-value subset, and at most 32 distinct public columns.
It requires existing doc:write authorization, native Owner, an ordinary unlocked
table and verified unrestricted bootstrap policy (no custom ACLs/shares).
The adapter checks all rows are present and uniquely visible with exact
expected values, repeats native Owner/policy, typed row and stable schema checks
before one bounded native POST /records/delete request, and requires exact null
acknowledgement. Already absent, hidden, mismatching or malformed targets refuse
dispatch. Success requires an empty bounded native ID-filtered readback under
unchanged stable schema and renewed Owner/unrestricted policy checks.
Success returns documentId, tableId, recordIds, deletedRecordIds (both in
request order), changed:true and persistedAbsenceVerified:true. This attests
observed absence after native acknowledgement, not permanent row identity,
causal proof of the removal of a particular row incarnation, atomic CAS or
preservation of native dependent effects (including incoming references).
Acknowledged but unverified absence returns write_verification_failed with
effectState:"APPLIED" (native acknowledgement, not verified deletion),
acknowledgedRecordIds, postconditionVerified:false and retryWholeOperation:false;
uncertain dispatch reports attemptedRecordIds, never blind retry. Native IDs
may be reused and absence may change after observation. This operation is
explicitly destructive, not a replay-idempotent ensure-absence operation.
Optional `preview:true` on verified deletion runs the same Gia preflight,
including write authorization, Owner/policy, typed expectations, freshness
and deployment bounds, but returns only
`{documentId,tableId,preview:true,pendingDeletionRecordIds}` in request order.
No native deletion is attempted or absence/dependent effect asserted.
Execution repeats preflight. Ordinary delete behavior is unchanged.

The bounded `grist_add_records(action="ensure_record")` reconciles **one**
explicit keyed record on a caller-authorized document. A fresh native Owner
check prevents partially visible row sets from silently duplicating data.
The default `keyColumnId` selects an existing non-formula `Text` column with a nonempty
at-most-128-character string value supplied in `record.fields`. At most 32
explicit writable fields are accepted. Gia queries up to two native records
for that key and rejects duplicates, conflicting field values, malformed
metadata and unverified persistence. If one row matches every supplied field,
it returns its stable numeric ID without writing; otherwise it attempts creation
and verifies the unique exact persisted values and acknowledged native row ID
on readback. A native create-only skip can instead return a verified matching
row with `changed:false`, without claiming creation.
Unrelated native columns are not updated. Formula columns cannot be written.
Both keyed actions require a complete bounded expanded visible schema with stable
native table/column identities and explicitly non-formula submitted columns.
The selected table's visible metadata must remain unchanged after the row read
on a no-op, before creation, and during post-write verification or recovery.
A matching row in a replaced table or column cannot establish an effect.
For documents with verified unrestricted bootstrap policy (no custom ACLs or
shares), ordinary unlocked native tables, non-reserved public Text keys and one
configured write batch of homogeneous plain stored Text/Int/Numeric/Bool
fields with exact scalar values, Gia uses fixed native create-only PUT
(`noupdate=true&onmany=none`). The native key is a lookup criterion, not a
generic caller-provided upsert. Keys self, sort_by and order_by, nonqualified
metadata/values, differing field sets or multi-batch plans retain the legacy
POST path and its race limitations for single-key requests, as do restricted or unknown policies.
Gia rechecks unrestricted policy after dispatch and recovery and withholds
native lookup outcome evidence unless corroborated by unique matching visible
readback under unchanged schema. An uncorroborated skip is reported conservatively
as uncertain, not as evidence of a hidden key.
No global uniqueness or safety against arbitrary concurrent writers is claimed.
Native coercion of submitted values that changes readback causes an uncertain
outcome instead of a false success. This is useful for synthetic application
seeding and safe sequential restarts, **not** a Grist uniqueness constraint,
atomic compare-and-swap or general safe concurrent upsert. A failed or uncertain
write must be explicitly reconciled before repetition. No new MCP tool.

Both keyed actions alternatively accept `keyColumnIds` (exactly 2–4 distinct
nonreserved public column IDs), mutually exclusive with `keyColumnId`.
Each component must be a plain stored Text column with a nonblank exact string
of at most 128 characters, or an ordinary unpaired Ref column with an exact typed
`["R",destinationTableId,rowId]` value and positive signed 32-bit row ID.
All Ref destinations must be ordinary visible unlocked tables with stable native
table identities, rechecked throughout. No zero Ref, RefList, reciprocal
references, display-label resolution or target-row existence claim. Each
requested typed tuple must be distinct; no trimming, normalization or
concatenation of values. The entire composite request,
including already-present rows, must fit a single configured native create-only
batch of homogeneous qualified fields (Text, Choice, Bool, signed 32-bit Int,
finite Numeric and positive typed ordinary unpaired Ref), on an ordinary
unlocked table in a verified unrestricted
bootstrap document. Native lookup qualification is required for composite requests; unqualified deployments retain only the existing single-key legacy seeding path. Composite requests have no legacy POST fallback, including
when policy or metadata cannot be verified. Owner and unrestricted policy are
checked before exact reads and again before dispatch or no-op; post-write
and recovery evidence requires renewed Owner and unrestricted policy.
Each read phase performs one bounded native typed read per exact tuple with
a conjunctive singleton filter for each component and limit two. Duplicate,
malformed, conflicting or cross-tuple reused identities fail closed. Independent
IN filters are not a paired tuple query; no Cartesian candidate search or
unbounded scan is used. At most 16 tuples and the existing total read capacity
requirement (2 for one row, 2n+1 for a batch) apply. The fixed create-only PUT
places every component in the native require map and only remaining fields
in the payload. All supplied typed Ref fields (key and payload) retain stable
destination identity for all comparisons; native filters and PUT translate
them to the corresponding numeric row ID only at dispatch. Shared no-op,
creation, acknowledgement and recovery envelopes
are unchanged. No global unique index, transaction across reads or atomic
policy/schema assertion is introduced.

`grist_add_records(action="ensure_records")` reconciles 2–16 distinct keyed rows
on one existing table in a single bounded request. The Owner-gated, complete
multi-key read rejects duplicate requested or persisted keys, conflicting values,
non-writable columns and truncated results before creating missing rows.
Both keyed actions share Owner-gated preflight, fresh schema/row comparison
and acknowledged-identity verification, with their respective read bounds,
result shapes and error evidence. Both accept optional `preview:true`,
running the same Gia preflight including applicable policy, qualification
and deployment bounds without dispatch. Both preview shapes are
`{documentId,tableId,preview:true,recordIds,pendingCreationIndices}`.
`recordIds` is request-ordered with an observed matching native row ID or
null for each key with no matching visible row; `pendingCreationIndices`
contains the zero-based indices of those keys. This is not proof of global
absence (especially on the legacy single-key path with restricted policy).
No created IDs, raw values, reservation,
native acceptance, verified effect or snapshot across operations is claimed.
A later execution repeats all preflight checks. The adapter validates schema and prior
records again, creates only missing keys,
then verifies all stable row IDs in input order. For both keyed actions,
a complete, ordered creation acknowledgement (including Gia's internal batches)
must correlate with the native readback for every created key; native skipped
slots are separately verified as matching existing rows and never contribute to
createdIndices or changed. Incomplete, duplicate or contradictory
acknowledgements cannot establish verified creation. On batch recovery, a
native skip counts as not applied only if corroborated by unique exact visible
readback under unchanged schema and verified unrestricted policy. Otherwise
the effect remains uncertain, including all-skipped conflicts.
Replaying identical rows is a no-op. On a failed reconciliation after a received
acknowledgement, only matching acknowledged and observed row IDs count as
confirmed created indices/IDs. For keyed batch errors, `confirmedEffects`
and `completedItems` never count rows lacking a matching native creation
acknowledgement. Following uncertain native dispatch, matching unique rows may
appear separately in `recoveryObservations` (requestIndex and recordId);
these are observations, not causal creation evidence, and remain within
`uncertainItems`. Unattempted native suffix items retain `remainingItems` /
`remainingBatches`. A definite inner failed batch with fully verified prefix
returns the existing partial-write result; if prefix verification is
incomplete, the uncertain result separates its definitely failed count as
`notAppliedItems`. A first definite rejection or local pre-dispatch guard
retains its original error and performs no recovery read.
Uncertain or partial outcomes forbid blind batch retries. This is not a native uniqueness index, transaction,
concurrent upsert or cross-table orchestration; the external client reconciles
before retrying. No additional MCP tool is introduced.

Both `grist_add_structure(create_tables)` and `grist_add_structure(create_columns)` accept only creation metadata actually persisted by the supported native Grist operations: optional `label`, `type`, `isFormula`, `formula` and `widgetOptions`. Native `AddTable` and `AddVisibleColumn` do not persist `description` and do not resolve the public stable-ID alias `visibleColumnId` at creation time. These two update-only fields therefore fail validation **before any create write**, including mixed batches, rather than producing a misleading success. To set them, first create the column with supported fields, then call `grist_change_structure(action="update_columns")` on the resulting stable IDs; update verification and uncertain-write handling remain authoritative. This narrows previously advertised but ineffective create inputs, not a functioning native creation workflow.

`grist_add_structure(action="ensure_columns")` reconciles a bounded homogeneous
batch of explicit typed columns **on one existing table**, for incremental
application construction and restart. For every requested stable ID, either the
column already exists with precisely the requested native type and formula
intent, or Gia creates it and rereads the complete native column state.
A type-only seed is `fields:{type}` (preserving legacy behavior without
asserting whether Grist internally marks it as computed); an explicitly writable
data seed is `fields:{type,isFormula:false}` and requires native readback of
`isFormula:false` for the matching stable ID. A formula seed is
`fields:{type,isFormula:true,formula:nonemptyGristPython}`, with a 4096-character
bound and no unrelated native fields. Both use the same closed supported types:
`Any`, `Text`, `Numeric`, `Int`, `Bool`, `Date`, `DateTime:UTC`,
`DateTime:Europe/Paris`, `Attachments`, `Choice`, `ChoiceList`, `Ref:<table>` and
`RefList:<table>`. For the same types except `Attachments`, a seed of
`fields:{type,isFormula:false,formula:nonemptyGristPython}` creates a writable
column with an insert-only default unless an explicit recalculation policy
is supplied. With the default policy, Grist evaluates it for an omitted field
on insertion, preserving explicitly supplied values and subsequent edits.
The same seed may include the complete
`recalculation:{mode:"default"|"never"|"manual_updates",dependencyColumnIds:[stableColumnIds]}`
policy used by formula replacement. DEFAULT accepts up to 100 distinct existing
public same-table dependencies; NEVER and MANUAL_UPDATES accept none.
Dependencies must already exist and must be distinct from the seed target.
Create first and use replacement to establish self-dependency, without guessing
private refs. The legacy `recalculateOnColumnId` remains a mutually exclusive
alias for DEFAULT with one existing distinct dependency. Gia resolves native
refs privately, creates in one native request, verifies exact persisted trigger
metadata and rejects conflicting existing policy on replay. The reference destination and formula dependencies must
already be valid in native Grist. A matching existing formula is reused without
rewriting it; for an explicit formula seed a differing formula, an explicit data
seed targeting a formula column, or a conflicting type
fails before creating another requested column in the same batch. All prior
native column IDs, refs, types and observed formula metadata remain unchanged.
Missing/duplicate IDs, incomplete/censored metadata and malformed formula seeds
fail before any write. Other widget, dropdown and Form configuration uses the
existing independent operations. Generated native auxiliary columns are not
invented or identified as application fields. New-write normalization or
post-read uncertainty demands reconciliation, never blind replay. No native
cross-writer CAS, general schema migration engine or new MCP tool is implied.

`grist_add_structure(action="create_columns")` also accepts a homogeneous
batch of configured data columns. Each item has `id`, `fields:{type,label?}`
and `configuration:{form?,dropdownCondition?}`. The `form` object accepts
`question`, `required` and `acceptFromUrl` as native Form column defaults.
The `dropdownCondition` object accepts the following typed predicate leaves:

| `kind` | Operand fields |
| --- | --- |
| `choice_field_equals_literal` | `choiceColumnId`, `value` (bounded plain text for a Text or Choice column) |
| `choice_field_equals_record` | `choiceColumnId`, `recordColumnId` (compatible Text/Choice, Int/Numeric, Bool, Date or Ref to the same table) |
| `choice_field_equals_record_ref` | `choiceColumnId`, `recordColumnId` (existing Ref-only variant, both Ref to the same table) |
| `choice_id_in_record_reflist` | `recordColumnId` (RefList to the dropdown table) |

A leaf may be negated with `{kind:"not",condition:leaf}`. A single `all` or `any`
combines two to eight leaves or negated leaves via `conditions`. No recursive
Boolean groups or raw expressions are accepted. All operands are validated;
compiled text is bounded by the native 2048-character limit.

Conditions require a new `Ref` or `RefList` column and existing operand columns.
Gia builds the native definition in the creation action and verifies the stable
ID and persisted configuration. An exact existing definition is reconciled
without another create. Before creating missing columns, Gia repeats the
bounded visible schema identity/type/formula-ownership snapshot and resolves
the same plan. A conflicting existing column or detected stale state fails
preflight. Readback verifies the requested configuration, all preexisting
visible table/column identities, types and observed formula ownership, and
the expected visible column count change only on the target table. This is
not atomic CAS or a guarantee about unobserved metadata. If Grist assigns
a different ID, reconcile the issued IDs before retrying. Exact normalized
acknowledgement followed by failed verification returns
`effectState:"APPLIED"`, `postconditionVerified:false` and the existing
`confirmedEffects` column-ID projection, without confusing readback HTTP
status with a failed write response. No blind replay. Native Form settings and dropdown conditions are
stored separately from ACL enforcement. A stored dropdown predicate does not
establish filtering behavior in a native Form or authorization of submissions.

The bounded ACL condition input language is advertised using local JSON Schema `$defs`/`$ref` references for its finite depth levels. Clients must resolve these local references to discover the complete closed predicate variants; a client's flattened or `unknown` display is not evidence that Gia accepts arbitrary predicates. Server-side validation, depth/width/node bounds and closed actions remain unchanged. This is not a promise of support for every client's JSON Schema dialect.

`grist_change_structure(action="update_form_column_options")` writes one
existing stable column's Form question, required flag or URL-prefill flag, keeping
all other native `widgetOptions` untouched, including protected dropdown/style
configuration. It refuses malformed or truncated native state, verifies the
complete persisted options, and returns an idempotent no-op on re-execution.
`question:null` clears the question. This does **not** create, render, submit or
publish forms, accept link-bearing question text, or change native sharing.
Both common and native Form field option patches accept optional `expected`
with the same closed schema and exactly the desired keys. The selected
persisted option state must match the entire expected or entire desired
patch, using the existing planner; partial mixtures conflict. Null question
means absence; flags require explicit persisted booleans, not inferred
inherited/default values. Both inputs are validated even on replay.
Guarded requests require public selectors, retain the existing grant and
initial owner snapshot, and refuse conflicts before preview or dispatch.
No additional freshness or atomic CAS guarantee, raw observed options or
rendering/access claim. Omission retains legacy behavior.
Optional literal `preview:true` requires public stable table and column IDs,
uses the same schema-write grant and initial differential plan, and returns
only `{documentId,tableId,columnId,preview:true,pendingChange}`. No native
dispatch, acceptance, reservation, rendering or submission is inferred.

`grist_change_structure(action="append_choice_options")` appends up to 64
unique, nonempty plain-text labels to one existing native
`Choice` or `ChoiceList` column, including calculated columns with complete formula metadata. Only missing labels are appended in the
caller-supplied order; existing choices are never removed, renamed or reordered.
Native `widgetOptions.choices` is updated while sibling options, including
choice colors, Form configuration and conditional styles, remain unchanged.
Gia rejects malformed/incomplete native metadata, duplicate labels, over-limit
lists and unrelated column types; re-reads the complete options and column
type to verify persistence. Identical repeated requests are no-ops.
Uncertain native writes require inspection before retrying; external
concurrent editors still need serialization. This action does not constrain
row-level data or bypass ACLs, and adds no MCP tool.

`grist_change_structure(action="reorder_choice_options")` reorders the exact
complete set of 2–64 already configured labels in a native
`Choice` or `ChoiceList` column, including calculated columns. The caller supplies the entire ordered set;
missing, extra, duplicate, malformed or unknown labels fail closed before a write.
A successful reorder changes only the ordered `widgetOptions.choices` array,
preserving all choice colors and sibling Form, style and other options. Gia
checks a complete current native schema snapshot, repeats the check before
writing, verifies post-read persistence and returns a no-op when the order
already matches. Transport/partial effects require inspection, never blind
replay. It cannot edit record values, authorizations or individual choice names.
Optional `expected` is the complete prior ordered label permutation, validated
against the same native label set as `orderedLabels`, even on replay.
The observed order must equal expected or desired, otherwise refuse.

`grist_change_structure(action="set_choice_colors")` changes one or both
closed `#RRGGBB` colors of a *previously configured* Choice or ChoiceList label.
It preserves the choice list, other label colors, Form settings and all sibling
native options; a repeated identical request is a verified no-op. Unknown labels,
non-choice columns, incomplete formula metadata, malformed existing color state, excessive metadata
and invalid color values are refused before any write. It uses `doc.schema:write`
and complete native readback, never updates row values or grants. Choice
presentation operations verify unchanged formula ownership, expression and other
native column metadata as well as the requested options.
Uncertain effects must be reconciled without blind retries.
Optional `expected` on color edits uses the same closed color schema and
exact selected keys as `colors`. Selected persisted colors must as a whole
equal expected or desired; no inferred defaults, absent-color assertion or
color deletion. Both choice guards require public table/column selectors
and retain the same grant, applicable Owner/local ownership, freshness and
readback, including preview. Conflict refuses before dispatch without
additional native reads or atomic CAS. Omission retains legacy behavior.

`grist_inspect(action="choice_options",documentId,tableId,columnId,widgetId?)` observes
one ordinary visible Choice/ChoiceList column's **common** configured domain
under fresh native Owner proof and `doc:read`. It returns bounded ordered
`choices:[{label,colorsStatus,colors?}]` when the domain is observed, with
closed supported fill/text colors. Unknown style attributes are protected;
malformed styles are incomplete without hiding otherwise intelligible labels.
Missing/malformed/ambiguous options are incomplete, other types unsupported.
No raw options or private refs, actual menu membership, validation or
visual-rendering claim. With a stable widget ID, it resolves the unique native
section field using the same ownership checks as conditional styles, returning
`source:"column"|"field"|"unknown"`. Empty native field options inherit common
choices; existing separate field options are observed independently.

`grist_inspect(action="presentation_options",documentId,tableId,columnId,widgetId?)`
shares one authorized native acquisition and owner resolution across the
choice, scalar-format and base appearance inspections. Returns the same
public target IDs and optional widget source with independent nested
`choiceOptions`, `formatOptions` and `appearanceOptions` projections, each
retaining its existing domain status and bounded values (without repeated
target IDs or source). Unknown widget source returns only the target,
`source:"unknown",status:"incomplete"`. No raw options, inferred defaults,
native rendering or atomic snapshot claim. Legacy actions are unchanged.

`grist_change_structure(action="patch_presentation_options",documentId,tableId,columnId,widgetId?,format,appearance,preview?)`
requires both nonempty closed patches from `patch_format_options` and
`patch_appearance_options`, on a supported scalar-format column or existing
independent widget field. Both planners run before dispatch, on the same
authorized native owner state; one combined options update is sent only
when changed. Same Owner/schema-write, freshness and exact metadata/options
readback, no-op replay and redacted literal preview as the individual
actions. An invalid patch refuses the whole plan before any write.
No intermediate persisted format-only state, raw options, rendering,
reservation or atomic CAS claim. Existing single-domain actions unchanged.

Optional `expected` on `patch_format_options` and `patch_appearance_options`
uses the corresponding closed update schema and exactly the same requested
keys as `update`. On `patch_presentation_options`, `expected:{format,appearance}`
supplies both complete corresponding patches. Each selected domain must
as a whole already match expected or desired native persisted options.
Different domains may independently be expected or desired; within a
domain, a conflicting mixture is refused. Both patches must be valid
against the observed native type and untargeted options. The same planner
checks exact persisted values, implicit date/time flags and deletion
(`null` where supported means absence, not a stored null or inferred default).
No absent date/time pattern assertion is introduced. Conflicts refuse
before dispatch, including preview. No extra native reads, historical
identity or atomic CAS guarantee; omission preserves legacy behavior.

`grist_change_structure(action="remove_choice_option")` with
`{documentId,tableId,columnId,label,confirmRemoveChoice:true}` retires one
configured label from an ordinary Choice/ChoiceList column. It edits
only the choices array, preserves all styles (including the removed label),
other options and formula metadata; it never migrates cells or saved filters.
An absent label is a verified no-op; re-adding it can retain its original
color. The same preflight/readback executor as the other common choice
operations is used, under existing schema-write authority. Native regression
tests distinguish configured choices from persisted values, including values
outside the configured domain. Compose bounded `grist_query` observations
to verify actual readable rows. This is not a data-validation or ACL feature.
The seven differential common/local presentation mutations (`append_choice_options`,
`reorder_choice_options`, `set_choice_colors`, `remove_choice_option`,
`patch_format_options`, `patch_appearance_options`, `patch_presentation_options`) accept optional literal
`preview:true` for public column IDs. The same authorization, ownership,
target, option plan and freshness check (when a change is pending) apply
without native dispatch. Returns only
`{documentId,tableId,columnId,source:"column"|"field",preview:true,pendingChange:boolean}`
and `widgetId` for local settings. No labels, colors, raw options, persisted
effect, native acceptance, rendering or reservation are claimed. Existing
local settings and removal confirmation requirements remain; execution
repeats preflight. Omitted preview preserves the existing contract.

All four choice presentation mutations accept optional `widgetId`. Local edits
require fresh native Owner proof in addition to the existing schema-write
capability, and existing separate field settings. They never activate local
settings or mutate common choices. Exact field identity, common column state
and unrelated target field metadata are checked before and after the write.
Native `RenameChoices` scans and rewrites matching rows and saved filters
without an explicit bounded row selection; preflight counting cannot ensure
an atomic write limit. Gia does not expose it. Compose explicitly bounded
record mutations, configured label edits and separately authorized saved-filter
updates; inspect dependent formulas, ACLs and predicates before changing their
literals. No automatic migration or global rewrite is implied.

`grist_inspect(action="format_options",documentId,tableId,columnId,widgetId?)`
observes persisted scalar presentation options on Numeric, Int, Date and
DateTime columns under fresh native Owner proof and `doc:read`. It returns
supported `format` keys only, independently of other protected settings;
unsupported existing format values are omitted with `protectedKeys`. Omitted
keys are not inferred defaults. A widget target reports persisted
`source:"column"|"field"|"unknown"` using the shared presentation ownership.

`grist_change_structure(action="patch_format_options")` accepts
`{documentId,tableId,columnId,widgetId?,update}` under native Owner and
`doc.schema:write`. Supply only type-compatible keys: Numeric/Int
`numMode` (currency, decimal, percent, scientific), `numSign` (parens),
`currency` (three uppercase letters), `decimals`, `maxDecimals` (0–20);
null clears a numeric override. Date/DateTime accepts `dateFormat` from the
closed advertised patterns including YYYY and YYYY-MM; DateTime also accepts
`timeFormat` from the closed native presets. Associated date/time custom-format
flags follow the selected pattern. Explicit precision bounds must agree.
Existing local settings are required for widget-specific writes. Omitted
fields, formula metadata, values and unrelated options are preserved. The
shared differential executor verifies the native post-state, with no-op replay
and uncertain effect reporting; it does not claim atomic CAS or rendered output.
Native disposable CSV tests use Grist's formatter, not a local simulator.
Native table and section CSV export fetch the full table before applying
section filters or linking filters. Gia does not expose a model-facing
formatted-value observation over that unbounded channel. Existing bounded
record reads observe native stored/calculated values, not rendered strings.
No browser renderer or local formatting engine is used for runtime qualification.

`grist_inspect(action="field_presentation_source",documentId,tableId,columnId,widgetId)`
observes the persisted common/local owner and whether a bounded ownership
transition is supported, under fresh native Owner proof and `doc:read`.
`grist_change_structure(action="set_field_presentation_source")` uses the same
stable target with `change:{source:"field",confirmExcludeInheritedRules?:true}`
or `change:{source:"column",confirmDiscardLocal:true}`. It requires native
Owner and `doc.schema:write`. On ordinary non-reference fields of
grid/Card/Card List widgets with complete metadata, no display dependencies
and no local rule helpers, separation copies common widget options (empty
options become an explicit empty object). If the common ordered rule/helper
sequence is verified and nonempty, inspection includes `commonRuleCount`
and `separationRequiresExcludeInheritedRules`; separation requires explicit
`confirmExcludeInheritedRules:true` and excludes only common `rulesOptions`
from the copied options. Common rules and their helpers remain unchanged;
the field starts with no local rules. Compose existing local style patches
to create independent rules, never alias helper refs. Remove local rules
through the existing exclusive style operation before returning to common.
Returning to common explicitly discards local options and restores current
common presentation, including its rules. Optional literal `preview:true`
runs the same Owner-gated ownership plan, confirmation and applicable freshness
checks without writing. Returns only
`{documentId,tableId,columnId,widgetId,source,preview:true,pendingChange:boolean}`
where source is the requested owner. No option values, helper references,
native acceptance, persisted effect, rendering or reservation are claimed.
Execution repeats preflight. Already matching supported source is a verified
no-op on execution. Exact preflight and native readback verify the field,
common metadata, verified common rule sequence and stable identity; no atomic
CAS or rendering claim. Native `SetDisplayFormula` can reuse existing display
helpers with matching formulas and auto-remove unused helpers; Gia does not
expose helper-dependent reference ownership transitions without qualified
ownership and preservation. Promotion of arbitrary local options to common
is not exposed: it can affect all inheriting fields and downstream consumers.
Compose supported explicit common option edits and return to common instead.
No implicit activation, promotion, raw helper assignment or unbounded rewrite.

`grist_inspect(action="appearance_options",documentId,tableId,columnId,widgetId?)`
projects persisted base cell and header appearance of ordinary supported
columns, independently of conditional styles and scalar formatting.
`grist_change_structure(action="patch_appearance_options")` accepts the same
target and an explicit `update` of closed native keys: textColor, fillColor,
headerTextColor, headerFillColor (#RRGGBB); fontBold, fontItalic, fontUnderline,
fontStrikethrough and their header-prefixed equivalents (boolean); wrap
(boolean); alignment (left, center, right). Null clears an explicit override.
Omitted keys and unrelated options, including conditional rules, are preserved.
Both actions require fresh native Owner proof and the respective read or
schema-write grant. Local mutations require separate settings; no implicit
activation. Inspection omits protected values and does not infer defaults,
computed CSS, widget-specific applicability or conditional precedence.
Exact native readback and replay use the shared presentation boundary;
persisted options do not establish rendered appearance. The retained
disposable browser regression checks representative actual computed grid CSS,
including conditional precedence and restored inheritance. Grist's current
REST record and metadata interfaces do not provide a bounded computed-CSS
observation for a rendered widget field. No model-facing rendering
qualification, production browser or local CSS simulator is exposed.

`grist_change_structure(action="update_dropdown_condition")` applies or clears
a typed native reference-dropdown predicate on one existing stable Ref/RefList
column, reusing the same closed leaves and Boolean composition supported by configured-column
creation. `condition:null` clears the predicate. The operation validates the
reference operands and reads native column options from the same bounded expanded
schema. It refuses malformed existing native predicates and returns a no-op for
identical requested state. Optional `expected` uses the same closed typed
condition schema, with explicit null for absent persisted predicate and
omission for legacy unguarded behavior. A guarded request requires a public
source column ID and compiles both conditions against the same expanded
native schema, including on replay. The current native condition must
exactly match the compiled expected or desired text/parsed pair (or
absence for null), as compared by the existing differential planner.
Unrepresentable expectations and conflicts refuse before preview or
dispatch; no logical equivalence, inferred defaults or extra native reads.
Before any actual write it rechecks the visible schema
and complete target options, refusing detected stale state. It preserves all
other native `widgetOptions` and verifies the persisted options and unchanged
visible schema (including native identities) after submission. This is detection
and read-back, not an atomic compare-and-set against other writers; reconcile
uncertain effects before retrying. It does not accept arbitrary expressions or
establish Form visibility/ACL rights. Optional literal `preview:true` runs the
same authorized operand compilation, option plan and freshness check when
changed for a public column ID, without dispatch. Returns only
`{documentId,tableId,columnId,preview:true,pendingChange:boolean}`.
No predicate or option values, persisted effect, candidate visibility,
native acceptance or reservation are claimed. Execution repeats preflight.

Prefer `grist_change_structure(action="patch_style_rules", documentId, tableId,
columnId?, widgetId?, patch, preview?, expected?)` for differential native conditional-style
changes. Owner selection matches inspection; a widget field must already use
native separate settings (Gia does not implicitly change its display or
reference settings). Fresh native Owner proof and schema-write capability
are required. The closed patch is one of:
`{kind:"append",conditionFormula,style}`,
`{kind:"update",conditionFormula,style}`,
`{kind:"replace_formula",previousFormula,conditionFormula}`,
`{kind:"move_before",conditionFormula,beforeFormula}` (null moves to end),
or `{kind:"remove",conditionFormula,confirmRemoveRule:true}`.
Style accepts #RRGGBB text/fill colors and boolean fontBold, fontItalic,
fontUnderline and fontStrikethrough. Update merges only explicit attributes.
Optional top-level `expected` is accepted only for an update patch, using
the same closed attribute schema and exactly the selected style keys.
For each of the three native owners the selected persisted attributes
must as a whole equal expected or desired, with both patches validated
even on replay. Conflict refuses before preview or dispatch. Public
target IDs are required; missing attributes are not inferred defaults
and no absent-value assertion is supported. Existing owner, helper,
freshness and preservation checks remain; no additional native reads,
historical identity, rendering or atomic CAS claim. Omission retains
legacy behavior.
Exact existing formula selectors must be unique. At most eight rules with
complete native helper linkage and aligned options are writable; opaque
attributes and untargeted formulas are retained verbatim. Unknown ownership,
unpaired options or ambiguous selected formulas refuse mutation. Formula
changes and deletion require exclusive helper ownership across columns,
sections and fields. Readback verifies the requested owner and paired
sequence; multi-request native effects are not CAS and may be uncertain.
Optional literal `preview:true` on the differential patch uses the same
authorized initial plan, existing helper exclusivity checks and freshness
check when a change is pending, without creating helpers or writing metadata.
It returns only documentId, tableId, optional public columnId/widgetId,
source ("column", "raw_row" or "field"), preview:true and pendingChange.
It cannot attest newly created helper linkage, native acceptance, computed
or rendered effects, reservation or persisted change. Execution repeats
preflight. Omitted preview and existing actions retain their prior contracts;
the latter share the same execution path.

`grist_change_structure(action="style_rules")` creates or replaces one native
column conditional-format rule on a column with zero/one rule. With **multiple**
existing rules, the same closed action only replaces the colors of a **unique
existing exact `conditionFormula`**, preserving each helper formula, order and
all other styles; absent/duplicate formula or incomplete state is refused. The Grist
Python `conditionFormula` uses the existing authorized formula capability,
never an ACL predicate. Native conditional style accepts explicit `#RRGGBB`
colors and a boolean `fontBold`. A bold-only edit preserves both existing
colors. Color edits retain the existing bold setting unless explicitly
changed and keep the existing color replacement semantics. Gia resolves
stable table/column IDs to private native refs, uses Grist `AddEmptyRule` to
construct the formula helper and its owner link, then applies formula plus
`rulesOptions` in one fixed native bundle. Existing nonstyle widget options
are preserved, helpers are never exposed, exact native readback is required,
and identical requests are no-ops. Unrecognized or malformed
native rule metadata refuses mutation. A partial/transport-uncertain creation is not blindly
replayed: the caller must inspect the column state and reconcile before retry.

A separate `grist_change_structure(action="append_style_rule")` accepts the
same one-formula/closed-style input and appends **one** native conditional style
rule, up to eight ordered rules on the column. An identical existing
formula/style is a verified no-op; an existing matching formula with different
colors, malformed native helper, incomplete configuration or uncertain metadata
blocks the append. The adapter uses Grist `AddEmptyRule` and a fixed native
formula/style write, preserves ordered prior helpers, their formulas and styles,
and all nonstyle options, then rereads the full resulting sequence. Lost or
unverified effects must be reconciled rather than replayed. The original
`style_rules` retains its legacy ability to replace a formula only for a
zero/one-rule owner; multiple-rule owners can update colors only by exact
existing formula match. Neither action accepts ACL predicates or raw native actions.

A separate `grist_change_structure(action="replace_style_formula")` updates the
condition of **one unique existing** native column conditional-format rule.
The client supplies the stable table/column IDs, exact `previousFormula` and
bounded `conditionFormula`. Gia resolves the private helper ID from a complete
native snapshot and applies a single fixed helper formula update, without
rewriting owner `widgetOptions` or any other rule, style, order or auxiliary.
An absent/ambiguous previous formula, a formula collision, unconfigured rule
or incomplete native metadata is refused. An identical old/new formula is a
verified no-op. The entire rule sequence and owner options are reread to check
the postcondition. An uncertain write must be reconciled before retrying; this
is not a native atomic compare-and-swap, so concurrent native edits still
require external serialization. Formulas use the already authorized Grist Python
capability, never raw ACL expressions. No MCP tool is added.

`grist_change_structure(action="append_row_style_rule")` appends one
native conditional-format rule to the **raw table section**, rather than to
a column or arbitrary page widget. It accepts only a stable `tableId`, a
bounded Grist conditional `conditionFormula`, and nonempty closed
`#RRGGBB` colors. Native `AddEmptyRule(tableId,null,null)` creates a real
`gristHelper_RowConditionalRule` formula helper linked by
`_grist_Tables.rawViewSectionRef` to `_grist_Views_section.rules`.
Gia preserves other row styles, their order, the raw-section `options` and
all unrelated column or visible widget styles, then verifies both helper
identity and exact persisted state. At most eight row rules are supported.
Identical repeated requests are no-ops; matching formulas with different
colors, incomplete native metadata and ambiguous helpers refuse mutation.
As with column style append, a partial or transport-uncertain native action
requires inspection and reconciliation, never blind replay. Row-style
persistence is not a native rendering/visual acceptance assertion.


`grist_change_structure(action="update_row_style_rule")` updates the style of
**one existing unique formula** on the native raw-table row-style sequence.
The stable `tableId`, exact `conditionFormula` and closed colors are the only
inputs. A complete native metadata read resolves the raw section, ordered
helpers and styles. The action refuses missing/ambiguous formulas, incomplete
styles, foreign helpers and malformed options, and returns a verified no-op
when colors already match. A fixed update of the raw section's `options`
preserves helper identities, formulas, order and all nonstyle options, with
full post-read. This is not an atomic compare-and-swap: external concurrent
writers must be serialized and uncertain effects reconciled, not replayed.
No new MCP tool or widget/publication authority is introduced.


`grist_change_structure(action="remove_column_style_rule")` removes exactly one
uniquely selected native column conditional style from a complete 1–8-rule
owner. It requires stable table/column IDs, exact existing `conditionFormula`,
and `confirmRemoveRule:true`. Gia verifies that the private hidden helper is
exclusively owned by that column and is not referenced by another column,
section or field. Grist receives only a fixed bundled removal of the paired
style option and the native helper `RemoveColumn`; remaining helpers, their
formulas and colors, and all other owner options are re-verified. Missing,
duplicate, shared, malformed or incomplete state refuses deletion. No arbitrary
column deletion, unconditional retry, external CAS or ACL authority is granted.

`grist_change_structure(action="reorder_column_style_rules")` reorders two to eight
existing, fully configured native column conditional styles. The complete
`orderedFormulas` permutation selects unique existing formula helpers. Gia pairs
each helper with its closed colors using the verified row-style ordering planner;
a fixed owner-column native update changes only ordered `rules` and the paired
`widgetOptions.rulesOptions`. Native helpers/formulas and unrelated column
options remain intact. Fresh before/after reads enforce exact preservation;
missing, duplicate, opaque or incomplete rules are refused. Repeating the same
order is a no-op, and unverified writes require reconciliation, not blind replay.
Neither external CAS nor browser-visible precedence is claimed.

`grist_change_structure(action="remove_row_style_rule")` deletes exactly
one fully configured native raw-table conditional row-style rule among one to
eight unique rules. Only the stable table ID, an exact existing predicate and
`confirmRemoveRule:true` enter the request. Complete native metadata must prove
the selected helper belongs exclusively to the table's raw view section, and
no other column, field or section references it. Gia writes the surviving paired
style colors and the fixed native helper `RemoveColumn` in one bounded action
bundle, then verifies surviving ordered refs, formulas, colors, unrelated section
options and physical removal of the selected helper. Missing, duplicate, shared,
opaque or truncated owners fail closed. Removing the final rule preserves all
unrelated options and leaves an empty style sequence. A repeated removal
does not delete another rule. Effects without complete postconditions are
uncertain and must be inspected before retry; this is not a native CAS, broad
column-deletion API or browser-rendering proof. The ten-tool interface remains.

`grist_change_structure(action="reorder_row_style_rules")` reorders two to eight
**existing, fully configured raw-table row conditional styles**. The caller supplies
the stable `tableId` and `orderedFormulas` containing every existing unique
predicate exactly once in desired priority order. Gia resolves native helper IDs
from a complete snapshot and atomically writes only the raw section's ordered
`rules` references with the correspondingly reordered `rulesOptions` colors.
No helper is created, deleted or modified. Unrecognized, duplicate, incomplete
or missing rules, protected options and changed pre-write state are refused.
Readback verifies the exact reordered formula/style pairs and all other
section options; replay is a no-op. A native write without a confirmed readback
is uncertain and must be reconciled, not blindly retried. This is not a CAS
against external concurrent writers or proof of browser rendering.

`grist_change_structure(action="replace_row_style_formula")` replaces exactly
one unique existing **raw-table row** conditional-format formula, selected by
stable `tableId` and exact `previousFormula`, with a bounded nonempty
`conditionFormula`. It resolves the native raw section and formula helper
using a complete verified metadata snapshot, refusing absent/duplicate
predicates, collisions with sibling rules, malformed helpers and incomplete
styles. One fixed native helper-only formula update preserves all raw-section
options, rule colors, helper identities, ordered siblings and unrelated widget
styles. An identical replacement is an idempotent no-op. Before/after reads
verify persisted semantics; concurrent writers still require serialization,
and an uncertain write must be reconciled before replay. Native metadata
persistence is not proof of browser rendering.

An operator-approved `grist_change_ui(action="install_trusted_widget")` selects
one registered HTTPS widget on a blank native Custom section. The deployment
registry `GIA_TRUSTED_CUSTOM_WIDGETS_JSON` accepts up to 12 entries with
`{key,name,widgetId,url}`. Widgets may share a domain and use permanent URLs
with maintained code. Frame URLs use a hostname distinct from Grist and omit
credentials, queries and fragments. The caller sends a `trustedKey` and
`confirmExternalWidget:true`. Native Owner and `doc.schema:write` are required.
Gia verifies the saved identity and initial `access:none`, preserves unrelated
options and refuses occupied sections. Repeating the completed selection is a
no-op. An uncertain write requires reconciliation.

Use `directUrl:true` to select the registered frame URL directly and leave both
native catalog ID fields empty. Grist then loads that configured URL without
catalog substitution. Gia verifies the URL privately and returns the registered
key. Approved direct widgets accept bounded literal option changes and reset
with native Owner proof. Catalog selection uses Grist’s native widget ID.
Catalog widget IDs may include one native named variant suffix such as `#map`.
This suffix is part of the widget ID. Approved frame URLs still forbid fragments.

A separate `grist_change_ui(action="update_trusted_widget_revision")` replaces
one explicitly revision-labeled selection with another approved labeled
selection **of the same widget and asset at the same origin and selection mode**. The optional registry field `revision` labels each asset URL for that operation. The model supplies
`previousTrustedKey`, `trustedKey`, stable page/widget IDs and
`confirmExternalWidget:true`; no URL or code enters the call. Native Owner
and `doc.schema:write` remain mandatory. The persisted widget must exactly
match its approved source definition and have `access:none`, no column
mappings, no widget-owned options, and no active rendering. Gia preserves all
unrelated section options, verifies the full resulting metadata and treats
repeated completed upgrades as no-ops. Configured/data-bearing widgets are
refused: operators must explicitly deactivate and clear their settings before
an approved revision update. This does not prove the remote code is safe,
nor provide an external compare-and-set or a blind retry guarantee.

`grist_change_ui(action="configure_trusted_widget_references")` writes one
managed option of an already installed widget matching the approved selection in native URL mode with `access:none`. It requires native Owner proof, `doc.schema:write`
and `confirmExternalWidget:true`. The deployment entry may declare
`referenceOption:{key,version,tableSlots,columnSlots,defaults?}`. The
`columnSlots` map assigns each column slot to its expected table slot.
Optional `defaults` contains a bounded tree of inert operator-supplied
settings. The caller supplies exactly `tables:{slot:stableTableId}` and
`columns:{slot:stableColumnId}`; URLs, settings and numeric native refs
are absent from the request. Gia resolves references within this document
and writes the configured key in native widget-owned options with
`{version,tables,bindings,...defaults}`. The saved tables contain numeric
table refs and each binding contains `tableRef` and `columnRef`. Gia keeps
these refs private, verifies the resolved identities and preserves other
options and access. Identical requests are no-ops and uncertain writes
require reconciliation. The saved selection is metadata evidence. Grist's
browser resolves its catalog and frame URL separately. Effective rendering,
remote code behavior and any later grant of access require their own qualification.

To use an approved custom widget as a direct linking source, the operator adds
`allowSelectBy:true` to its approved `directUrl:true` entry after verifying that the widget
declares Grist's linking support. The caller makes a standalone
`update_widget` with `selectBy:{sourceWidgetId,trustedSourceKey}`. Gia requires
fresh native Owner, the exact approved active source on the same page and
table, and normally an acyclic graph. To admit a reciprocal direct cursor
pair, the operator must additionally set `allowReciprocalCursor:true` on the
exact entry, after auditing that the widget uses cursor linking only and
never activates a dynamic selected-row filter under any permitted settings.
This flag requires both `directUrl:true` and `allowSelectBy:true`. Create the
ordinary native-to-Custom edge first, then close the pair with the explicit
trusted source key. Only one Custom and one ordinary native grid/Card/Card
List/Form on the same verified non-summary table, with complete zero-column
metadata, are accepted. Replaying either edge is a no-op and requires the
active exact approved Custom selection and fresh Owner proof. Clear a
reciprocal link before changing a trusted widget revision.
Granting widget data access remains a separate operation under the registered widget policy. Native
metadata verification does not qualify remote cursor behavior or enforce
the operator's code audit in the browser.

`grist_change_ui(action="publish_form")` publishes one existing native Form widget and its
page-linked native share through a private fixed Grist action bundle. The request must
include `confirmPublic:true`, a `doc.schema:write` grant and fresh native
Grist document Owner proof. The operation accepts only the two native boolean
`shareOptions` flags (`form:true,publish:true`). A page without a share gains
a new native share and page reference atomically using Grist's internal native
actions and a server-generated unpredictable private link identifier. An
existing share is reused only when already published, unambiguous and not
reused by other pages; other existing share states are protected. All
relevant native records are reread and checked; layout/widget options and
document ACLs remain untouched. A repeated call is a no-op. Link identifiers
are never exposed to the model. Native persisted publication and page linkage
do not prove anonymous browsing or submission; those require separate
native acceptance checks.

`grist_change_ui(action="unpublish_form")` disables the native publication
flags of one previously published Form section. Exact existing page/widget IDs
and `confirmUnpublish:true` are required, together with `doc.schema:write`
and fresh upstream Grist document Owner authority. A uniquely verified native
published page share is required. One fixed native section update changes only
`shareOptions` to `{form:true,publish:false}`; it preserves page/share
metadata, Form layout and options, and unrelated native permissions. Before/after
reads verify this intention; a repeat is a no-op, and uncertain writes must be
reconciled, never blindly retried. Existing public home-database Share.keys
are **not** deleted or attested revoked. Disabling the section does not qualify
effective anonymous access revocation; that is a separate native boundary.

Plain Form instructional text supports ordinary spaced punctuation such as
`Stage : informations`, while URLs, scheme-prefixed strings and link-bearing
Markdown remain protected to prevent accidental capability disclosure.

`grist_change_ui(action="update_form_layout")` configures one existing
native Form section with a bounded tree of typed paragraphs, field groups and a
final submit element. All field references are supplied as stable column IDs and
resolved to existing native section-field IDs server-side. The action is
idempotent for an identical native layout. Omitted submission settings are
retained. The action refuses opaque/malformed existing layout properties
(including unverified redirect URLs) and re-reads the persisted layout and stable field
bindings. It does not add fields to native sections, create share links, publish,
execute submissions or assert rendered behavior. To place a column not already
present as a native section field, configure the widget fields separately first.
Optional literal `preview:true` uses the same authorized native resolution,
including explicit link confirmation, Owner, published share lookup and
existing link freshness check when applicable, and identical layout comparison.
Returns only `{documentId,pageId,widgetId,preview:true,pendingChange}`.
No native layout write, publication, share key, URL, layout payload,
submission, rendering, reservation or native write acceptance is exposed.

A layout may contain one `{type:"form_link",label,targetPageId,targetWidgetId}`
at the root or within a section. Optional `prefix` adds 1–160 characters of plain
instructional prose starting with a letter before the link label (no Markdown
control syntax or URL-like text); the whole generated paragraph remains limited to 300 characters. The request requires `confirmPublicLink:true`
and native Grist Owner access. Both IDs must resolve to another already
published Form in the same document. Gia verifies the native page-share
binding, resolves the separate public key with fixed Grist socket calls on
the configured origin, and checks the exact public Form endpoint without
credentials before writing the link. The caller supplies no URL or key.
Re-read confirms the target and persisted layout. The key is never returned
through MCP. An earlier protected link can be retained or edited only after
its target is resolved to that same verified key. Native anonymous submissions
are tested in disposable Grist qualification, never sent by the runtime.
Worker routes on another origin and unresolved organization paths fail closed.

`layout.successRedirect:{targetPageId,targetWidgetId}` with `confirmPublicLink:true`
uses the same verified published Form resolution and fresh native Owner gate.
Grist sanitizes success redirects as absolute HTTP(S) URLs, so Gia constructs the
absolute URL from its configured origin and verified public path, never caller URL
text. A simultaneous paragraph link must use that same target. A pre-existing
redirect may be replayed only when it exactly matches this verified URL; opaque
or differently targeted redirects are protected. Neither the URL nor the share
key is returned by Gia. Persisted redirect metadata is not proof of browser
navigation after submission.

`grist_change_ui(action="update_form_field_options")` targets one
existing native Form section field by page/widget and stable column ID. It
updates a nonempty subset of `question` (string or null to clear),
`required`, and `acceptFromUrl`, preserving all unrelated native field
widget options and column defaults. It requires a complete UI/field snapshot,
validates the exact section-field reference and verifies all persisted
field options after the write. An identical request returns no change. This
does not create fields, render/publish forms or grant access.
Optional literal `preview:true` requires a public stable column ID, uses the
same schema-write grant, verified Form field identity and shared initial
Form options plan as execution, and returns only
`{documentId,pageId,widgetId,columnId,preview:true,pendingChange}`.
It never dispatches, exposes private field refs or option values, or
qualifies rendering, submission, access, reservation or native acceptance.

`grist_change_ui(action="update_widget", update:{customWidgetSettings:{optionsPatch}})`
can patch 1–24 inert literal options of an **already identified** native custom
widget. Only the supplied nested `customView.widgetOptions` keys change;
unrelated keys, widget identity, URL, access and mappings are preserved and
re-read. Values are bounded strings, numbers, booleans, string/number lists
or null. URLs, executable markup, secret-bearing keys, arbitrary objects and
prototype keys are rejected. This neither installs a widget nor establishes
publisher provenance, version pinning, or safe remote widget execution.

`grist_change_ui(action="update_widget", update:{customWidgetSettings:{resetWidgetOptions:true}})`
explicitly clears all widget-owned options to native `null` on an already
identified Custom section. The persisted widget access must already be `none`;
active `read table`/`full` widgets must be deactivated in a separate verified
operation. A fresh native document Owner proof and the existing schema grant
are required, because the reset deliberately discards previously configured
options. A reset cannot be combined with `optionsPatch` or data-access
escalation. Widget identity, approved external URL, mapping, other Custom
settings and all outer section options are preserved and checked on native
readback. Repeating a completed reset preserves the same state; uncertain
writes require inspection before retry. This does not remove the remote
widget, certify its code or grant any remote data access.

`grist_change_ui(action="update_widget", update:{customWidgetSettings:{access}})`
accepts the native levels `none`, `read table`, and `full`. Both data-bearing
levels require `doc.schema:write` and fresh native Grist document Owner proof.
An exact registered `directUrl:true` selection carries standing approval for
either level. This mode also works for widgets distributed by a catalog.
Native catalog selections and other selections use the existing
`confirmDataAccess:true` path, since Grist can substitute a cached catalog URL. A request relying on the registry
re-reads the widget immediately before the write. Reducing access to `none`
and schema-scoped inert settings changes use their existing authorization.

Grist runs the configured widget in the browser with the current Grist user’s
authority. Registry approval covers evolving code served through the approved
deployment. Persisted selection and grant verification describe metadata.
Browser behavior and remote code integrity require separate evidence.

### Individual document sharing (Owner-only)

`grist_change_structure(action="grant_document_user")` adds only one explicit
`email` as a `viewers` or `editors` member through native
`PATCH /api/docs/:docId/access` with `delta.users[email]`. The operation
requires Gia `doc.schema:write` and fresh native Grist Owner authority.
The recipient must be an **existing org member** already identified by a
stable positive Grist user ID in the Owner-visible native document access
snapshot, with no existing direct or inherited document role. An unknown
address is refused before mutation because Grist's native delta otherwise
creates a home-db account. A current direct grant of exactly the same role
is a no-op; an existing different or inherited grant is protected and
refused. No removal, public
access, owner creation, inherited role ceiling change, wildcard or bulk
grant is supported. The full native access list stays server-side; output
confirms only the target role and native persistence. Native API grant
verification is not evidence that all document ACLs were enforced or that
an invitation email was delivered. An uncertain or unverified mutation must
not be blindly retried. Publication is explicitly outside this operation.


A separately confirmed `grist_change_structure(action="revoke_document_user")`
removes **one existing direct** Grist document `viewers` or `editors` grant.
The client supplies an exact individual normalized email, the
`expectedRole` and `confirmRevocation:true`. Gia requires
`doc.schema:write` and fresh native document Owner authority. It refuses
public pseudo-users, unknown or ambiguous identities, inherited access,
other direct roles (including owners), or unexpected current roles.
Native `PermissionDelta.users[email]=null` removes direct document access,
not the Grist account, a workspace grant or any inherited permission.
The complete native access snapshot is checked before and after; unrelated
recipients and inherited-role ceiling must remain unchanged. A target
remaining visible with null direct access, or disappearing from the
document membership list, is consistent with native revocation. An
already-absent direct grant on a still-visible known user is a no-op.
Effects that cannot be read back are uncertain and must not be replayed
blindly. This is not a general user-management API, nor a proof of
end-to-end authenticated access enforcement.

A separately confirmed `grist_change_structure(action="change_document_user_role")`
changes only an **existing direct** document viewer/editor grant to the other
role. The caller supplies a normalized individual email, `expectedRole`, the
distinct desired `role`, and `confirmRoleChange:true`. Local
`doc.schema:write` plus a fresh native Owner proof are mandatory. A complete
native access snapshot must identify the existing target by positive user ID,
with neither inherited access nor a protected direct role. Gia sends only
`PermissionDelta.users[email]=role`, never a whole-list write or a new
identity. A previously completed transition is a no-op when the target already
has the desired direct role. After the write Gia verifies the same target ID,
desired role, unchanged membership/inherited state and identical unrelated
recipients and inherited-role ceiling. Failed or ambiguous effects are
uncertain and not blindly retryable; non-CAS native sharing changes must
be serialized and reconciled. No native authorization decision or invitation
delivery is certified by this persisted write.

All three individual sharing operations verify **persisted** access only.
Native Grist can continue to use an earlier effective document role after
a confirmed change, including allowing reads or writes after revocation or
downgrade. Grist Community 1.7.16–1.7.20 uses a nominal 5000 ms document
authorization cache, distinct from its invalidated permission-list cache.
The disposable application qualification on 1.7.19 records immediate
authorization outcomes separately and checks restrictions after a fixture-only
6 s interval. This is sampled native behavior, not an upper bound, an
instantaneous revocation guarantee, or a proof across workers, sessions or
deployments. Gia does not wait for, invalidate or bypass native authorization
caches; clients must not treat persisted verification as proof that effective
access has changed or retry uncertain mutations to accelerate propagation.

One invocation represents one bounded semantic intention. Manager-style tools use a closed `action` discriminator; they do not accept an arbitrary operation list or a generic Grist `/apply` payload.

For incoming direct persisted column references, use
`grist_inspect(action="column_dependencies", documentId, tableId, columnId)`.
Requires `doc:read`, fresh native Owner proof and an existing visible ordinary
column. Returns independent `referenceDisplay`, `reciprocalReference`,
`triggerRecalculation`, and `summaryGrouping` objects with up to 100 public
referencing identities each and explicit `incomplete`/`truncated` flags.
Common visible-column references use native `visibleCol`; reciprocal evidence
uses the supported mutually verified stored-reference subset; trigger evidence
uses supported explicit public same-table native `recalcDeps`; summary evidence
uses verified source/grouping provenance including hidden native grouping metadata.
Observed contradictory display pointers, one-sided or conflicting reciprocal
pointers, and unsupported trigger policies mark the relevant domain incomplete
without suppressing independently verified references. An unavailable grouping
observation does not suppress other domains. Only public
stable IDs are returned, never native internal refs, formulas or cells.
Empty results are scoped to observed supported metadata, not proof of no other
dependents. The result is neither atomic nor a complete dependency graph and
never predicts the effect or safety of a rename/deletion.

`grist_inspect(action="column_dependency_set",documentId,targets)` accepts
2–8 distinct explicit public `{tableId,columnId}` targets in ordinary visible
tables of the same document. It shares the same Owner-gated metadata
acquisition and existing per-target projections, returning
`{documentId,observations:[{tableId,columnId,...domains}]}` in request order.
Each observation has the same domains and independent bounds and flags as the
single-target action. An absent, unsupported or ambiguous target refuses the
whole request; unavailable independent metadata domains retain existing
incompleteness semantics. The acquisition comprises several native reads,
not an atomic snapshot. No new graph, cache, raw metadata, ACL-policy
qualification or predicted mutation effect is introduced. The single-target
contract remains unchanged.

The same action also returns seven independent bounded incoming native navigable
widget domains: `widgetField`, `widgetSort`, `widgetFilter`, `widgetSelectBy`,
`chartRole`, `calendarRole`, and `customWidgetMapping`. Each has up to 100
references and explicit incomplete/truncated flags. Widget identities contain
`pageId`, `widgetId`, and public `tableId`. Native field/filter pointers remain
evidence even when presentation or predicate configuration is protected;
a field pointer is not a displayed Form question. Sort references use the
supported native sort projection; malformed storage does not prove absence.
A select-by reference identifies the owning target widget, an
`endpoint: "source" | "target"`, and the verified `sourceWidgetId` when known.
The source endpoint is resolved against its own source table; an unknown opposite
endpoint is not a fabricated association. Direct cursor links with zero column
refs create no column dependency. Supported chart role names are x/series/split/label;
calendar roles are title/startDate/endDate/allDay/type, including independently
resolved roles when another required role is missing. Custom mappings expose
widget identity only, not mapping names, URLs or options. Chart roles require
complete ordered field evidence, independently of native field identity.
Missing or saturated optional field/filter reads mark their respective domains
incomplete; known unrelated roles and the four schema domains remain observable.
Ambiguous navigable page/widget identity marks UI evidence incomplete. Only
persisted observed references, not effective rendering, filtering, custom-code
dependencies or mutation effects, are claimed. No raw native refs, filter values,
titles, or private configuration are returned. The strict mutation snapshot
remains unchanged. The independent `fieldReferenceDisplay` domain shares the
common persisted `visibleCol` identity matcher for independently configured
navigable widget fields. Public owner page/widget/table/column identities are
reported only for a matching reference type and target column ref. Empty or
null field options inherit common settings and do not duplicate common
references. Unknown source, ambiguous owners and invalid target pointers mark
the domain incomplete. Missing, saturated or unassignable owner inventories
cannot establish a unique field owner; this domain refuses such subsets
without erasing other domains. The existing independent 100-reference cap
applies. No private field/helper refs, option values, display-helper formula
verification, rendering or effective access claim. Effective formula reads,
arbitrary custom-code/options dependencies and ACLs remain outside this
projection; compose existing specialized observations separately.

The independent `dropdownPredicate` domain observes incoming **common column**
Ref/RefList dropdown operands using the same redacted persisted AST projection
as expanded schema inspection. It returns up to 100 public owning table/column
IDs, operand role (`rec` or `choice`), and text/AST agreement
(`canonical_match`, `canonical_mismatch`, `opaque` or `malformed`), with
`basis:"persisted_ast"` and incomplete/truncated flags. Operand identity is
resolved against the owner or referenced table, not by equal column names.
An unknown subtree does not erase independently resolved operands. Missing or
unreadable options, missing/malformed AST, unresolved operands and non-matching
or opaque text/AST mark the domain incomplete; they do not prove absence.
Literal values, text, ASTs and private owners are never returned by this action.
The separate `fieldDropdownPredicate` domain uses the same operand projection,
bounds and basis for independent navigable widget field options. Its owning
identity additionally contains `pageId` and `widgetId`; a native empty field
options string inherits the common column definition and is not reported again.
An explicit local empty object contains no predicate. Missing, malformed or
ambiguous field ownership/options and unavailable or saturated field metadata
mark the local domain incomplete without suppressing independent common
evidence. Duplicate field owners are not resolved by guessing a field identity.
Raw-table sections, arbitrary Python, effective candidate visibility and ACL
enforcement remain outside this observation.

The separate `formulaLexical` domain is **advisory**, with
`basis:"advisory_lexical"` and `completeNativeDependencies:false`. It reuses the
existing formula tokenizer to find visible ordinary calculated and trigger
columns with exact same-table `$Column` tokens or one-hop
`$Ref.Field` / `$RefList.Field` tokens resolved against public stable schema
IDs. Each reference contains the owner table/column, formula kind and role
(`same_table` or `one_hop`, the latter with `viaColumnId`). No formula text,
private helper ID, literal or typo suggestion is returned. The existing
tokenizer skips recognized quoted regions and comments, without interpreting
formatted strings or general Python syntax. Deeper chains, lookup-call
dependencies, summary formulas and hidden style/display helpers are outside
this lexical subset. The scan is bounded to 4096 UTF-16 code units per formula,
1,000,000 across formulas, the existing tokenizer bounds and 100 output
references. Skipped malformed/protected formulas, unresolved lexical identities
and exhausted scan/token budgets mark the domain incomplete; scan/token or
output caps mark it truncated. Even an empty result without those flags never
proves absence of a native dependency or safe mutation.

The independent `columnStyleLexical` domain reuses this advisory matcher and
the existing native style-helper verification for common visible ordinary
column owners. Each reference contains public owner table/column IDs, the
observed zero-based `ruleIndex` and the same lexical role (including
`viaColumnId` for one hop). A rule position is observation-local, not a
durable mutation selector. A verified helper formula can supply a lexical
hint even when the paired style is opaque. Missing, ambiguous or saturated
native column metadata, invalid helpers or unsupported style slots mark
the domain incomplete. The same 20 inspected rule slots per owner, formula
and independent aggregate scan limits and 100-output cap apply; no private
helper identity, formula, style or literal is returned. The independent
`rawRowStyleLexical` domain uses the same advisory matcher, helper validation
and bounds for ordinary raw-row owners. Native table identity and its unique
`rawViewSectionRef` must resolve to the matching raw section (parent zero),
never a navigable widget. The public owner is the table, with zero-based
`ruleIndex` and lexical role; no raw section or helper ID is emitted.
Unavailable, ambiguous or saturated table, column or section inventories
mark this domain incomplete independently of common styles and navigable UI.
The independent `fieldStyleLexical` domain covers separate styles of
navigable ordinary widget fields. The same verified public field ownership
used for local dropdown inspection and strict native column/helper inventory
establishes owner table/column, page and widget IDs plus the zero-based rule
index and lexical role. Inherited common styles (empty or null field options)
are not duplicated; unexpected local rule pointers on inherited fields mark
the domain incomplete. Unknown sources, competing field owners or missing,
ambiguous or saturated metadata are incomplete. An unavailable, malformed
or saturated native UI identity/field inventory, or a field with an unresolved
parent/column endpoint that could compete for an owner, suppresses local style
references. Fully identified competing pairs are excluded without discarding
unrelated verified owners. A protected style or helper alone does not erase
other verified formula slots. Other domains remain independent. No rendering,
native dependency completeness or mutation effect is claimed.

For ordinary column calculations, use
`grist_inspect(action="column_formula", documentId, tableId, columnId, includeDependencies?, recordIds?)`.
Fresh native Owner proof and `doc:read` are required. The selected ID must be
an ordinary visible column; private helpers, metadata and row IDs are not
selectors. A complete bounded native column snapshot yields `formulaKind`
(`calculated|trigger|data|unknown`), bounded formula text and `status`
(`observed|incomplete|protected`). Trigger `recalculation` observes
native `default|never|manual_updates` settings and persisted same-table stable
`dependencyColumnIds` when their identities are unambiguous. Unknown or
unresolvable metadata is incomplete; private numeric refs are not returned.
These are stored settings, not an assertion about active dependencies or
event execution. Optional `includeDependencies:true` uses the existing
advisory lexical inspector against the visible same-table schema; cross-table
dereferences may be incomplete. Optional `recordIds` (1–8 distinct positive
IDs within the configured cap) requests a native typed REST observation of
the selected ordinary formula column, using the current credential and the
same classifier as style rules. The result uses one ordered classification
per returned row, no raw value or error details. Unsupported formula state
or ordinary data gives `unsupported`; unknown results, unexpected records
or metadata drift give `unknown`, native HTTP 403 gives `http_403`.
`triggerEventQualified:false` distinguishes a currently observed
result from proof of the event that caused it. Compose separately authorized
record operations and observations on a disposable document for event tests;
the ordinary bounded record query remains available for exact readable values.
This is not a dependency-graph or arbitrary formula-evaluation endpoint.
Grist's dynamic graph is internal to the engine; no supported bounded native
graph observation is exposed here. Native Calculate processes dirty cells
document-wide, not a requested formula or trigger event. Gia does not expose
forced recalculation via document-wide actions, ownership conversion, a
legacy AI-assistance evaluation channel or a local simulator. Use native
record operations with separately authorized test inputs for event qualification.

The additive `grist_inspect(action="column_formulas", documentId, tableId,
columnIds, includeDependencies?, recordIds?)` generalizes the same
Owner-gated observation to 1–8 distinct explicit public column IDs in a
single complete native schema snapshot. All selected IDs must be present
in that visible schema. The result contains `documentId, tableId, columns`
with the same per-column structural observations in request order. When
recordIds are provided, one shared native typed row read and one schema
recheck qualify the eligible observed calculated/trigger columns;
`calculation.columnIds` is the ordered subset represented by each row's
results array. Data, protected and incomplete columns remain in columns
but are excluded from calculation; an empty eligible subset yields
unsupported with no row read. Shared status and row identities have the
same semantics as the single-column observation, which retains its exact
legacy result shape. No raw cell values, trigger-event proof or transaction
snapshot is implied.

The same `column_formulas` action optionally accepts
`expectations:[{recordId,columnId,expected}]`: 1–64 distinct explicitly selected
cell pairs, each within the provided columnIds and required recordIds. Expected
values are exact JSON strings (at most 4096 UTF-16 code units), finite numbers
(excluding negative zero), booleans or null, or explicit bounded native typed
values: `["d",epochSeconds]`, `["D",epochSeconds,timezone]`,
`["L",...labels]`, `["R",tableId,rowId]` or `["r",tableId,[...rowIds]]`.
These share the record reconciliation bounds and validators:
finite canonical seconds from -62135596800 inclusive to 253402300800 exclusive,
exact native timezone string (at most 128 characters, same supported syntax),
0–64 distinct nonempty ordered labels of at most 120 characters each,
and public reference destination names with safe positive integer row IDs
(zero for an empty R) or 0–64 distinct ordered positive safe integer row IDs.
When calculation.status is
observed, calculation.expectations gives the request-ordered pairs and
`result:"match"|"mismatch"|"not_qualified"` using the same single typed native
read and metadata recheck. Only an eligible calculated or trigger cell with
an explicit comparable native scalar or null can match or mismatch for a
scalar expectation. A structured expectation compares only a valid native
value with the same explicit tag (d, D, L, R or r), using exact ordered
equality including timezone, labels, destination name and row IDs. Different tags, scalars and unsupported
structured values are not qualified for that expectation; scalar requests
retain their prior behavior. List evidence is only the native ordered text
list value, not a declaration of column type or choice-domain membership.
Reference evidence concerns only the observed typed cell encoding, not
destination existence, stable native destination incarnation, reciprocal
effects, or traversal. Other structured tags are not accepted or decoded. Absent
rows/fields, data/protected/incomplete columns, errors, censored or other
unsupported native values yield not_qualified. No coercion, tolerance,
expected or observed values in the assertion output, additional native reads,
writes, or event proof. Unknown/unsupported/refused overall observations do
not emit assertions; omitted expectations preserve the prior result shape.

For reconstructing conditional formatting, use
`grist_inspect(action="style_rules", documentId, tableId, columnId?, widgetId?, includeDependencies?, recordIds?)`.
A stable column ID selects its native column styles; omitting both selectors
selects native raw-table row styles. A widget ID together with a stable column
ID selects the unique native section field, with its own persisted rule
sequence and `source:"column"|"field"|"unknown"`. Empty persisted field
options select common column options; in that case `inherited` contains the
column observation separately. This does not observe a transient client
column transform. Fresh native Owner proof and `doc:read` are required.
The ordered projection contains bounded ordinary Grist Python formulas and
recognized style attributes, never private native refs or unrelated options.
Inspection is independent of mutation support: opaque or incomplete individual
rules retain their position and recognizable parts with `status:"protected"`.
Unknown whole-list structure or incomplete paired state yields
`persistedStyleVerified:false` and `status:"incomplete"`; at most twenty
entries are projected, with total count and truncation indicated when relevant.
Missing required owner metadata or ambiguous/truncated metadata snapshots
fail closed. `includeDependencies:true` adds advisory lexical reference
analysis through the existing formula inspector, not a complete native
dependency graph or a Python evaluator. Optional `recordIds` (1–8 distinct
positive IDs within the deployment cap) additionally observes native typed
REST results for the selected rule helper columns, using the same Owner
credential and a bounded row filter. For field targets this selects the
persisted effective source (common column or local field). The
`calculation` object records channel, credential context, source, requested
IDs and status. Each returned row has ordered classifications
`true|false|null|error|censored|non_boolean|unknown`; absent records are
`not_returned`. No cell values, error details or helper identifiers are
returned. Unreadable state, unexpected records or metadata drift yields
unknown/unsupported, and HTTP 403 is distinguished. This observes native
calculation values, not a simulator, truthiness conversion, applied style
combination or rendered appearance. No visual qualification or new mutation
authority is implied.

`grist_inspect(action="style_rule_set",documentId,tableId,targets,includeDependencies?,recordIds?)`
accepts 2–8 distinct explicit owners on one ordinary public table, each
`{columnId?,widgetId?}` with the same scope semantics; `{}` selects raw-row
rules, widgetId requires a public columnId. It shares the same Owner/read
authorization and one acquisition of the required native metadata. Returns
`{documentId,tableId,observations:[...]}` in request order, where each
observation retains its public selectors, scope and existing structural
projection. Optional 1–8 distinct record IDs share one typed row read and
metadata recheck; each observation has its existing ordered calculation
classification and effective persisted source. No eligible helpers means no
row read. Missing/ambiguous targets or unavailable required metadata refuse
the request. Shared metadata drift or invalid native rows invalidate all
eligible calculations, not the structural observations or independent
no_rules/unsupported statuses. No raw cells, helper identities, rendering,
evaluation or atomic snapshot claim. Legacy single-owner results are unchanged.

Expanded column discovery (`grist_discover(columns)` and
`grist_discover(tables, expandColumns=true)`) reports
`conditionalStyleRules: {status: "protected" | "incomplete"}` for
a nonempty or malformed native conditional-style rule reference list.
`protected` means a bounded, structurally valid native list is present, not
that its formulas, styles or behavior can be reconstructed; `incomplete`
means the native list is malformed or over budget. Empty native lists produce
no signal, and absence of the native field is **not** proof that no styles
exist. This additive diagnostic exposes no helper IDs or rule formulas and
does not grant a conditional-style write operation.

Column discovery independently reports `conditionalStyleOptions:
{status:"protected"|"incomplete"}` when a nonempty native
`widgetOptions.rulesOptions` style array is present, or when its
metadata is malformed or exceeds a bound. A bounded array of objects
is `protected`: styles, colors, formula helpers and option values are
never reconstructed by this new diagnostic. Empty arrays produce no
signal; missing metadata does not prove absence of style behavior.
The separate native `fields.rules` diagnostic remains authoritative
only for its own private helper-reference presence. Neither signal
qualifies rendered styles nor grants style mutations. Existing raw
`widgetOptions` remains MCP compatibility output and is *not*
redacted by this additive diagnostic.

## Versioning rule

Increment the MCP contract major version when a model-facing change is incompatible, including removal/rename of a tool or action, incompatible input/output schema changes, or a materially changed semantic/safety meaning.

Compatible clarifications, descriptions, implementation fixes and additional result detail that existing clients may safely ignore do not require a major contract increment. New capabilities should first be justified by the roadmap; versioning is not permission to grow the surface speculatively.

Gia package/runtime version **0.14.0** implements MCP contract major **3**.

Column discovery additionally reports `dropdownCondition: {status:"protected"|"incomplete"}`
for a valid opaque native dropdown predicate or malformed/oversized column
widget options. The condition expression and raw parsed native representation are not
duplicated in this diagnostic. When persisted parsed text is available, the
diagnostic includes a bounded redacted `nativePredicate` structural projection;
literal values, unknown identifiers and comments are not disclosed. Known
`rec` and `choice` field identifiers are projected only from expanded public
schema context. In expanded discovery, `nativeDependencies` lists distinct
schema-resolved direct references (`role`, `tableId`, `columnId`, including the
native row identifier `id`) with `basis:"persisted_ast"`. This is a bounded,
possibly partial inventory of references observed in the stored AST, not a
claim that the expression matches the AST, that all dependencies are known,
or that the predicate is valid or effective. Unknown or malformed trees are
not evidence of validity or behavior. For Ref/RefList predicates with a stored
parsed string, `textAstAgreement` compares only Gia's bounded canonical emitted
syntax against the native AST: `canonical_match`, `canonical_mismatch`, `opaque`
(noncanonical/unsupported syntax), or `malformed` (unreadable AST metadata).
A canonical mismatch is a stored-representation disagreement, not a proof of
native predicate validity or behavior. This check is not a Python parser and
never evaluates the predicate or returns values. Missing metadata is not proof of absence. A persisted condition does **not** guarantee filtering in a native
Form, and it is never an authorization boundary. The supported-version native
Form behavioral limitation is recorded in #295; this read-only diagnostic
does not qualify Form display or submission.

Column discovery also projects `formColumnOptions` when a native column stores
at least one of `question`, `formRequired` or `formAcceptFromUrl` in its
persisted `widgetOptions`. It reports the normalized `question`, `required`
and `acceptFromUrl` fields independently of Form widget existence.
A link-bearing or oversized question is replaced with `{protected:true}`.
`status:"supported"` means these present option values have supported types
and no other option keys were found; `protected` indicates omitted question
text or additional native options, and `incomplete` means malformed or
oversized native options or invalid Form option values. Other section/field
options may still override column values. Absence of this projection is not a
complete Form-state guarantee. This additive preview does not change the
existing MCP raw `widgetOptions` compatibility output, whose removal or
redaction requires a separate compatibility decision. It does not qualify
native Form publication, filtering, submission or access control.

## Widget detail

For native grid widgets with expanded schema, `grist_inspect(action="page_widgets")`
returns bounded `referenceDropdowns: {status, fields}` for visible Ref/RefList
columns. Each entry contains the stable `columnId`, `columnPredicate` status
(absent, protected or incomplete), and `fieldOptionsSource` (column, field or
unknown). A nonempty valid field options object, including an explicit empty
object, replaces the column options; an explicitly empty field string inherits
column options. An override has its own `fieldPredicate` status. Missing or
malformed metadata and exhausted bounds mark the inventory incomplete, not
absent. The inventory is limited to 20 grids and 400 visible fields per page;
no raw options, predicate values or private field IDs are returned. This is
persisted configuration provenance, not native candidate visibility or transient
column transformation state; it does not qualify Forms or authorize writes.
Gia does not expose a model-facing native grid candidate observation. The
disposable native regressions exercise actual Ref/RefList menus, but native REST
row visibility and Form reference values are not grid menu membership. A missing
menu item does not establish predicate rejection (blank labels and native search
limits can also omit eligible candidates). No local predicate simulation or
production browser channel substitutes for this unsupported qualification.

For native form widgets, read-only `grist_inspect(action="page_widgets")` adds
the `form` result. Its bounded `layout` preserves ordered Layout, Section,
Field, Paragraph and Submit nodes. The form's `tableId` and the field's
`columnId` are stable IDs. Question, required and URL-prefill options retain
their column and field origins. Native field options override the column
options. A configured dropdown condition is indicated without returning its
expression; while no stable typed projection exists, its containing form is
`protected`, not reconstructible. Malformed or oversized dropdown metadata
makes the form `incomplete`. The projection includes supported submit and
success text and whether a redirect is configured.

`status: "protected"` identifies omitted text, an opaque dropdown condition,
a protected redirect, or unprojected native form layout-node, field-option,
section-option or section share-option attributes. Such attributes remain private: a layout
and publication intent may be readable without being fully reconstructible. Text
containing potential links is omitted entirely, including links in Markdown.
The redirect URL and raw share options are never returned by this projection.
`status: "incomplete"` covers unresolved field references, insufficient
metadata, unsupported layout, malformed native section options and inspection
bounds. An empty native section options object is valid. The result pairs `sectionPublicationIntent`
(`requested`, `not_requested` or `unknown`) with
`publicationQualification: "not_tested"`. Native share and page state also
affect publication. Inspecting an intent does not perform an anonymous or
authenticated form access test.

The existing `grist_change_ui(action="update_widget")` accepts optional literal
`preview:true`. The same authorized preflight, confirmations, applicable native
Owner and freshness checks, and pure native bundle construction are used.
Returns `{documentId,pageId,widgetId,preview:true,pendingNativeDispatch:boolean}`.
True means the current execution path would dispatch a native bundle; some
legacy assignments may still dispatch when the requested value already matches.
False means that path would not dispatch, not that a persisted postcondition
was verified. No native write, native acceptance, option values, private refs,
persisted change, rendering, reservation or shared snapshot is claimed.
Execution repeats preflight. Omitted preview preserves legacy behavior.

Gia keeps the ten-tool MCP v3 surface unchanged. `grist_inspect.page_widgets` returns a normalized `cardLayout` for native Card/Card List widgets, and `grist_change_ui.update_widget` accepts the corresponding complete stable-column layout tree. This is additive result/input detail inside the existing closed semantic action. Card layout inputs never accept private Grist field refs, raw BoxSpec JSON or raw UserActions.

The pre-existing numeric `layoutSpec`, sort and identity read detail remains available for MCP compatibility and is not the stable semantic contract for writes. Public `options` contains only present, valid supported display flags and custom-widget access/identity; arbitrary URL/plugin/configuration fields remain internal. Layouts with unsupported attributes and invalid raw sort tokens are omitted rather than forwarded. `compatibilityMetadataOmitted: true` identifies omitted detail. This security correction does not remove the promised supported numeric layout shape; removal of the remaining non-secret compatibility fields requires an incompatible MCP major-version decision. New clients should use normalized stable-ID fields.

`cardLayout` and `visibleFields` are deliberately separate intentions. The visible field set is changed first; card layout then arranges exactly those current fields. Native Grist may leave stale positive field refs in persisted Card layout after a field is hidden; Gia prunes only those known stale native leaves during normalization while still refusing malformed or ambiguous layouts.

Custom-widget access and column mappings accept native empty configuration and preserve every untargeted setting. Native JSON-encoded settings and already persisted object settings can be read; updates use native encoding. Missing, malformed or unresolved state still refuses unsafe updates. URLs, plugin configuration and raw mappings remain private.

For native custom widgets, `grist_inspect(page_widgets)` also reports
`customWidgetConfiguration: {status: "supported" | "protected" | "incomplete"}`.
`supported` means the persisted outer section options and customView contain
only the currently projected access, catalogue identity and stable-column
mapping metadata; it does **not** prove the remote widget code exists or works.
`protected` means non-projected native mode, URL, plugin, widget-owned
options or unknown attributes could affect behavior; their names and values
remain private. `incomplete` covers malformed, missing or unresolved native
configuration. Normalized access and resolvable mappings may remain visible
when other configuration is protected. None of these states authorizes installing
or executing an external widget.


## Document metadata, relation display and calendars

`grist_inspect(action="document")` adds `document.settings` for the persisted
document locale and timezone. A readable, valid setting appears as `locale`
or `timezone`. The result records `status: "supported" | "incomplete" | "protected"`.
An unavailable setting is omitted, without inferring a locale or timezone
from a server or client default. Other native settings stay internal.

Gia 0.14.0 retains three bounded end-to-end capabilities without adding an MCP tool or capability.

`grist_change_structure(action="update_document")` accepts an explicit `documentId` and an `update` object containing `name?` and/or `type?: "normal"|"template"|"tutorial"`, or a separate `{timezone}` update. Public `normal` maps to Grist's native null type. Both modes use existing `doc.schema:write` and are semantically idempotent. Name/type updates verify `{id,name,type}` by rereading native document metadata. The timezone write supports `UTC` and `Europe/Paris`, which are qualified across the supported Grist versions. It changes only the native timezone cell and returns the verified settings and whether a write occurred. The separate call keeps each request within a single native metadata path. Transport-ambiguous writes must be reconciled before replay.

The existing `update_document` action separately accepts the qualified
`locale` values `fr-FR` or `en-US`; locale cannot be combined with timezone,
name or type. The native documentSettings JSON is read in full, updated only
at the locale key and reread as a complete postcondition, without exposing
unrelated settings. Unsupported or incomplete native JSON refuses modification.
For each of the three separate paths, optional top-level `preview:true` runs
the same authorized initial preflight and returns only
`{documentId,preview:true,pendingNativeDispatch:boolean}`. A fully desired
state has no pending dispatch. Preview never writes, discloses unrelated native
settings or claims acceptance, reservation, changed state or recalculation.
Execution repeats the existing checks and native readback.

`grist_change_structure(action="replace_column_formula")` changes the formula on one **existing** calculated column (the default) or, with explicit `formulaKind:"trigger"`, one existing writable trigger formula of a supported seed type. Omit `recalculation` to preserve the existing recognized native trigger mode and resolved same-table dependencies; optionally provide a complete `recalculation:{mode:"default"|"never"|"manual_updates",dependencyColumnIds:[stableColumnIds]}` policy. DEFAULT permits up to 100 distinct existing public same-table dependencies including the target itself (native data cleaning). NEVER and MANUAL_UPDATES require an empty list. No raw native refs are accepted or returned. The adapter sends only changed formula/policy fields and preserves type and formula ownership. Plain writable data, unknown modes, unresolved dependency refs, malformed or truncated schema, and uncertain target ownership are refused. The bounded Grist Python string requires `doc.schema:write`, a complete hidden-column snapshot and exact native column identity; arbitrary UserActions and ACL text are not accepted. Identical input is a no-op; changed fields use native column PATCH after a fresh metadata comparison and exact readback. Detected stale planning state refuses before writing; this is not atomic CAS. All untargeted native column fields and identities must be preserved, otherwise the effect is uncertain and must be reconciled before retry. The bridge verifies persisted schema, not every row value. Disposable native tests qualify actual calculated errors, insert defaults, multiple declared dependencies, manual updates, NEVER and self-dependency through authorized record operations and native reads. Exact readable results remain available using `grist_query`; stored policy and a currently observed value do not prove a trigger event.

The additive `grist_change_structure(action="replace_column_formulas")`
accepts `replacements:[{columnId,formula,formulaKind?,recalculation?}]` for
2–8 distinct explicit public same-table targets within the configured schema
limit. It uses the same supported existing formula kinds and policy checks,
one shared complete native schema plan and fresh comparison, and one
changed-only native column PATCH. The result gives request-ordered
`columnIds`, the changed subset `updatedColumnIds`, `changed` and
`persistedFormulaVerified:true` only after successful full-schema verification
(or a fully desired no-op). All targets are validated before dispatch and
all other native metadata and stable identities are verified after an
acknowledged change. The legacy action is a projection of this mechanism.
No atomic CAS, row-value preservation guarantee for calculated cells or
trigger-event qualification is implied; inspect uncertain effects before retry.
Both replacement actions accept optional literal `preview:true` for public
ordinary source column IDs. The same schema-write authorization, complete native
plan, configured bounds and fresh comparison when changes are pending apply.
Both return `{documentId,tableId,preview:true,columnIds,pendingColumnIds}` in
request order (one selected ID for the single action); no pending IDs means
all requested metadata already matches the observed native plan. No formula,
private refs, cell values, native writes, acceptance, reservation, calculated
result or trigger-event evidence is returned or claimed. Execution repeats
preflight; omitted preview retains the existing mutation and result contract.
Both actions also accept optional `expected:{formula,recalculation?}` on each
public replacement target. Expected formula text is exact, up to 4096 code
units (empty allowed, no NUL); an expected complete trigger policy is required
if and only if a desired policy is supplied with the guard. The native
current formula and, separately, the complete current policy must each equal
the expected or already-desired state. Mode and ordered stable dependencies
form one policy; only the native empty-list representation is normalized for
comparison. A conflict refuses the entire plan, including preview, before
any write and without returning formula or policy values. Already-desired
replay remains a no-op under existing patch semantics; unrequested policy is
preserved, and an omitted guard retains legacy behavior. The same fresh
snapshot and postcondition checks apply. No historical identity proof,
atomic CAS, native acceptance, or trigger-event qualification is claimed.

Both `update_tables` and `update_columns` accept optional literal `preview:true`.
The same schema-write grant, public table boundary, configured batch limits,
target resolution and fresh native identity checks apply; preview source
table and column IDs must be public stable IDs. Reference-display changes
also use the existing twice-resolved native plan. Successful previews return
`{documentId,preview:true,targetTableIds,pendingNativeDispatch:true}` or
`{documentId,tableId,preview:true,targetColumnIds,pendingNativeDispatch:true}`
in request order. The existing execution paths dispatch even when a value
already matches. This is initial preflight only, not a proof of changed state,
native acceptance, canonical resulting IDs, cascade effects or reservation.
No native writes, private refs, options or formula values are returned.
Execution repeats preflight; omitted preview preserves the existing contract.

For Ref/RefList columns, `grist_change_structure(action="update_columns")` additionally accepts `visibleColumnId`, always as the stable ID of a column on the referenced table. Numeric `visibleCol`/`displayCol` refs remain bridge-private. Gia resolves the target privately and applies Grist's paired native semantics—updating `visibleCol` and setting the display formula—in one fixed internal action bundle, then verifies the target relation, visible column and generated display formula after re-read. `label` and `visibleColumnId` are intentionally separate mutations because a native label change may also canonicalize the source stable column ID.

Calendars remain one public widget concept, `calendar`. `grist_change_ui(action="update_widget")` accepts `calendarConfig: {titleColumnId,startDateColumnId,endDateColumnId?,allDayColumnId?,typeColumnId?}`; all values are stable column IDs on the widget table. Gia follows Grist's calendar mapping types: start/end are strict `Date|DateTime`, all-day is strict `Bool`, title accepts the native non-strict `Text|Any` semantics, and type accepts the native non-strict `Choice|ChoiceList|Any` semantics. Gia preserves untargeted widget options/mappings and verifies the normalized mapping after write. Calendar creation/configuration adapts internally across the supported Grist Community matrix: legacy persisted `custom.calendar` is used when the old bundled calendar is discoverable, otherwise native `calendar` is used. Inspection normalizes either representation back to public `calendar`. The compatibility probe exercises document type conversion, relation display and configured calendars on every supported Grist Community version 1.7.16–1.7.20.

Optional `expectedCalendarConfig` on standalone `calendarConfig` uses the
same complete mapping and public stable table/column IDs. Both inputs are
resolved against the current schema; the parsed native custom-view mapping
must already equal either plan, including explicit null for omitted optional
roles (missing/zero encodings are not canonical matches). Formatting alone
does not require a write; desired replay retains original encoding. A third
state refuses before preview or dispatch. Fresh schema/widget/field metadata,
exact options and normalized role readback, unchanged fields and observed
untargeted widget state are verified. Returns `changed`,
`persistedCalendarConfigVerified:true` and `nativeRenderingQualified:false`;
preview uses pendingNativeDispatch. No historical identity, rendering or
atomic CAS. Omission retains legacy behavior.

## Page order and layout

Optional literal `preview:true` on `rename_page`, `reorder_pages`,
`nest_page`, `unnest_page` and `update_layout` runs the existing authorized
initial preflight and applicable freshness checks without native writes.
Returns `{documentId,preview:true,pageId,pendingChange}` for layout and
unnesting, additionally `parentPageId` for nesting; reorder returns
`{documentId,preview:true,pageIds,pendingChange}` in requested order.
Rename returns `{documentId,pageId,preview:true,pendingNativeDispatch:true}`
because its existing execution dispatches even on an equal name.
The differential flags come from the existing normalized plan, not an
independent predictor. No private navigation row IDs, positions, names,
layout metadata, native acceptance, rendering, changed-state verification
or reservation. Execution repeats preflight; omitted preview is unchanged.

`grist_change_ui(action="update_layout")` updates a page's complete bounded
widget layout using stable widget IDs, nested groups, optional finite
nonnegative sizes and explicit collapsed widget IDs. Every existing widget
must be placed or collapsed exactly once. Incomplete current layout is
refused before mutation. An equivalent normalized layout returns
`changed:false` without rewriting native layout metadata (including
unprojected collapsed sizes); otherwise the native write is verified by
re-read and returns `changed:true`. Unknown or uncertain effects require
reconciliation before replay.

Optional `expected` on `update_layout` is a complete prior layout using
the same bounded compiler and current widget IDs. Both trees are validated,
including on replay. The exact parsed persisted native tree must match
expected or desired; implicit or unrepresentable state (including collapsed
leaf sizes not represented by the public input) and conflicts refuse before
preview or dispatch. JSON formatting is irrelevant. Desired replay sends no
write. Guarded execution and preview recheck the complete observed UI graph
and native view/section identities; write readback verifies the exact native
tree, unchanged observed untargeted page/widget state and identity sets.
Returns `persistedPageLayoutVerified:true` and
`nativeRenderingQualified:false` alongside existing non-preview results.
No raw field/filter inventory, historical identity, rendering or atomic CAS
is attested. Omission retains legacy behavior.

Gia keeps the ten-tool MCP v3 surface unchanged. `grist_change_ui(action="reorder_pages")` accepts one complete ordered list of the stable page IDs currently eligible for normal navigation. Optional `expected` is the complete prior ordered page-ID list. Both lists must be valid hierarchy- and visibility-preserving permutations of the same current eligible pages, even on replay. The current order must equal expected or desired, otherwise refuse before preview or dispatch. This compares public navigation order, not historical hierarchy or private positions; no additional native read or CAS. Omission retains legacy behavior.

The bridge resolves private `_grist_Pages` row IDs and native `pagePos` values internally. It requests the current visible-page position slots and accepts Grist's native position canonicalization only for targetable visible pages. It preserves complete persisted order, identities, hierarchy and untargeted/special page positions; it does not mutate `indentation` and rejects permutations that change the existing page-parent relation or visible page set. The normalized navigation state is verified after write. Page ordering adds no folder/navigation framework and no raw metadata/UserAction input.

Document/page inspection additionally returns `navigationPageIds`, the exact current stable page-ID set that page reorder expects for a complete reorder request. When navigation is unavailable, unsupported or exceeds a bound, inspection retains the available context, omits guessed IDs and returns `navigationNormalizationIncomplete: true`. Document UI completeness summaries include this condition. The stricter complete-snapshot requirement still applies to reorder writes.

## Application access rules

`grist_inspect(action="access_rule_checks",documentId,checks)` performs 1–8
distinct explicit structural probes without returning the full ACL inventory.
Each check is `{kind:"schema_impact",target}` or
`{kind:"policy_coverage",target,operation:"read"|"create"|"update"|"delete"}`;
targets are `{kind:"table",tableId}` or `{kind:"column",tableId,columnId}`
with public stable IDs. The same native Owner/read grant, bounded policy
acquisition and share-metadata presence observation as `access_rules`
supply `{documentId,sharePolicyContext,observations:[{kind,observation}]}` in
request order. Each observation is exactly the existing schemaChangeImpact
or policyCoverage projection; missing targets refuse the whole request,
unsupported coverage retains its existing status. No policy inventory,
raw values, inferred permission, mutation-effect or atomic snapshot claim.
Legacy inspection remains unchanged.

Optional literal `preview:true` on `access_rule_group` (ordinary groups and
user attributes), `retarget_access_rule_columns`, `patch_access_rule_permissions`,
`patch_access_rule_condition`, `swap_access_rule_order`,
`insert_access_rule_before` and `remove_access_rule` runs the same native
Owner and schema-write authorization, strict snapshot, typed planner and
freshness check when a change is pending. Returns only
`{documentId,preview:true,pendingChange:boolean}`, without native dispatch.
False denotes an observed no-op under the existing planner, not a new
persisted or effective verification. No policy contents, private refs,
native acceptance, new identities, effective enforcement or reservation
are claimed. Execution repeats preflight. Omitted preview preserves the
existing result and behavior. The fixed Owner schema guard and document
sharing actions are outside this preview scope.

Gia keeps the ten-tool MCP v3 surface unchanged. `grist_inspect(action="access_rules")` returns a normalized view of persisted ordinary table/column access-rule groups, while `grist_change_structure(action="access_rule_group")` accepts exactly one `create`, `ensure`, `replace` or `delete` intention.

`ensure` requires the existing Owner and document-schema authorization and
the same typed definition as `create`. It creates an absent group or user
attribute, reuses an equivalent existing definition, and refuses conflicts
before writing. Rule order and permissions are part of equivalence.

For all ordinary-group and user-attribute modes, Gia rechecks the complete
native ACL and schema snapshot before any actual write. A detected change
refuses mutation before submission; an equivalent no-op needs no write.
After submission, Gia verifies persisted definitions and untargeted state.
The preflight is stale-state detection, not an atomic compare-and-set
against external editors or effective native enforcement. Reconcile an
uncertain native outcome before retrying.

The separate `grist_change_structure(action="patch_access_rule_permissions")`
accepts an ordinary `target`, one typed `expected` rule (condition and current
permissions), and complete replacement `permissions` using the same bounded
R/C/U/D subset. It resolves exactly one supported current rule by semantic
equality, even within a mixed supported/opaque group. Mixed groups may expose
`patchableRules` containing uniquely identifiable supported typed rules; this
does not make the whole group editable. Missing, ambiguous or stale expected
rules and duplicates are refused. Only native `permissionsText` is updated;
the predicate, native IDs, positions, resource and all other ACL metadata must
remain identical on reread. Equal permissions are a no-op. The same Owner,
`doc.schema:write`, stale-state preflight and uncertain-write rules apply.
After a changed patch, the old expected rule is not a replay token: reinspect
before repeating. No raw IDs, predicates, memo edits or new permission types
are accepted.

The analogous `grist_change_structure(action="patch_access_rule_condition")`
accepts the same target and expected typed rule, and one replacement typed
`condition` (not formula text). It preserves permissions, identity, position,
resources and opaque siblings. Only the native formula is written; the
Grist-derived parsed predicate must independently normalize to the requested
condition on re-read. The unconditional rule must remain last, and current
permissions must be valid for the replacement condition. The same stale-state,
authorization, no-op, duplicate and uncertain-write requirements apply.

The bounded `grist_change_structure(action="swap_access_rule_order")`
accepts the same target and two distinct typed rules, `expected` and
`swapWith`. The former must currently precede the latter; both must resolve
uniquely in the same group and neither may be unconditional. This explicitly
swaps their native order (including across opaque siblings), leaving
every other native ACL field and identity unchanged. Grist may allocate
fractional positions for the selected rules. Only the two positions are
submitted in one fixed native bulk update; the full allocated native order
and all untargeted fields are verified by reread. The legacy unallocated
ACL row on the empty resource is preserved, not treated as a positioned
rule. Ambiguous positions or gaps too
small for an insertion without relabeling are refused before writing.
The original ordered request is refused on immediate replay; reverse the
selectors only to request an intentional reverse swap. No raw positions or
IDs are accepted. The same Owner/schema authority and preflight apply.

The bounded `grist_change_structure(action="insert_access_rule_before")`
accepts the same target, one uniquely matching typed `expected` anchor and
one typed `rule`. It adds one non-unconditional rule immediately before that
anchor in native order, including in a protected mixed group. The existing
rule bound, duplicate-supported-rule refusal and safe native position gap
checks apply. One fixed native add action is used; the new rule's normalized
definition and full native order are verified alongside exact preservation
of every prior resource and rule field/identity. Replaying the request after
a successful insertion is refused as a duplicate. No raw ACL position or
row ID is accepted. The same Owner/schema authority, preflight and
uncertain-write handling apply.

The bounded `grist_change_structure(action="retarget_access_rule_columns")`
accepts `{action,documentId,target:{tableId,columnIds},expectedRules,newColumnIds}`.
Both column lists are nonempty and bounded; the complete typed ordered existing
rule list must match. It changes only the same-table resource's native `colIds`,
preserving every rule, native identity, position and other resource. The new
column scope must not overlap another column resource. Opaque groups, table-wide
targets, stale expectations and ambiguous state are refused. Fresh Owner proof,
`doc.schema:write`, full preflight and post-write preservation checks apply.
An identical normalized scope is a no-op; a replay of a changed old target is
refused. Persisted verification does not establish effective enforcement.

The bounded `grist_change_structure(action="remove_access_rule")` accepts
the same target and exactly one typed `expected` rule. It removes only the
uniquely selected native rule using one fixed native remove action, provided
at least one other rule remains in the group. The resource and every
untargeted native rule and field must be preserved exactly. It refuses an
absent or ambiguous selector (including immediate replay) and removal of
the last rule; explicit group deletion remains a separate operation.
The same Owner/schema authority, stale-state guard and uncertain-write
postcondition apply. Effective enforcement is not inferred from persistence.

Targets use stable table/column IDs; private ACL resource/rule row IDs remain bridge-internal. Writable conditions are a deliberately small typed subset with no arbitrary literal or formula text: everyone, one native Grist role comparison or a bounded two/three-role `user.Access in/not in` membership, a `user.IsLoggedIn` equality/inequality against a native boolean literal, one same-table record-column comparison with a bounded built-in user property, or one equality/inequality comparison between a stable Text/Any record column and a bounded safe `user.LinkKey.<name>` reference, or a same-column equality/inequality comparison of `rec` and `newRec` for update-only decisions, or a Bool column compared with a native boolean `True`/`False` literal, or an existing Int column compared with the finite numeric flag `0`/`1`, or an existing Text column compared with an exact empty string.  The existing `match_user`, `match_link_key` and Bool-literal `match_boolean` leaves accept an optional `record: "newRec"` to compare the proposed post-change row instead of the current `rec` row. It is valid only for create/update permissions (read/delete must be unspecified). Absence of `record` retains the original `rec` form and normalized shape. These leaves may be combined through finite `all` / `any` / `not` boolean trees; other operand pairs, string/numeric literals and non-role membership forms remain unsupported. LinkKey names are structural policy metadata; LinkKey values and secret-bearing URLs are never accepted or returned. Both native operand orders for the supported LinkKey comparison normalize to the same public `match_link_key` condition, while writes use one canonical formula form. Permissions are explicit `allow|deny|unspecified`; native `S`, `all` and `none` forms are outside the writable subset.

A **separate, fixed** special-rule action,
`grist_change_structure(action="ensure_owner_schema_guard",
confirmSchemaRestriction:true)`, is the only writable exception for native
schema-edit permission `S`. It requires document `doc.schema:write`,
fresh native Owner proof and a complete unambiguous default ACL resource.
It can **only add** `user.Access != OWNER` with `permissionsText:"-S"`,
or report an exact idempotent no-op. It never accepts a caller-defined ACL
expression, permission set or target; it refuses unknown or conflicting default
rules and preserves any supported native user-attribute definitions. Before
mutating it checks the complete default policy; afterwards it verifies the
exact native formula, parsed predicate, rule identity and preservation of every
unrelated ACL resource and rule. This establishes only stored definition, not
effective native permission enforcement or safe concurrent browser edits.
Uncertain effects require reinspection, not blind replay. The ordinary
`access_rule_group` action still cannot write `S` rules.

The same Owner-gated `grist_inspect(action="access_rules")` additionally
returns `userAttributes: {definitions, protectedDefinitionCount}`.
The inspection operation itself is read-only. Each definition reports
`name`, stable `tableId` and `lookupColId`, a closed `source` of either
`{kind:"user_property",property:<built-in property>}` or
`{kind:"link_key",name:<safe LinkKey name>}`, and an `editable` boolean.
`editable:true` reports only structural support for the bounded mutation
target described below; it neither grants the caller write authority nor
asserts native enforcement. Actual changes require the separate
`grist_change_structure` action with fresh native Owner proof and
`doc.schema:write`.
Definitions must belong to the native default ACL resource, have a valid
closed structural JSON shape, and reference an existing ordinary table/column.
Malformed, duplicate, ambiguous or unsupported definitions count as protected
and their original text is never returned. Neither user-attribute values nor
LinkKey values, secret-bearing URLs, raw ACL JSON/formulas or native row IDs are
model-visible. This is not an evaluation of the native lookup or enforcement.
The same `grist_change_structure(action="access_rule_group")` also supports a
closed `target:{userAttributeName:<safe identifier>}` in place of an ordinary
table/column target. `create`, `ensure` and `replace` require exactly one typed
`definition:{tableId,lookupColId,source}`, where source is either
`{kind:"user_property",property:<bounded native built-in>}` or
`{kind:"link_key",name:<safe LinkKey name>}`. `delete` accepts no definition.
An attribute target accepts no `rules`. Existing ordinary group semantics
and tool count are unchanged. Names cannot shadow reserved properties or methods of Grist’s native ACL user.
Only known, structurally verified native user-attribute definitions are
mutable; any opaque/duplicate definition blocks user-attribute writes.
Replacing preserves native rule identity; a structurally identical verified
definition is a no-op even when its native JSON field order or whitespace
differs, preserving the original bytes and existing dependencies.
Deletion refuses known references in persisted ACL conditions. Untargeted resources/rules must be unchanged and
post-write definition/identity is re-read and verified. Unknown effects forbid
blind replay. The operation does **not** verify effective enforcement.
Editable ordinary ACL conditions additionally admit one closed
`match_user_attribute` leaf: `{kind:"match_user_attribute",operator:"equals"|"not_equals",columnId:<stable record column>,attributeName:<defined safe name>,attributeColumnId:<stable lookup-table field or "id">,record?:"newRec"}`.
It maps only to `rec|newRec.<column> ==|!= user.<attribute>.<field>`, with the
reverse native operand order normalized identically. The user attribute must
already be structurally verified and unambiguous on the native default ACL
resource. Target and source fields must be comparable: native Text/Choice,
matching Int/Numeric/Bool, same-target Ref, or the native `id` field compared
to `Ref:<lookup table>`. A native `rec.id` may also compare to the lookup
row's `id` only when the record table is that exact lookup table;
`newRec.id` and cross-table numeric ID comparisons are refused in this leaf.
No literal values, arbitrary attr traversal, raw
formulas, unknown fields or unrestricted coercions are supported. Optional
`newRec` is create/update-only, consistent with existing typed leaves.
Deleting **or rebinding** a user-attribute definition refuses existing ACL
predicate dependencies, including opaque or noncanonical native formula syntax.
This structural validation is not proof of effective Grist enforcement.

E1-D1 adds a read-only `dependencies` object to each ordinary persisted ACL
group returned by `grist_inspect(action="access_rules")`. For groups whose
entire ordered rule list belongs to Gia's closed normalized subset, it reports
`coverage:"supported_rules"` and sorted, deduplicated `recordColumnIds`,
`newRecordColumnIds`, `userProperties`, `linkKeyNames`, and
`userAttributeFields` (pairs of attribute name and stable lookup-field ID,
including `id`). The original ordered `rules` remain the only source of
condition/permission order. For a protected or otherwise unnormalizable
group, `dependencies.coverage` remains `"unknown"`. If independently validated
typed rules are present in unambiguous bounded order, the same dependency
arrays report their known references only. Otherwise only the coverage
field is returned. Missing references do not imply absence from opaque rules.
These are syntactic references only: no raw ACL formulas, lookup values or
LinkKey values are inspected or exposed; neither effective permissions nor
native dependency completeness outside this subset are asserted.

An additive `diagnostics` array accompanies fully normalized ordinary groups.
`shadowed_same_condition_permission` has `certainty:"proven"`, 1-based
`ruleIndex` and `earlierRuleIndex`, and a permission name. It reports only
that an **identical normalized condition** earlier in the same ordered group
already decides that permission. Under Grist's first-applicable-decision rule,
the later decision cannot take effect. It does not infer equivalence between
different formulas. `link_key_web_acceptance_unverified` is a `warning` for
supported groups using a direct LinkKey comparison or an attribute whose
source is a LinkKey; native API inspection does not test web-only LinkKey enforcement. Protected/opaque groups have `diagnostics:null`:
unassessed, never a clean lint result. These findings do not prove confidentiality.

An optional `schemaImpact` on `grist_inspect(action="access_rules")`
accepts one existing table or column stable identity (`kind:"table"` or
`kind:"column"`). The additive `schemaChangeImpact` result identifies
known references in ordinary ACL targets, typed `rec`/`newRec` predicates
and verified user-attribute lookups/fields, including independently
validated typed rules in mixed groups. The containing mixed group retains
`conditionCoverage:"unknown"`. A separate `possibleConditionGroups` array
reports groups with matching direct record/new-record column or verified
user-attribute field/lookup references in redacted persisted parsed trees
of non-normalized rules, with `evidence:"persisted_parsed_ast"`. These are
possible references only; the parsed tree may be stale or inconsistent with
formula text. No literals, raw predicates or unverifiable names are returned.
For a protected group exceeding 20 rules, possible references are scanned only
in the first 20 native rules when their order is unambiguous; absence from this
partial scan does not exclude a reference in the remainder. Coverage stays
unknown. Known and possible references may coexist for one group. The additive
`possibleDocumentPolicyReferences` array reports matching verified user-attribute
field/lookup references in the redacted general or known special policy
observations, as `{resource, reason:"user_attribute_reference", evidence:"persisted_parsed_ast"}`.
The resource is `general` or a known persisted special-resource name. It uses
the same complete observation or bounded ordered prefix, skips mixed attribute
rows and ambiguous resources/orders, and does not infer record-table context.
These references are possible, not proven, and absence does not imply
completeness or any effective permission. The result explicitly counts
opaque ordinary groups, other policy resources and protected user attributes as
unknown. It is read-only structural context before a possible rename/delete,
not a forecast of Grist's native schema rewrite, authorization or confidentiality.

An optional `policyCoverage: {target, operation}` on the same action classifies
persisted policy for one existing ordinary table or column using the
`schemaImpact` target shape and `operation: "read"|"create"|"update"|"delete"`.
The additive `policyCoverage` result lists relevant ordinary groups as
`SUPPORTED` or `PROTECTED`, structurally verified user-attribute references and
the count of protected definitions. Read and update include the table-wide
group and the applicable column groups. Create and delete target rows, so a
column target for either returns `UNSUPPORTED`. Grist-generated helper
columns also return `UNSUPPORTED` because native implementation rules can
extend other columns' ACL groups to them.

Explicit document defaults and other protected resources, including special
and schema policy, are reported separately and conservatively may leave
`persistedStatus: "UNKNOWN"`. `SUPPORTED` covers the persisted structural
classification only. Rules generated by native shares and published forms
are outside this inspection's scope. `nativeQualification` is always `NOT_TESTED`.
Coverage discloses no raw metadata or secret values.

Coverage is structural only. The `simulation` request and `policyCoverage.context`
are not accepted; there are no simulated group or expected-decision outputs.
For effective authorization, use `grist_query(action="observe_record_access")`
under the current authorized credential, with a known control row when useful,
and compose existing explicitly authorized record/schema operations on disposable
targets. Verify their effects independently when authorized. Neither an HTTP
refusal nor an empty read alone proves no effect, row existence or ACL cause.
Native browser/LinkKey qualification remains a separately scoped experiment;
no secret-bearing URL, identity override or implicit grant is introduced.
Refresh client tool schemas when the contract major changes.

Opaque formulas, memos, unsupported user-attribute definitions, default/special/schema-edit policy and other unsupported persisted semantics are preserved but not copied into editable model content. Before reading ACL metadata, the bridge performs a fresh native document metadata read and requires `access === "owners"`; this prevents censored non-owner metadata from being mistaken for an empty policy. The bridge also refuses incomplete/censored/truncated ACL metadata. For read-only inspection of otherwise valid metadata containing duplicate or overlapping ordinary stable targets, each affected group has `scopeAmbiguous:true`, `editable:false`, unknown dependency coverage and no writable rule selectors; its bounded redacted native observations may still be returned. Unrelated groups retain their structural projections. The root `mutationBlockedByAmbiguousScope:true` means all ACL mutations remain refused until a fresh strict snapshot has no ambiguous scopes, even if an unrelated group is structurally editable. Policy coverage is UNKNOWN in this case. Read-only inspection also preserves a verified native scope wider than the 50-column write bound, with `scopeOutsideWriteBounds:true`, `editable:false`, unknown dependency coverage and no writable selectors. Its full stable column list is bounded by the complete schema metadata read; `mutationBlockedByWideScope:true` indicates global strict write refusal and coverage is UNKNOWN. Missing or duplicate column identities still refuse inspection. Strict mutation snapshots continue to reject scopes beyond the write bound, duplicate or overlapping stable targets and any selected group that cannot be normalized without loss.

An ordinary group is editable only when its bounded formula text and native parsed predicate normalize to the same supported condition for every rule. Malformed, oversized, unsupported or contradictory parsed predicates protect the group from whole-group mutation and leave dependency coverage and diagnostics unknown. Gia keeps raw predicate metadata private and applies the same consistency check when verifying a persisted write.

For protected ordinary groups, the additive read-only `nativeRuleObservations`
array describes up to 20 persisted rules in unambiguous native order (otherwise
`null`). For a larger protected group whose complete native metadata has
unambiguous order, the complete field remains null; the additive
`nativeRuleObservationPrefix: {totalRuleCount, rules}` reports the first 20
observations in native order and the total persisted rule count. The prefix is
partial, not a complete policy, and supplies no writable selectors. Each item has a redacted structural `condition` projected from the
stored native parsed predicate and a bounded `permissions` projection or
`null`. Native operator tags and schema-verified record/user-attribute field
names, built-in user properties and roles are structural; all literal values,
comments, unverified names and LinkKey operands are redacted. Unknown or
over-budget subtrees are marked `["Unknown"]`; redaction is marked
`["Redacted"]`. This is persisted AST observation only: formula/AST agreement,
dependency completeness, reachability and effective enforcement are not
asserted. It is not writable input, and group editability, diagnostics,
dependency coverage remain unchanged.

The additive read-only `generalPolicy` observes the persisted default (*, *)
resource, with state `not_persisted`, `unknown` (duplicate resource, ambiguous
order or excessive rule count), or `persisted`. Only the last state supplies
complete ordered `nativeRuleObservations`, using the same redaction rules without a
record-table context. A unique resource exceeding 20 rules with unambiguous
native order retains state `unknown` and complete observations null, with
the same bounded `nativeRuleObservationPrefix` as ordinary protected groups.
Ambiguous resources or order expose no prefix. Ordinary rule observations have `kind:"rule"` and
the permission projection includes the schema-edit `S` bit as `schema`.
Rows carrying user-attribute metadata are marked
`kind:"user_attribute_or_mixed"` with unknown condition and null permissions,
rather than misinterpreting a definition as a grant.

The additive read-only `specialPolicy` uses the same observation for the
four persisted native `*SPECIAL` resource names `AccessRules`, `DocCopies`,
`FullCopies` and `SeedRule` in its `resources` array of
`{name, observation}` entries. The UI-only SchemaEdit pseudo-resource
is not a persisted target; other special resource rows are counted in
`unknownResourceCount` without returning their names or predicates.
General and special observations recognize native `all` and `none`
as explicit five-bit permission aliases, without changing ordinary
editable groups. These are stored bits, not computed effective permissions;
SeedRule is seed metadata rather than an effective grant. Neither observation
infers implicit defaults, share-generated rules or mutation authority.

The separate read-only `sharePolicyContext` reports
`metadataObservation: "row_observed" | "empty_result" | "unknown"` from
one native Owner-gated `_grist_Shares` read with limit one. It does not
expose share rows, identifiers, options or keys. An unavailable or unusable
share response leaves the independently read persisted ACL projection intact.
`effectiveRulesObserved:false` distinguishes the metadata observation from
dynamic share-generated rules; neither presence nor absence establishes an
active public share, effective permission, revocation or confidentiality.

Mutations require local `doc.schema:write` and remain subject to Grist's native Owner enforcement. The bridge verifies the requested persisted definition and an internal fingerprint of all untargeted persisted ACL state after re-read. A successful result explicitly does **not** claim effective enforcement verification; persisted rule rows alone are not treated as a confidentiality proof. Native `user.LinkKey` context exists in the Grist web client but not in API calls, so Gia's persisted LinkKey-rule verification is deliberately not presented as an end-to-end LinkKey authorization test. An acknowledged native ACL mutation followed by failed persisted verification uses the shared schema effect result (`operation: "access_rule_group"`, `effectState: "APPLIED"`, `postconditionVerified: false`). Before acknowledgement, native response loss remains `UNCERTAIN` with HTTP status when available. Neither result proves effective enforcement or permits whole-operation replay; native policy diagnostics remain private.

## Document bootstrap

Gia keeps the ten-tool MCP v3 surface unchanged. `grist_discover(action="workspaces")` returns only deployment-allowed workspaces for which the current principal has an explicit workspace grant with `doc:read`; unlike document discovery it includes allowed workspaces that currently contain no documents. This discovery result is selection context only and never implies creation authority.

`grist_add_structure(action="create_document")` creates exactly one empty document in an explicit positive `workspaceId`. The destination must be inside the deployment workspace ceiling and one principal grant must name that same workspace with `doc.schema:write`. A document-only allowlist or an unrelated schema grant never authorizes its parent workspace. Native Grist workspace `ADD` authorization remains authoritative, and native Grist creator ownership plus destination inheritance are disclosed effects rather than bridge-managed grants.

`grist_add_structure(action="copy_document_as_template")` additionally requires a separately authorized `sourceDocumentId` with local `doc:read`. The bridge always invokes Grist's native same-installation copy with `asTemplate: true`; local source readability is only a bridge precondition and is **not** presented as proof of native full-copy authority. Grist's own template-copy/download authorization and destination `ADD` checks remain authoritative. Gia exposes no arbitrary upload/import, fork, destination auto-selection or sharing/grant mutation in this contract.

`grist_add_structure(action="copy_document")` is a native **full-data** copy with fixed `asTemplate: false` and input `{sourceDocumentId,workspaceId,name}`. It requires deployment opt-in, a `doc:download` grant explicitly naming the source document, a destination workspace `doc.schema:write` grant, fresh native Owner proof on the source and Grist's own full-copy/download authorization. An OAuth caller also needs the verified `doc:download` scope. Document data and metadata may be sensitive. The new document inherits native destination access, which can expose data to a different audience. Gia reports the known created ID, source Owner check and destination membership. The native tests establish retention of the fixture rows. Effective ACLs, sharing, publication, attachments and history equivalence are outside the verification result.

The full-copy request and source grant must use the canonical native document ID.
This binds the source Owner check and the native copy to one stable identity
even if the document's URL alias moves. Template copy keeps its existing ID rules.

The tool-level OAuth security scheme remains the baseline `doc.schema:write`. Template copy metadata publishes `gia/actionScopeRequirements.copy_document_as_template = ["doc.schema:write", "doc:read"]`. Opted-in deployments additionally advertise `doc:download` and publish `gia/actionScopeRequirements.copy_document = ["doc.schema:write", "doc:download"]`. A missing enabled action-specific scope is challenged precisely. Resource authorization remains a separate prerequisite even with an adequate token.

All three creation paths are non-idempotent. After a known created ID is returned, Gia invalidates principal-local discovery and verifies that the created document currently resolves inside the requested destination under the same principal and required destination capability. If verification fails, the model-facing result retains `effectState: "APPLIED"`, `postconditionVerified: false`, the exact `createdDocumentId`, and `retryWholeOperation: false`; the operation must not be retried by name or “cleaned up” by guessing. Response loss or an acknowledged mutation whose created ID cannot be normalized remains `UNCERTAIN`; the discovery cache is still invalidated, but Gia does not replay the request automatically.

Template mode removes user-table data, attachment rows/blobs and history according to native Grist behavior, while retaining substantial document metadata. It is therefore a bootstrap primitive, not a privacy scrub or a guarantee that copied application access rules remain operational after referenced data is removed.

## Restart-safe named page construction

`grist_add_ui(action="ensure_page")` reconciles one native page using a
caller-chosen **unique page name** as the explicit logical key. It requires an
authorized existing `tableId`, creates an empty native Grist page only when the
name is absent, and returns the stable page ID. An exact single existing visible
page is returned without altering its subsequent widgets or navigation; two
matching names, incomplete/censored UI metadata and changed pre-write state
fail closed. A new page must be empty, uniquely named, and preserve all earlier
page identities and UI state on readback. Unverified creation is **uncertain**,
never automatically retried. The caller must deliberately reserve page names;
Grist does not persist the input table association on an empty `AddView`, so
Gia does **not** claim that a pre-existing same-named page was created from the
same table. This is a small reconciliation primitive, not an application
planner, transaction, or general uniqueness enforcement under concurrent writers.
Optional `preview:true` on `ensure_page` returns
`{documentId,preview:true,pageId,pendingCreation}`; on `ensure_widget`
it returns `{documentId,pageId,preview:true,widgetId,pendingCreation}`.
The single observed target ID is null if missing. The batch `ensure_widgets`
preview returns `{documentId,pageId,preview:true,widgetIds,pendingCreationIndices}`,
with observed IDs or null in request order and zero-based missing indices.
All three use the same Gia preflight (including summary identity and Owner
checks where applicable), without dispatch. They do not create or reserve
a page, widget or summary, simulate native acceptance, or verify a persisted
effect. Execution repeats preflight. Previews are independent observations,
not a document-wide construction plan or shared snapshot.

## Bounded homogeneous native widget creation

`grist_add_ui(action="ensure_widgets")` reconciles two to eight
ungrouped native sections on one page, each selected by a stable source table
ID and native widget type. Repeating an identity explicitly requests that
many instances; a single occurrence retains its exact-one semantics.
Existing matches are reused unchanged in ascending stable widget-ID order
within each identity; the response follows request order. Excess matches or
inconsistent native table identities are refused before writing. Missing
widgets are created in a single
bounded native bundle (one native action when only one is absent); the complete
post-read checks all original UI, exactly the new widgets, stable identities
and types. Repeated identical requests are no-ops; partial/uncertain native
effects require inspection and reconciliation, never blind retries. An existing
matched slot must retain its ID after creation. The caller owns the mapping
from returned IDs to individual widget purposes: cardinality reconciliation
does not identify titles, custom code, access, or configuration. The explicit
`add_widget` operation remains available when creation rather than
reconciliation is intended.

`grist_add_ui(action="add_widgets")` creates two to eight ungrouped native
sections on one existing page, using stable input `{tableId,type}` items and
the same closed widget types already supported by `add_widget`. It is a single
bounded Grist native `/apply` bundle of `CreateViewSection` actions, not a
heterogeneous workflow, summary-table constructor, or generic forwarding API.
Each native section response and subsequent full UI readback must match its
input page, stable source table and widget type; all existing page widgets and
all other pages remain. The response preserves creation order and returns fresh
stable widget IDs. Repeating the request intentionally creates new sections:
when a write or verification is uncertain, inspect the current page and
reconcile by returned IDs before deciding what to create, never replay blindly.
The existing one-widget `add_widget` remains for summary/group-by creation.
No extra MCP tool or authorization is introduced.

## Creating native page hierarchy from an empty document

`grist_change_ui(action="nest_page")` accepts an existing stable `pageId` and
`parentPageId` in the same document. The child must be a visible leaf sibling
immediately following the complete existing child subtree of the intended
visible parent, at the same current indentation. This enables new Grist pages
to be organized as nested navigation after native creation without reordering
other pages or editing private page record IDs. Grist's native
`_grist_Pages.indentation` is updated only for that one verified leaf; the
position, existing parents, visible-page list and special/censored rows must
remain unchanged. Nested existing children are no-ops. Other nesting shapes,
invisible/protected pages and depth beyond eight levels fail closed. Fresh
re-read precedes the write, and the exact normalized native tree, including
positions, must match postconditions. There is no external atomic CAS; uncertain
effects require inspection rather than blind replay. This operation changes
navigation only, not permissions or user records. Ten MCP v3 tools remain.

`grist_change_ui(action="unnest_page")` promotes one *visible, last-leaf*
nested page to the indentation of its current parent. It accepts only its stable
`pageId`; page position is not changed, and no other page, parent relation or
visibility may change. A root page is an idempotent no-op. Non-last children,
pages with descendants, protected ancestors and incomplete native trees fail
closed. A fresh pre-write snapshot and exact post-read protect concurrent
edits; an uncertain effect requires inspection before retry. This is the
bounded inverse of leaf nesting, not an arbitrary page-move or raw metadata
operation.

## Safety invariants

MCP v3 does not expose generic HTTP forwarding, raw SQL, arbitrary Grist `/apply`, arbitrary UserActions or heterogeneous multi-action transactions. Grist remains authoritative for upstream permissions; the bridge may only reduce authority. Partial/ambiguous writes are not blindly replayed, private Grist references remain server-side where practical, and principal-derived state must not cross principal boundaries.

JWT/JWKS verification enforces: optional `nbf` is enforced, unsupported JOSE critical extensions are rejected, algorithms must match the JWK key family/curve, and RSA verification keys must be at least 2048 bits.

## Supported UI intentions and bounds

- `visibleFields` is a complete ordered list of 0–200 current stable column IDs;
  optional widths are integers from 1–2000 pixels. Retained field-owned metadata
  is preserved. Hiding a field never deletes its table column.
  Optional `update.expectedVisibleFieldOrder` is a complete ordered public
  column ID array in a standalone native grid visibleFields reorder.
  Both expected and desired must be complete permutations of the current
  fields, with distinct native positions; desired entries must omit widths.
  No addition, removal or resizing in guarded mode. Current order must equal
  expected or desired; conflict refuses before preview/dispatch, desired
  replay sends no write. Fresh schema/widget and native field inventory are
  rechecked. Readback verifies order, exact retained native field identities
  and metadata except positions, visible schema and untargeted observed widget
  state. Returns `changed`, `persistedFieldOrderVerified:true` and
  `nativeRenderingQualified:false`; preview retains pendingNativeDispatch.
  The existing frozen count remains positional, so the frozen prefix may
  change with field order. No historical identity, rendering or atomic CAS.
  Omission retains legacy behavior.
- `filters` patches at most 200 columns using include/exclude sets of at most 200
  scalar values, finite ordered numeric ranges, or removal. Date and DateTime
  range bounds also accept native relative-date arrays of one or two
  `{quantity,unit,endOf?}` periods: integer quantity −3660..3660, unit day/week/
  month/year, optional Boolean endOf, second period day only. Numeric and
  relative bounds may be mixed. Grist resolves relative dates and timezone/day
  boundaries; Gia neither resolves them to timestamps nor compares mixed or
  relative ordering. Persisted inspection returns the supported sequence via
  the existing stable-column filter projection. Exact replay compares the
  normalized periods, retaining pinning and other filters. Omitted pinning is
  preserved; new filters default to pinned. Final persisted state is also bounded
  to 200 filters. When stable native filter identity and inventory are complete,
  supported neighbors remain independently visible and editable; unsupported
  encodings are reported only by stable `protectedFilterColumnIds` with
  `filtersNormalizationIncomplete:true`. Their exact private records are
  preserved and checked on readback. Targeting a protected filter, including
  removal, or ambiguous/incomplete inventory refuses the write. A complete
  supported projection is not inferred from partial inspection.
  Native disposable CSV verifies saved-filter selection; it fetches the
  complete table before filtering. Current REST record reads do not expose
  bounded section-aware membership; Gia neither exposes that export channel
  nor evaluates relative dates or other saved-filter predicates locally.
  Filters remain presentation, not authorization.
  Optional `update.expectedFilters` on a standalone filter patch uses the
  same distinct public columns as `filters` (1–200), in any input order.
  Both patches require explicit Boolean pinned for each present filter and
  mode remove to assert absence. Both resolve through the existing differential
  planner against the same current visible schema and native filter inventory.
  The entire selected normalized persisted state must already equal expected
  or desired; mixed conflicting state and protected targets refuse, including
  preview and replay. No inferred defaults or logical predicate equivalence.
  Guarded replay sends no write. Fresh schema, observed widget and native
  filter metadata are rechecked before preview/dispatch; existing complete
  supported-filter and exact protected-neighbor readback and untargeted observed
  widget/schema preservation are verified afterward. Returns `changed`,
  `persistedFiltersVerified:true` and `nativeSelectionQualified:false`; preview
  retains the existing pendingNativeDispatch result. No historical identity,
  effective selection/access or atomic CAS. Omission retains legacy behavior.
- `chartConfig` on `grist_change_ui(action="update_widget")` is a separate
  complete role mapping for an existing native chart (Grist's absent chart-type
  default is bar). Supply `{xColumnId,seriesColumnIds,splitColumnId?,labelColumnId?}`.
  Bar/line/area require 1–12 ordered Numeric/Int series and an ordinary scalar
  X, optionally split by a distinct scalar column. Unsplit pie/donut use
  xColumnId as labels and zero series for native occurrence counting or one
  Numeric/Int series for weighted values. Unsplit scatter requires a distinct
  scalar labelColumnId, Numeric/Int X and 1–12 Numeric/Int Y series. Scalar
  categories are Text, Choice, Numeric, Int, Bool, Date and DateTime. Every
  role is distinct and on the current table. Omission of split clears it.
  Kaplan-Meier, split scatter and split pie/donut remain protected for role
  configuration. Gia translates roles into Grist's ordered fields and native
  multiseries/isXAxisUndefined flags in one existing UI action bundle.
  No regrouping, table creation, implicit chart-type change, reference/list
  display inference or error-bar reinterpretation. Fields omitted from the
  mapping may be removed only when their separate presentation and display/rule
  dependencies are verified empty; retained field identity and metadata other
  than position, full section options and the stable target are checked on
  readback. Exact preflight refuses changed metadata (not atomic CAS).
  `page_widgets` independently projects supported role mappings as
  `chartConfig`, with `chartConfigNormalizationIncomplete:true` for unsupported
  or unresolved mapping. No defaults guessed beyond native bar/false flags;
  persisted role configuration is not rendered-output proof. Retained
  disposable browser tests check actual native Plotly traces and stable section
  identity on synthetic split bar, ordered bar/line/area series, labelled
  scatter, weighted pie and native occurrence-count donut. No model-facing
  browser or chart rendering channel is exposed.
  Optional `expectedChartConfig` on a standalone chartConfig uses the same
  complete mapping. Both inputs run the existing planner, including protected
  field removal checks even on replay. Requires public table identity,
  distinct native field positions, explicit Boolean multiseries and
  isXAxisUndefined:false. At least one plan must require no change; conflicting
  roles or noncanonical role metadata refuse before preview/dispatch.
  A desired replay sends no write; existing native freshness, exact options,
  desired roles and retained-field verification remain, with distinct positions,
  visible schema and untargeted observed widget state checked on readback.
  No historical identity, rendering or atomic CAS. Omission retains legacy behavior.
- `chartAppearance` is a separate differential `update_widget` intention.
  Optional `expectedChartAppearance` uses the same closed patch and identical
  selected keys. The entire selected persisted state must match expected or
  desired; both patches are validated even on replay, and null means absent
  override rather than a default. Conflict refuses before preview or dispatch.
  The existing fresh schema/widget/field checks, changed-only dispatch and
  verified readback remain. No additional native reads or CAS; omission retains
  legacy behavior.
  `orientation:"h"|"v"`, `invertYAxis` and `logYAxis` apply to bar/line/area/
  scatter; the latter two refer to the native physical Y axis even when
  orientation is horizontal. `stacked` applies to bar/line, `lineMarkers` and
  `lineConnectGaps` to line, `donutHoleSize` (0..0.99), `showTotal` and
  `textSize` (1..96 px) to donut. Flags are Boolean; null removes an applicable
  persisted override. Omitted keys remain unchanged. Inspection projects
  applicable valid persisted keys independently of role configuration; malformed
  applicable values are omitted with `chartAppearanceNormalizationIncomplete:true`.
  No inferred defaults, no raw options, error-bar or survival-specific edits.
  Exact preflight and native readback verify all section fields, positions and
  other widget state, with no role normalization prerequisite. Exact replay
  is a no-op; no atomic CAS or runtime rendering claim. Disposable browser
  tests observe native orientation, stacking, Y-axis log/reversal, line markers
  and gap connection, donut hole and total annotation without exposing a
  production renderer.
- Native grid row height: `page_widgets.widgets[].gridRowHeight` reports
  `{status:"observed",mode:"auto"}` or
  `{status:"observed",mode:"limited"|"uniform",lines}` (integer 1–100),
  or `{status:"incomplete"}` for unsupported/malformed metadata.
  In a standalone `update_widget` gridOptions update, supply
  `rowHeight:{mode:"auto"}` or `rowHeight:{mode:"limited"|"uniform",lines}`.
  Limited caps height; uniform also expands shorter rows. Auto removes the
  active height limit, retaining the dormant expansion preference, as Grist
  does. Unknown native values are refused when targeted; independent grid
  options remain available. Optional `gridOptions.expectedRowHeight` uses the
  same mode shape in a standalone row-height intention, with a public table
  and native options object. Both modes must validate even on replay; the
  observed active mode and line count must match expected or desired, else
  refuse before preview or dispatch. Auto compares native missing/zero limit
  semantics, not the dormant expansion preference. Desired replay preserves
  the native encoding; no historical identity or atomic CAS.
  Uses the same verified grid update preflight and
  preservation as frozen columns, exact replay, and
  `persistedRowHeightVerified:true` with `nativeRenderingQualified:false`.
  Disposable browser tests observe the native row-height model, DOM classes
  and CSS line-count variable, not physical row pixel heights or access.
- Native grid frozen columns: `page_widgets.widgets[].frozenColumns` reports
  `{status:"observed",columnIds,clamped}` from the persisted nonnegative integer
  count and complete ordered public visible field identities, or
  `{status:"incomplete"}` if provenance or options are unavailable/invalid.
  Grist clamps the count to at most the number of fields minus one (minimum
  zero); clamped identifies a stale persisted count. No raw count or field
  refs are exposed by this projection. In a standalone `update_widget`
  with `update:{gridOptions:{frozenColumnIds:[...]}}`, supply the exact
  current leading visible column IDs in order (0–199); [] clears.
  Optional `gridOptions.expectedFrozenColumnIds` requires a standalone
  frozen-prefix intention (no other grid options or widget changes). Both
  prefixes must be valid on the current public table, including on replay.
  The exact unclamped native count must match expected or desired; clamped
  or conflicting counts refuse before preview or dispatch. Missing count
  retains the native zero semantics. No historical identity or CAS.
  Set field order separately before freezing. Other grid display flags
  may be patched in the same gridOptions object. The existing schema-write
  boundary applies. Missing/malformed metadata, non-prefix requests and
  freezing every field are refused. Native schema/field and option preflight,
  exact preservation and stable prefix readback yield
  `changed`, `persistedFrozenColumnsVerified:true` and
  `nativeRenderingQualified:false`. Exact replay is a no-op; not atomic CAS.
  Later field reorders change the native positional prefix; no automatic
  retention of column identity. Disposable browser tests observe the native
  GridView frozen field map and width before and after clearing, not physical
  scroll behavior or access control.
- Saved sort uses at most 20 stable columns with asc/desc, optional emptyLast,
  Text-only naturalSort and Choice/ChoiceList-only orderByChoice; null/[] clears it.
  Optional `update.expectedSort` uses that same complete specification in a
  standalone `update_widget` sort update. Both inputs resolve against current
  visible schema, with public table/column IDs and complete native sort metadata.
  Exact stored native sort must equal the resolved expected or desired sequence;
  unsupported/noncanonical encodings and conflicts refuse before preview/dispatch.
  A desired replay sends no write. The guarded path rechecks visible schema and
  widget before dispatch/preview, verifies the exact native sort and untargeted
  observed widget state afterward, and returns `changed`,
  `persistedSortVerified:true` and `nativeRenderingQualified:false`.
  Preview returns only the existing pendingNativeDispatch observation. This
  is not historical identity, effective sort order, rendering or atomic CAS.
  Omitting expectedSort retains the legacy update behavior.
- Card/Card List layout is a complete tree over current visible fields, bounded
  to 500 nodes and depth 50 with finite positive sizes. `visibleFields` and
  `cardLayout` cannot be combined in one update; update the visible set first.
  Optional `expectedCardLayout` on a standalone cardLayout uses that same
  complete tree shape. Both trees resolve through the existing native compiler
  against current public table and visible field identities, even on replay.
  Exact parsed persisted native tree must equal expected or desired; implicit
  layouts, stale leaves (even if pruned by inspection), unsupported metadata
  and conflicting trees refuse before preview/dispatch. JSON formatting is
  irrelevant; desired replay preserves original encoding and sends no write.
  Fresh schema/widget and field inventory are rechecked; readback verifies
  exact native tree, unchanged fields, schema and untargeted observed widget
  state. Returns `changed`, `persistedCardLayoutVerified:true` and
  `nativeRenderingQualified:false`. No historical identity, rendering or
  atomic CAS. Omission retains legacy behavior.
  Inspection reports `unplacedColumnIds` rather than guessing browser defaults.
- `groupByColumnIds` on widget creation accepts 0–20 unique columns from one
  ordinary source table; an empty list creates a native grand-total summary.
  Grist owns generated tables and formulas. The bridge verifies actual generated/
  reused table identity and grouping from the re-read section/metadata, rather than
  interpreting the returned source table reference as the summary identity.
- Page reorder uses a complete current `navigationPageIds` set, preserves the
  full existing hierarchy and special/censored rows, and verifies exact post-state.
- Select-by uses an advertised exact direct or supported non-summary Ref/RefList
  link; null clears it. A reciprocal direct cursor pair is allowed only between
  two native grid/Card/Card List/Form widgets backed by the same explicitly
  verified non-summary table on one page, with complete zero-column link
  metadata, or the separately operator-approved Custom/native pair described
  above. Replay and clearing preserve the counterpart. Larger cycles,
  column/filter cycles, unverified metadata and unapproved custom-widget
  cycles remain refused. This verifies persisted links, not interactive
  cursor behavior.
  A grouped native summary grid can also select a native detail grid on its
  ordinary source table or a strictly finer summary of that same ordinary table
  through the existing direct `{sourceWidgetId}` link.
  `page_widgets.directSelectByOptions` advertises only independently proven
  candidates with complete native grouping provenance: one to twenty visible
  keys (Text, Choice, Int, Numeric, Bool, Date or DateTime with matching
  native type; ChoiceList flattened to Choice; Ref or RefList flattened to
  the exact Ref of a verified public ordinary table), exact source and summary
  metadata identities, same page and no cycles. For two distinct summaries,
  both complete group-key sets must independently satisfy these bounds and
  the selector's set must be a strict subset of the target's set. Equal or
  incomparable sets, different ordinary sources, grand totals, hidden or
  attachment keys, custom widgets and unverified groups remain outside this
  subset. Missing group evidence does not suppress ordinary direct options. Use a standalone selectBy update; fresh
  native Owner proof is required for discovery and mutation of this cross-table
  subset. The fixed native zero-column link is verified with exact schema/grouping
  and page preflight and preservation readback. Replay is a no-op; null clears.
  Disposable browser regression checks native cursor selection of composite
  scalar, ChoiceList, RefList and Ref groups, including overlapping memberships
  and blank list/reference keys, finer summary selection, composition with a
  detail-grid link, and unfiltered rows after clearing. Runtime MCP verifies
  persisted configuration only; no local
  filter evaluation, atomic CAS, browser channel or effective access claim.
  A native record selector may also filter a native summary grid by one
  explicit group-by column whose source and generated column both have the
  exact single-Ref type pointing to the selector's verified ordinary table.
  The summary source column reference must resolve to that group-by column;
  generated `group` RefLists, other derived columns, custom-widget sources
  and cyclic summary links are excluded. Use the advertised stable
  target column ID. Clearing the link is supported.
- Calendar configuration accepts stable IDs for required Title/Start Date and
  optional End Date/All Day/Type mappings. Private native mapping refs remain
  internal and untargeted widget options are preserved.
- Existing custom-widget settings accept only bounded access and stable-column
  mappings, never URL/plugin identity or arbitrary widget-owned options.

Schema inputs accept only supported table/column metadata. Relation display uses only semantic `visibleColumnId`; native `visibleCol`, `displayCol` and helper references are never writable model inputs. Rename results report
the actual native resulting column ID. Explicit column rename verifies the
existing source identity and a fresh bounded identity snapshot before dispatch,
then correlates the acknowledged ID with the same native column reference and
preserved pre-existing neighboring IDs. Success adds
`persistedIdentityVerified:true`. Acknowledged but unverifiable results are
APPLIED with no verified postcondition; no blind replay. This checks identity,
not dependent formulas, ACL rewriting, rendering or atomic compare-and-swap.
Explicit `delete_table` reads bounded native table metadata under the same
credential before dispatch and again after acknowledgement. Unlike the public
table list, native metadata retains the private record identity of a censored
table with a blank name. Gia requires a unique visible target and two matching
preflight snapshots, and refuses unreadable, malformed, ambiguous or saturated
metadata before dispatch. The read bound is the configured read limit capped at
5001 (at most 5000 complete identities, or fewer under a lower configured cap).
Success adds `persistedIdentityVerified:true` only when both the original
native record identity and public table ID are absent in the complete
post-read. An acknowledged but unverifiable deletion is APPLIED without
verified postcondition; no blind replay. No new Owner requirement or model-facing
metadata access is introduced. Native summary and UI cascades are possible;
this verifies only target identity absence, not preservation of dependents,
effective authorization, or atomic compare-and-swap.
Explicit `delete_columns` uses the same bounded internal identity reader for
both native table and column metadata, retaining censored column record IDs
with blank names and zero parents. Both reads obey the same independent cap.
Before any dispatch it resolves the visible parent table and all requested
column IDs uniquely. Each sequential native DELETE requires a fresh matching
snapshot and the original target identity; after acknowledgement it verifies
the same parent identity and absence of the requested column's original ref
and table-local name, including prior verified targets. Success adds
`persistedIdentityVerified:true`. A pre-dispatch failure after earlier batches
preserves the verified prefix in the existing partial-write result; its failed
batch was not dispatched. Native dispatch uncertainty retains the existing
uncertain-write result. If acknowledgement is followed by failed verification,
`write_verification_failed` with `effectState:"APPLIED"` describes that
acknowledged batch, not the entire request; `completedBatches`,
`completedItems` and `confirmedEffects` describe the previously verified
prefix, `acknowledgedBatch` (one-based) and `acknowledgedItems` identify
the acknowledged but unverified batch, and `remainingBatches` /
`remainingItems` count the unattempted suffix. No blind replay or private
refs. These observations do not establish preservation of dependent state,
atomicity, or effective authorization.
Table/column PATCH results retain the
requested `targetTableIds`/`targetColumnIds` and add `updatedTables`/`updatedColumns`
mapping each target to its re-read native stable ID. Grist may canonicalize table
names or rename a column with its label. Gia correlates private metadata identities
before and after PATCH, refuses ambiguous pre-state, and reports an applied,
unverified, non-retryable outcome if resulting IDs cannot be resolved. The
ordinary table and column PATCH paths (without a specialized reference-display
plan) share explicit column rename's bounded identity preflight: resolve unique
positive safe-integer native refs, reject inventories over 5000 identities and
compare two matching identity snapshots before dispatch, independent of order.
Resulting ID correlation also refuses malformed or oversized inventories.
This checks observed identities, not all requested field values, native cascades,
effective authorization or atomic compare-and-swap. No raw metadata refs are
writable inputs or returned in these mappings.
Common Ref/RefList display updates re-resolve the bounded native plan before
dispatch, including source/target table and column identities and reference
type. After acknowledgement the same public endpoints and original private
identities must be observed, with the requested type, visible column and
source-table hidden display helper's native formula. Expanded inventory is
bounded to 1000 tables and 5000 columns, hidden source inventory to 5000
columns. The helper must be a native display formula column; native reuse
of a matching helper is permitted. Resulting-ID correlation uses the same
verified readback; expanded and hidden identities must agree for all updated
columns, including canonicalized ordinary PATCH targets. Present display
metadata in both projections must agree; omitted expanded helper fields are
not treated as contradictions. Missing or contradictory observations fail closed before
dispatch or report APPLIED after acknowledgement. No field-local display
mutation, rendering, effective access or atomic compare-and-swap is claimed.
ACL targets use one table and either all ordinary columns or 1–50 unique column
IDs, with 1–20 ordered rules. Table permissions are read/update/create/delete;
column permissions are read/update. Writable record/user comparisons accept only
built-in Email, UserID, Name, UserRef, Origin, IsLoggedIn with compatible types.
Typed LinkKey comparisons additionally accept one safe LinkKey name and one
same-table Text/Any stable record column; LinkKey values are never model inputs
or outputs. The `match_user` and `match_link_key` leaves may instead target the
proposed `newRec` row through `record: "newRec"`; such rules can only set create
and/or update permissions, never read/delete, and remain unverified as to effective
enforcement. The typed `column_change` leaf tests equality/inequality of `rec.<stableColumnId>` and `newRec.<sameStableColumnId>` for update-only permissions. Text, Choice, Int, Numeric and Bool columns are supported; both native operand orders normalize to one typed condition. It accepts no arbitrary literal, operand or raw formula and cannot set read, create or delete permissions. The `match_boolean` leaf accepts only an actual Bool column and a JSON boolean value, serializes to native `True` or `False`, and optionally uses `newRec` for create/update permissions (never read/delete). Both native literal operand orders normalize to the same typed leaf. The `user_access_membership` leaf accepts only `in|not_in` with two or three distinct built-in roles (`owner|editor|viewer`), serialized canonically as `user.Access in [OWNER, EDITOR]` or `not in`; order is normalized. No arbitrary strings, numbers or record-column membership. The `user_login_status` leaf supports only `user.IsLoggedIn ==/!= True/False`, with both native operand orders normalized and no arbitrary user properties. The `match_integer_flag` leaf accepts only exact JSON numeric `0` or `1` against an existing Int column, optionally with `newRec` for create/update; native operand orders normalize and arbitrary numeric/string literals remain unsupported. The `match_empty_text` leaf compares only an existing Text column with the empty string, without any model-facing literal field; its optional `newRec` context is create/update-only. No nonempty string or arbitrary numeric ACL literal is accepted. Finite boolean condition trees allow `all` / `any` (2–6 children)
and `not` over supported leaves, with at most 4 nesting levels, 20 total nodes
and a serialized native formula of at most 2,048 characters. Nested `everyone`
is invalid. Opaque or unsupported composite formulas remain protected.

The `user_attribute_flag` leaf references an existing normalized user
attribute and a native Bool field using `attributeName` and
`attributeColumnId`. Grist evaluates the native `user.<attribute>.<field>`
predicate. Use `not` to negate the flag. Gia verifies native parsed metadata
and tracks the attribute field as a schema dependency. Effective results require native evidence.

`record_in_user_attribute_ref_list` checks `in` or `not_in` against a verified
user attribute's native RefList. The row operand is `id` of the target table
or a stable Ref column targeting the same table as the RefList. Its optional
`newRec` operand is limited to create/update permissions. Both stable field
dependencies are tracked. Native testing supplies any access evidence.

Success-only mutation results do not forward arbitrary upstream response bodies.
Record-field, query-filter and custom-mapping dictionaries reject the own key
`__proto__` before parsing, rather than silently dropping it. Other ordinary
string keys and arbitrary nested cell values remain supported. Persisted custom
mappings containing this unsupported key are explicitly marked incomplete.
Schema verification failure distinguishes an acknowledged mutation from an uncertain
effect. UI creation retains a scalar `createdId`, or a bounded ordered `createdIds`
array for a complete acknowledged widget batch (including single-missing-item
reconciliation), only for normalized safe positive identities not present in the
complete observed native pre-write identity sets (`_grist_Views` and
`_grist_Views_section`, including non-navigation views and raw sections).
These internal identity sets are never exposed. Where creation already uses
a preflight re-read, the relevant native identity set must also be unchanged.
This is not atomic CAS or proof of identities outside the credential's observed
metadata.
Inconsistent, incomplete or ambiguous acknowledgement is
`UNCERTAIN`, without guessed creation IDs. An acknowledged creation with failed
readback is `APPLIED` with `postconditionVerified: false`; these IDs do not assert
that the requested UI or preservation postconditions hold. Existing-target
UI writes use the same acknowledged effect without creation IDs. For generic
widget updates, the native adapter distinguishes a nonempty acknowledged action
bundle from an empty differential plan; an unsuccessful readback without native
dispatch returns a redacted `operation_failed`, explicitly stating that no write
was dispatched and inspection is required before retry. Native response loss
remains uncertain. Partial and uncertain outcomes use explicit typed errors and
`retryWholeOperation: false`. An uncertain native write error (single request or batch) includes `status` when
its native cause is an HTTP 4xx/5xx response; the status is an observation,
not a no-effect or ACL-cause guarantee. Table/column seed reconciliation and
reciprocal reference creation retain that status in their existing structured
schema verification error when the write itself fails before acknowledgement;
a later readback failure does not become native write-response evidence.
Native response bodies remain private.
Error content is text-only to avoid validation against
a success output schema. No atomicity, effective confidentiality or automatic retry
guarantee is implied by a successful persisted-state verification.

Missing, malformed or duplicate page/widget identity metadata marks the UI
snapshot incomplete and prevents graph-dependent mutations, including widgets
whose view has no page and fields/filters whose parent section does not exist.
Native raw sections remain valid outside the page/widget graph. Column normalization
and mutation require unique stable IDs, document-wide unique column references
in a complete schema of at most 5000 columns, and agreement between a widget's
table ID and table reference. Ambiguous or oversized select-by schema produces no
advertised column links, marks existing column links incomplete and refuses writes.
ACL and navigation visibility resolution also reject duplicate metadata identities.

Read-back and internal fingerprints detect divergence; they do not provide native
compare-and-set, transaction isolation or simultaneous-writer guarantees.

### Native reciprocal references

`grist_inspect(action="reference_relation")` accepts documentId, tableId and
columnId. Owner-visible expanded native schema projects unbound or reciprocal
paired stored Ref/RefList columns on distinct ordinary tables, returning stable
target and counterpart IDs and cardinality types, not numeric metadata refs.
Unresolved or unsupported state is not a negative relation proof.
`grist_change_structure(action="ensure_reverse_reference")` accepts the same
identity, explicit targetTableId and confirmBidirectional:true. Requires native
Owner and doc:read, doc:write and doc.schema:write grants. Creates only through
Grist's AddReverseColumn on two verified empty ordinary tables in an
unrestricted bootstrap document (no custom ACL resources/rules or native
shares; the native legacy blank ACL seed is recognized). Grist chooses
the new visible RefList column ID, adds it to native views and may create its
display helper. Existing verified reciprocal pairs on that target replay as
no-op. Exact preflight and readback check emptiness, stable native mutual
references, unchanged bootstrap policy and preservation of preexisting visible
schema, not atomic CAS.
Native subsequent writes may propagate automatically in both directions;
no local relation engine, populated-table migration, cardinality change,
implicit relinking, detachment or effective-access claim.

The optional `pairs` argument to `reference_relation` contains one to eight
distinct explicit {sourceRecordId, targetRecordId} pairs. With the same native
Owner and doc:read authority, two deduplicated bounded current-credential
typed REST record reads classify each supplied pair in both directions:
`member`, `not_member`, `not_returned`, `censored`, `error` or `unknown`.
Only correctly typed native Ref/RefList values for the expected table
establish membership or non-membership. Missing rows do not prove absence.
No unrelated record IDs, raw cell values or error payloads are returned.
Unexpected or duplicate response rows, metadata divergence or failed reads
produce unknown qualification (403 is reported separately); an unpaired or
unsupported relation is not qualified. The two reads are not an atomic
snapshot and do not establish a propagation event, global consistency or
another user's effective access.

`grist_inspect(action="reference_relation_set",documentId,tableId,targetTableId,columnIds,pairs?)`
accepts 2–8 distinct public source column IDs and distinct explicit public
source and destination table IDs. The same Owner/read authority and native
relation projection apply. A projected destination conflicting with the
requested destination refuses the whole request. Unbound, incomplete or
unsupported columns retain their existing structural observations and are
not qualified. Returns `{documentId,tableId,targetTableId,observations:[...]}`
in request order. The optional same 1–8 distinct record pairs share one
typed read per endpoint and one metadata recheck across all verified
reciprocal columns; no eligible column means no row reads. Invalid shared
rows, failed reads or metadata divergence invalidate the eligible
qualifications together (403 remains distinct), not the independent
structural observations or unsupported statuses. No raw cells, private
refs, propagation event, global consistency or atomic snapshot claim.
The single-column action retains its existing response shape.

Populated creation remains unsupported: native reverse-column initialization
may recalculate across all target rows, and bounded visible observations
cannot establish a complete native migration or guarantee its effects.

### Native summary groups

`grist_inspect(action="summary_group",documentId,tableId,pairs?)` targets a
generated summary table, using native Owner and doc:read. It resolves the
stable ordinary source and complete public group-by column set (sorted by
stable ID, not widget order). No private metadata IDs are returned. Incomplete
or unsupported structure does not prove a grand total. The canonical native
`group` RefList calculation must be recognized before membership is qualified.
Optional pairs are one to eight distinct {sourceRecordId,targetRecordId}
objects, where targetRecordId denotes a row of the generated summary.
Both tables are read using bounded deduplicated current-credential typed REST
queries with hidden columns disabled. A source row must be returned before
qualifying its membership. Exact canonical native RefList values classify
member/not_member; missing, censored, erroneous or invalid rows/cells return
not_returned/censored/error/unknown, never negative membership by inference.
Unexpected or duplicate rows and metadata divergence fail closed. No unrelated
IDs, raw values or error payloads are returned. The reads are not atomic and
do not establish a grouping event, global consistency or another user's access.
List-valued grouping may place a row in multiple groups; Gia never evaluates
the grouping predicate. Use native summary creation/reconciliation and normal
source record edits for transformation. Existing regrouping and detachment
are not exposed: native actions can delete/remap fields, modify shared summary
tables and generate or populate new tables.
