import { isDeepStrictEqual } from "node:util";
import { validateRecordReconciliation, recordReconciliationSchema, readReconciliationValues,
  planRecordReconciliation, RecordReconciliationVerificationError, NativeRecordMatchConflictError, NativeRecordBatchMatchError, nativeMatchSupported, MAX_RECONCILIATION_COLUMNS, type RecordReconciliation, type RecordExpectation } from "./recordReconcile.js";
import { acknowledgedRecordIds, acknowledgedCreateOnlyIds, useNativeCreateOnly, readKeyedRecordSchema, readUniqueKeyRecord, readUniqueTextKeyRecords, seedKeyColumns, seedKeyTuple, compositeSeedKeySupported, nativeLookupValue, type SeedKey } from "./recordEnsure.js";
import { readReferenceRelation, referencePairRecordIds, classifyReferencePairs, type ReferenceRowPair } from "./referenceRelation.js";
import type { AuditLogger } from "../audit/auditLogger.js";
import type { AuthorizationService } from "../auth/authorizationService.js";
import type { GristCapability, Principal } from "../auth/principal.js";
import {
  getOperation,
  getRequiredCapability
} from "../operations/registry.js";
import {
  normalizeAccessRulesSnapshot,
  projectAccessRules,
  projectAccessPolicyCoverage,
  projectAccessRuleSchemaImpact,
  validAccessRuleChecks,
  type AccessRuleCheck,
  resolveAccessRuleMutation,
  resolveAccessRuleColumnRetarget,
  verifyAccessRuleColumnRetarget,
  resolveAccessRulePatch,
  type AccessRulePatchReplacement,
  verifyAccessRulePatch,
  resolveUserAttributeMutation,
  verifyAccessRuleMutation,
  verifyUserAttributeMutation,
  type AccessPolicyCoverageRequest,
  type AccessRuleInput,
  type AccessRuleMutationIntent,
  type AccessRuleTarget,
  type AccessRuleSchemaImpactTarget,
  type AccessUserAttributeTarget,
  type AccessUserAttributeDefinitionInput,
  type AccessRulesSnapshot
} from "./accessRules.js";
import { GristApiError, isUncertainGristEffect } from "./client.js";
import type {
  GristColumnSpec,
  GristColumnUpdate,
  GristTableSpec,
  GristTableUpdate,
  NewGristRecord,
  UpdateGristRecord
} from "./client.js";
import type { GristChartType } from "./chartTypes.js";
import { planGuardedChartConfig, verifyChartFieldPreservation, resolveChartAppearanceUpdate, type ChartConfigInput, type ChartAppearanceInput } from "./chartConfig.js";
import {
  planGuardedCalendarConfig,
  sameCalendarConfig,
  type CalendarConfigInput
} from "./calendarConfig.js";
import {
  planGuardedCardLayout,
  type CardLayoutUpdateInput
} from "./cardLayout.js";
import {
  resolveCustomWidgetSettingsUpdate,
  sameJsonValue,
  type CustomWidgetSettingsUpdateInput
} from "./customWidgetSettingsUpdate.js";
import {
  resolveGridOptionsUpdate, inspectFrozenColumns, inspectGridRowHeight,
  type GridOptionsUpdateInput
} from "./gridOptions.js";
import {
  resolvePageLayoutUpdate, guardPageLayout,
  type PageLayoutUpdateInput
} from "./pageLayout.js";
import {
  normalizePageOrderSnapshot,
  resolvePageOrderUpdate,
  resolvePageNestingUpdate,
  resolvePageUnnestUpdate,
  samePageOrderSnapshot,
  type PageOrderSnapshot
} from "./pageOrder.js";
import {
  findSummaryTableRef,
  resolveSummaryCreationPlan,
  verifySummaryCreation,
  withNativeSummaryColumns, readNativeSummaryGroup, classifySummaryMembership,
  hasSummaryDrillDownCandidate, summaryDrillDownGroups, type SummaryDrillDownGroups
} from "./summaryTables.js";
import {
  assertDirectSelectByAllowed,
  resolveColumnSelectByAllowed,
  type ColumnSelectByInput
} from "./selectBy.js";
import { planFormOptions, readFormColumnOptions, readFormFieldOptions, type FormOptionsUpdate } from "./formOptions.js";
import { inspectChoiceColumn, readChoiceColumnState, planAppendChoiceOptions, planReorderChoiceOptions, planSetChoiceColors, planRemoveChoiceOption, type ChoiceColors } from "./choiceOptions.js";
import { inspectFieldPresentation, readFieldPresentation, readFieldOwnership, inspectFieldOwnership,
  planFieldOwnership, finishPresentationPlan, planGuardedPresentation, type FieldPresentationChange, type PresentationState, type PresentationPlan } from "./presentationOptions.js";
import { inspectFormatColumn, readFormatColumnState, planFormatUpdate, type FormatUpdate } from "./formatOptions.js";
import { inspectAppearanceColumn, readAppearanceColumnState, planAppearanceUpdate, type AppearanceUpdate } from "./appearanceOptions.js";
import type { DropdownConditionInput } from "./configuredColumns.js";
import { planGuardedDropdownCondition, readDropdownConditionSnapshot } from "./dropdownConditionUpdate.js";
import { PUBLIC_FORMULA_COLUMN_ID, inspectColumnFormulas, planColumnFormulaReplacements, verifyColumnFormulaReplacements, type FormulaReplacement, type ColumnFormulaKind, type TriggerRecalculation, type FormulaExpectation } from "./columnFormulaReplacement.js";
import { assertCalculationRecordIds, classifyNativeCalculation, observeNativeCalculation, observeNativeResult, selectNativeRows, projectNativeExpectations, validCalculationExpectations, type CalculationExpectation } from "./nativeCalculation.js";
import { inspectNativeStyleRules, readStyleMutationState, planStyleMutation, exclusiveStyleHelper,
  styleCalculationTargets, validStyleInspectionTargets,
  type StyleTarget, type StyleIntent, type StylePatch, type ColumnStyleInput, type NativeStyleInput } from "./styleRules.js";
import { planOwnerSchemaGuard, verifyOwnerSchemaGuard } from "./schemaEditGuard.js";
import { resolveFormLayoutUpdate, type FormLayoutInput } from "./formLayout.js";
import { planFormPublication, planFormUnpublication, readNativeFormPageLinkId, readNativeFormPageShare } from "./formPublication.js";
import { DocumentContextService } from "./documentContext.js";
import { inspectColumnDependencies, inspectRawRowStyleDependencies } from "./schemaDependencies.js";
import { emptyUiColumnDependencies, inspectUiColumnDependencies } from "./uiColumnDependencies.js";
import { DocumentUiService, NATIVE_UI_IDENTITIES, type DocumentUiContext, type GristPageWidget } from "./documentUi.js";
import {
  projectPublicColumns,
  projectPublicPage,
  projectPublicWidget,
  projectPublicTables
} from "./publicMetadata.js";
import {
  PartialBatchError,
  SchemaWriteVerificationError,
  UncertainWriteError,
  type DocumentMetadataUpdateInput,
  type GristService,
  type QueryRecordsOptions
} from "./service.js";
import {
  GristUiActionsAdapter,
  UiWriteVerificationError,
  NATIVE_WIDGET_TYPES,
  type NativeWidgetType
} from "./uiActionsAdapter.js";
import {
  resolveWidgetSort,
  type ResolvedWidgetSortSpec,
  type WidgetSortInput
} from "./widgetSort.js";
import { existingWidgetFields } from "./widgetFields.js";
import { approvedWidgets, assertTrustedWidgetSelectBySource, matchesTrustedWidgetSelection,
  planTrustedWidgetInstall, planTrustedWidgetReferences,
  planTrustedWidgetRevisionUpdate, type TrustedWidgetReferences } from "./trustedWidgetInstall.js";
import {
  resolveWidgetFieldsUpdate, validGuardedFieldOrder, guardWidgetFieldOrder, nativeFieldStateWithoutPosition,
  type WidgetFieldUpdateInput
} from "./widgetFields.js";
import {
  resolveWidgetFiltersUpdate,
  verifyWidgetFiltersUpdate, validGuardedFilterTargets, hasWidgetFilterChanges,
  type WidgetFilterUpdateInput
} from "./widgetFilters.js";

export interface PageWidgetUpdateInput {
  title?: string;
  description?: string;
  chartType?: GristChartType;
  chartConfig?: ChartConfigInput;
  expectedChartConfig?: ChartConfigInput;
  chartAppearance?: ChartAppearanceInput;
  expectedChartAppearance?: ChartAppearanceInput;
  sort?: readonly WidgetSortInput[] | null;
  expectedSort?: readonly WidgetSortInput[] | null;
  selectBy?: (ColumnSelectByInput & { trustedSourceKey?: string | undefined }) | null;
  customWidgetSettings?: CustomWidgetSettingsUpdateInput;
  calendarConfig?: CalendarConfigInput;
  expectedCalendarConfig?: CalendarConfigInput;
  gridOptions?: GridOptionsUpdateInput;
  visibleFields?: readonly WidgetFieldUpdateInput[];
  expectedVisibleFieldOrder?: readonly string[];
  cardLayout?: CardLayoutUpdateInput;
  expectedCardLayout?: CardLayoutUpdateInput;
  filters?: readonly WidgetFilterUpdateInput[];
  expectedFilters?: readonly WidgetFilterUpdateInput[];
}

const SECTION_FIELDS_METADATA = Symbol("sectionFieldsMetadata");
const FILTERS_METADATA = Symbol("filtersMetadata");

type CompletenessAwareDocumentUiContext = DocumentUiContext & {
  metadataSnapshotIncomplete?: true;
  navigationNormalizationIncomplete?: true;
  [SECTION_FIELDS_METADATA]?: unknown;
  [FILTERS_METADATA]?: unknown;
};

function sameSortSpec(
  actual: unknown,
  expected: readonly ResolvedWidgetSortSpec[]
): boolean {
  return (
    Array.isArray(actual) &&
    actual.length === expected.length &&
    actual.every((value, index) => value === expected[index])
  );
}

function assertPublicTableId(tableId: string): void {
  if (!tableId.trim()) {
    throw new Error("Table ID must not be empty.");
  }
  if (tableId.startsWith("_grist_")) {
    throw new Error(
      "Grist metadata tables are internal to the bridge; use the semantic document/page/widget inspection operations instead."
    );
  }
}

function assertPublicTableUpdates(tables: readonly GristTableUpdate[]): void {
  for (const table of tables) {
    assertPublicTableId(table.id);
    const renamedTableId = table.fields.tableId;
    if (typeof renamedTableId === "string") {
      assertPublicTableId(renamedTableId);
    }
  }
}

function metadataResponseReachedLimit(value: unknown, limit: number): boolean {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const source = (value as Record<string, unknown>).records;
  return Array.isArray(source) && source.length >= limit;
}

function assertCompleteUiSnapshot(context: CompletenessAwareDocumentUiContext): void {
  if (!context.metadataSnapshotIncomplete) return;
  throw new Error(
    "Grist UI metadata snapshot reached the configured read limit or is malformed, unavailable or ambiguous; refusing a UI mutation that requires the complete page/widget graph."
  );
}

// Only complete, normalized acknowledgements with new identities can support
// recovery. A returned existing ID is not proof of a creation.
function acknowledgedNewUiIds(
  before: DocumentUiContext,
  kind: "views" | "sections",
  ids: number[],
  count: number
): number[] | undefined {
  const old = before[NATIVE_UI_IDENTITIES]?.[kind];
  return old && !before.metadataSnapshotIncomplete &&
    ids.length === count && count >= 1 && count <= 8 && new Set(ids).size === count &&
    ids.every(id => Number.isSafeInteger(id) && id > 0 && !old.has(id)) ? ids : undefined;
}

// The native identity sets are intentionally non-enumerable; ordinary deep
// comparison of the public UI graph does not include them.
function sameUiCreationSnapshot(
  before: DocumentUiContext, fresh: DocumentUiContext, kind: "views" | "sections"
): boolean {
  const prior = before[NATIVE_UI_IDENTITIES]?.[kind];
  const current = fresh[NATIVE_UI_IDENTITIES]?.[kind];
  return prior !== undefined && current !== undefined &&
    !before.metadataSnapshotIncomplete && !fresh.metadataSnapshotIncomplete &&
    isDeepStrictEqual(prior, current) && isDeepStrictEqual(before, fresh);
}

function exposeUiSnapshotCompleteness(
  value: unknown,
  context: CompletenessAwareDocumentUiContext
): unknown {
  if (!context.metadataSnapshotIncomplete) return value;
  if (value === null || typeof value !== "object" || Array.isArray(value)) return value;
  return {
    ...(value as Record<string, unknown>),
    metadataSnapshotIncomplete: true
  };
}

type DocumentGrantUser = {
  id: number;
  email: string;
  access: string | null;
  parentAccess?: string | null | undefined;
  isMember?: boolean | null | undefined;
};
/** Exact individual only; never let native share delta accept public pseudo-identities. */
function assertIndividualGrantEmail(email: string): void {
  if (!/^[a-z0-9][a-z0-9._%+-]{0,63}@[a-z0-9][a-z0-9.-]{0,190}\.[a-z]{2,24}$/.test(email) ||
      ["everyone@getgrist.com", "anonymous@getgrist.com", "previewer@getgrist.com", "support@getgrist.com"].includes(email)) {
    throw new Error("A normalized, explicit individual email is required.");
  }
}

function documentGrantSnapshot(raw: unknown): {
  maxInheritedRole: unknown; users: DocumentGrantUser[];
} {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Native Grist sharing snapshot is unavailable.");
  }
  const root = raw as Record<string, unknown>;
  if (!Array.isArray(root.users) || root.users.length > 1000) {
    throw new Error("Native Grist sharing snapshot is incomplete or exceeds its limit.");
  }
  const users: DocumentGrantUser[] = [];
  const seen = new Set<string>();
  const seenIds = new Set<number>();
  for (const entry of root.users) {
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
      throw new Error("Native Grist sharing entry is malformed.");
    }
    const row = entry as Record<string, unknown>;
    if (!Number.isSafeInteger(row.id) || (row.id as number) < 1 ||
        typeof row.email !== "string" || !row.email ||
        typeof row.access !== "string" && row.access !== null ||
        row.parentAccess !== undefined &&
          typeof row.parentAccess !== "string" && row.parentAccess !== null ||
        row.isMember !== undefined && row.isMember !== null &&
          typeof row.isMember !== "boolean") {
      throw new Error("Native Grist sharing identity or role is incomplete.");
    }
    const canonical = row.email.toLowerCase();
    if (seen.has(canonical) || seenIds.has(row.id as number)) {
      throw new Error("Duplicate native sharing identity; refusing modification.");
    }
    seen.add(canonical);
    seenIds.add(row.id as number);
    users.push({
      id: row.id as number, email: canonical, access: row.access as string | null,
      ...(row.parentAccess !== undefined
        ? { parentAccess: row.parentAccess as string | null } : {}),
      ...(row.isMember !== undefined
        ? { isMember: row.isMember as boolean | null } : {})
    });
  }
  return { maxInheritedRole: root.maxInheritedRole, users };
}

export class DocumentBootstrapVerificationError extends Error {
  constructor(
    public readonly createdDocumentId: string,
    message: string
  ) {
    super(
      `Grist created document "${createdDocumentId}", but Gia could not verify that it is currently authorized in the requested destination workspace: ${message} Do not retry the creation by name and do not delete a guessed document automatically.`
    );
    this.name = "DocumentBootstrapVerificationError";
  }
}

export class AuthorizedGristService {
  private readonly documentContext = new DocumentContextService();
  private readonly documentUi = new DocumentUiService();

  constructor(
    private readonly inner: GristService,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditLogger,
    private readonly principal: Principal,
    private readonly uiActions: GristUiActionsAdapter
  ) {}

  get maxReadRecords(): number {
    return this.inner.maxReadRecords;
  }

  get maxWriteRecords(): number {
    return this.inner.maxWriteRecords;
  }

  get writeBatchRecords(): number {
    return this.inner.writeBatchRecords;
  }

  get maxSchemaItems(): number {
    return this.inner.maxSchemaItems;
  }

  async listWorkspaces(): Promise<unknown> {
    const definition = getOperation("list_workspaces");
    const capability = getRequiredCapability(definition.name);
    const requestId = this.audit.nextRequestId();
    const started = Date.now();
    try {
      const workspaces = (
        await this.authorization.listWorkspaces(this.principal, capability)
      ).map(({ org, workspace }) => ({
        org: { id: org.id, name: org.name, domain: org.domain },
        workspace: {
          id: workspace.id,
          name: workspace.name,
          access: workspace.access
        }
      }));
      this.audit.record({
        requestId,
        principal: this.principal.id,
        transport: this.principal.transport,
        operation: definition.name,
        capability,
        status: "success",
        durationMs: Date.now() - started
      });
      return { workspaces };
    } catch (error) {
      this.auditFailure(
        requestId,
        started,
        definition.name,
        capability,
        undefined,
        error
      );
      throw error;
    }
  }

  async listDocuments(): Promise<unknown> {
    const definition = getOperation("list_documents");
    const capability = getRequiredCapability(definition.name);
    const requestId = this.audit.nextRequestId();
    const started = Date.now();
    try {
      const documents = (
        await this.authorization.listDocuments(this.principal, capability)
      ).map(({ org, workspace, document }) => ({
        org: { id: org.id, name: org.name, domain: org.domain },
        workspace: {
          id: workspace.id,
          name: workspace.name,
          access: workspace.access
        },
        document
      }));
      this.audit.record({
        requestId,
        principal: this.principal.id,
        transport: this.principal.transport,
        operation: definition.name,
        capability,
        status: "success",
        durationMs: Date.now() - started
      });
      return { documents };
    } catch (error) {
      this.auditFailure(
        requestId,
        started,
        definition.name,
        capability,
        undefined,
        error
      );
      throw error;
    }
  }

  async inspectDocument(documentIdOrUrl: string): Promise<unknown> {
    return this.execute("inspect_document", documentIdOrUrl, undefined, async (id) => {
      const [document, tableResponse] = await Promise.all([
        this.inner.getDocumentMetadata(id),
        this.inner.listTables(id, { expandColumns: true })
      ]);
      const ui = await this.loadDocumentUi(id, tableResponse, true, true);
      const navigation = await this.inspectNavigation(id);
      if ("navigationNormalizationIncomplete" in navigation) {
        ui.navigationNormalizationIncomplete = true;
      }
      const context = this.documentContext.build(id, tableResponse, ui);
      return {
        ...(context as Record<string, unknown>),
        document,
        ...navigation
      };
    });
  }

  async inspectStyleRules(
    documentIdOrUrl: string, tableId: string, columnId?: string,
    widgetId?: number, includeDependencies = false, recordIds?: readonly number[]
  ): Promise<unknown> {
    const {documentId,observations}=await this.readStyleRuleSet(documentIdOrUrl,tableId,
      [{columnId,widgetId}],includeDependencies,recordIds);
    return {documentId,tableId,...observations[0]!};
  }

  async inspectStyleRuleSet(documentIdOrUrl:string,tableId:string,targets:readonly Omit<StyleTarget,"tableId">[],
    includeDependencies=false,recordIds?:readonly number[]):Promise<unknown>{
    if(!PUBLIC_FORMULA_COLUMN_ID.test(tableId)||!validStyleInspectionTargets(targets))
      throw Error("Provide two to eight distinct public style owners on one ordinary table.");
    return this.readStyleRuleSet(documentIdOrUrl,tableId,targets,includeDependencies,recordIds);
  }

  private async readStyleRuleSet(documentIdOrUrl:string,tableId:string,targets:readonly Omit<StyleTarget,"tableId">[],
    includeDependencies:boolean,recordIds?:readonly number[]) {
    return this.execute("inspect_style_rules", documentIdOrUrl, undefined, async id => {
      assertPublicTableId(tableId);
      // Conditional helpers remain private to a fresh native Owner.
      await this.inner.assertDocumentOwner(id);
      const limit=this.inner.maxReadRecords>0?this.inner.maxReadRecords:5000;
      const read=()=>this.loadPresentationMetadata(id,limit,
        targets.some(t=>t.columnId===undefined||t.widgetId!==undefined),targets.some(t=>t.widgetId!==undefined));
      const before=await read();
      const observations=targets.map(({columnId,widgetId})=>({
        ...(widgetId!==undefined?{columnId,widgetId,scope:"field"}:
          columnId!==undefined?{columnId,scope:"column"}:{scope:"raw_row"}),
        ...inspectNativeStyleRules(before.tables,before.columns,before.sections,before.fields,
          tableId,columnId,widgetId,limit,includeDependencies,targets.length>1)
      }));
      const base={documentId:id,tableId,observations};
      if(recordIds===undefined)return base;
      assertCalculationRecordIds(recordIds,limit);
      const selected=targets.map(target=>styleCalculationTargets(before,{tableId,...target},limit));
      const qualified=selected.some(target=>target?.helperIds.length)?await observeNativeResult(async()=>{
        const response=await this.inner.queryRecords(id,tableId,{
          filter:{id:[...recordIds]},limit:recordIds.length,hidden:true,cellFormat:"typed"
        });
        const rowsByTarget=selected.map(target=>target?.helperIds.length
          ?classifyNativeCalculation(response,recordIds,target.helperIds):undefined);
        if(selected.some((target,index)=>target?.helperIds.length&&!rowsByTarget[index]))return undefined;
        return {rowsByTarget};
      },read,before):undefined;
      return {...base,observations:observations.map((observation,index)=>{
        const target=selected[index];
        const context={channel:"native_rest_api",identity:"current_grist_credential",
          renderingQualified:false,recordIds,...(target?{source:target.source}:{})};
        const calculation=!target?{status:"unsupported"}:!target.helperIds.length?{status:"no_rules"}:
          qualified?.status==="observed"?{status:"observed",rows:qualified.rowsByTarget[index]}:
          {status:qualified?.status??"unknown"};
        return {...observation,calculation:{...context,...calculation}};
      })};
    });
  }

  private async readSummaryState(id:string,visibleResponse?:unknown) {
    const limit=this.inner.maxReadRecords>0?this.inner.maxReadRecords:5000;
    const [visible,columns]=await Promise.all([
      visibleResponse===undefined?this.inner.listTables(id,{expandColumns:true}):Promise.resolve(visibleResponse),
      this.inner.queryRecords(id,"_grist_Tables_column",{limit,hidden:true})
    ]);
    return {visible,complete:withNativeSummaryColumns(visible,columns,limit)};
  }

  async inspectSummaryGroup(documentIdOrUrl:string,tableId:string,pairs?:readonly ReferenceRowPair[]):Promise<unknown>{
    return this.execute("inspect_summary_group",documentIdOrUrl,undefined,async id=>{
      assertPublicTableId(tableId);
      if(!PUBLIC_FORMULA_COLUMN_ID.test(tableId))throw Error("Public stable table ID required.");
      await this.inner.assertDocumentOwner(id);
      const limit=this.inner.maxReadRecords>0?this.inner.maxReadRecords:5000;
      const ids=pairs===undefined?undefined:referencePairRecordIds(pairs,limit);
      const read=()=>this.readSummaryState(id);
      const before=await read(),group=readNativeSummaryGroup(before.visible,before.complete,tableId);
      const base={documentId:id,tableId,...group};
      if(!ids||pairs===undefined)return base;
      const context={channel:"native_rest_api",identity:"current_grist_credential",atomicSnapshot:false,
        groupingEventQualified:false};
      if(group.status!=="observed"||!group.nativeGroupSupported)
        return {...base,qualification:{...context,status:"unsupported"}};
      const readRows=(table:string,recordIds:number[])=>this.inner.queryRecords(id,table,{
        filter:{id:recordIds},limit:recordIds.length,hidden:false,cellFormat:"typed"
      });
      const observed=await observeNativeResult(async()=>{
        const [source,summary]=await Promise.all([
          readRows(group.sourceTableId,ids.sourceIds),readRows(tableId,ids.targetIds)
        ]);
        const results=classifySummaryMembership(source,summary,group.sourceTableId,pairs,limit);
        return results?{pairs:results}:undefined;
      },read,before);
      return {...base,qualification:{...context,...observed}};
    });
  }

  async inspectReferenceRelation(documentIdOrUrl:string,tableId:string,columnId:string,pairs?:readonly ReferenceRowPair[]):Promise<unknown>{
    const {documentId,observations}=await this.readReferenceRelationSet(documentIdOrUrl,tableId,[columnId],pairs);
    return {documentId,tableId,...observations[0]!};
  }

  async inspectReferenceRelationSet(documentIdOrUrl:string,tableId:string,targetTableId:string,
    columnIds:readonly string[],pairs?:readonly ReferenceRowPair[]):Promise<unknown>{
    if(!Array.isArray(columnIds)||columnIds.length<2||columnIds.length>8||
      !PUBLIC_FORMULA_COLUMN_ID.test(targetTableId)||tableId===targetTableId)
      throw Error("Provide two to eight distinct public reference columns and distinct public endpoint tables.");
    return {...await this.readReferenceRelationSet(documentIdOrUrl,tableId,columnIds,pairs,targetTableId),targetTableId};
  }

  private async readReferenceRelationSet(documentIdOrUrl:string,tableId:string,columnIds:readonly string[],
    pairs?:readonly ReferenceRowPair[],expectedTargetTableId?:string){
    return this.execute("inspect_reference_relation",documentIdOrUrl,undefined,async id=>{
      assertPublicTableId(tableId);
      if(!PUBLIC_FORMULA_COLUMN_ID.test(tableId)||Array.from(columnIds).some(columnId=>
        typeof columnId!=="string"||!PUBLIC_FORMULA_COLUMN_ID.test(columnId))||
        new Set(columnIds).size!==columnIds.length)throw Error("Distinct public stable IDs required.");
      await this.inner.assertDocumentOwner(id);
      const limit=this.inner.maxReadRecords>0?this.inner.maxReadRecords:5000;
      const ids=pairs===undefined?undefined:referencePairRecordIds(pairs,limit);
      const read=()=>this.inner.listTables(id,{expandColumns:true});
      const before=await read();
      const relations=columnIds.map(columnId=>readReferenceRelation(before,tableId,columnId));
      if(expectedTargetTableId!==undefined&&relations.some(relation=>
        "targetTableId" in relation&&relation.targetTableId!==expectedTargetTableId))
        throw Error("Reference relation has a conflicting destination table.");
      const observations=relations.map((relation,index)=>({columnId:columnIds[index]!,...relation}));
      const base={documentId:id,tableId,observations};
      if(!ids||pairs===undefined)return base;
      const context={channel:"native_rest_api",identity:"current_grist_credential",
        propagationEventQualified:false,atomicSnapshot:false};
      const eligible=relations.find(relation=>relation.status==="paired");
      const readRows=(table:string,recordIds:number[])=>this.inner.queryRecords(id,table,{
        filter:{id:recordIds},limit:recordIds.length,hidden:false,cellFormat:"typed"
      });
      const observed=eligible?.status==="paired"?await observeNativeResult(async()=>{
        const [source,target]=await Promise.all([
          readRows(tableId,ids.sourceIds),readRows(eligible.targetTableId,ids.targetIds)
        ]);
        const pairsByColumn=relations.map((relation,index)=>relation.status==="paired"
          ?classifyReferencePairs(source,target,tableId,columnIds[index]!,relation,pairs,limit):undefined);
        if(relations.some((relation,index)=>relation.status==="paired"&&!pairsByColumn[index]))return undefined;
        return {pairsByColumn};
      },read,before):undefined;
      return {...base,observations:observations.map((observation,index)=>({
        ...observation,qualification:{...context,...(observation.status!=="paired"?{status:"unsupported"}:
          observed?.status==="observed"?{status:"observed",pairs:observed.pairsByColumn[index]}:
          {status:observed?.status??"unknown"})}
      }))};
    });
  }

  async ensureReverseReference(documentIdOrUrl:string,tableId:string,columnId:string,targetTableId:string,confirmBidirectional:true):Promise<unknown>{
    return this.execute("ensure_reverse_reference",documentIdOrUrl,1,async id=>{
      if(confirmBidirectional!==true)throw Error("Explicit bidirectional reference confirmation required.");
      for(const capability of ["doc:read","doc:write"] as const)await this.authorization.assertDocumentAllowed(this.principal,id,capability);
      return this.inner.ensureReverseReference(id,tableId,columnId,targetTableId);
    });
  }

  async inspectColumnDependencies(documentIdOrUrl: string, tableId: string, columnId: string): Promise<unknown> {
    const {documentId,observations}=await this.readColumnDependencySet(documentIdOrUrl,[{tableId,columnId}]);
    return {documentId,...observations[0]!};
  }

  async inspectColumnDependencySet(documentIdOrUrl:string,targets:readonly {tableId:string;columnId:string}[]):Promise<unknown>{
    if(!Array.isArray(targets)||targets.length<2||targets.length>8)
      throw Error("Provide two to eight distinct public column targets.");
    return this.readColumnDependencySet(documentIdOrUrl,targets);
  }

  private async readColumnDependencySet(documentIdOrUrl:string,targets:readonly {tableId:string;columnId:string}[]){
    return this.execute("inspect_column_dependencies", documentIdOrUrl, undefined, async id => {
      if(targets.some(target=>!target||typeof target.tableId!=="string"||typeof target.columnId!=="string"||
          !PUBLIC_FORMULA_COLUMN_ID.test(target.tableId)||!PUBLIC_FORMULA_COLUMN_ID.test(target.columnId))||
        new Set(targets.map(({tableId,columnId})=>JSON.stringify([tableId,columnId]))).size!==targets.length)
        throw Error("Distinct public stable column targets required.");
      await this.inner.assertDocumentOwner(id);
      const limit = this.inner.maxReadRecords > 0 ? this.inner.maxReadRecords : 5000;
      const visible = await this.inner.listTables(id,{expandColumns:true});
      // Independently unavailable summary evidence must not hide visible references.
      const nativeColumns = await this.inner.queryRecords(id,"_grist_Tables_column",{limit,hidden:true})
        .catch(() => undefined);
      // Validate every target against the same visible inventory before acquiring UI metadata.
      const schema = targets.map(({tableId,columnId})=>
        inspectColumnDependencies(visible,nativeColumns,limit,tableId,columnId));
      const uiLimit = Math.min(limit, 5000);
      const [pages,views,sections,fields,filters,nativeTables] = await Promise.all([
        "_grist_Pages", "_grist_Views", "_grist_Views_section",
        "_grist_Views_section_field", "_grist_Filters", "_grist_Tables"
      ].map(table => this.inner.queryRecords(id,table,{limit:uiLimit,hidden:true})
        .catch(() => undefined)));
      const observations=targets.map(({tableId,columnId},index)=>{
        const rawRowStyleLexical=inspectRawRowStyleDependencies(visible,nativeTables,nativeColumns,
          sections,uiLimit,tableId,columnId);
        let ui=emptyUiColumnDependencies(true);
        try {
          ui=inspectUiColumnDependencies(this.documentUi,id,visible,
            {pages,views,sections,fields,filters,nativeColumns},uiLimit,tableId,columnId);
        } catch {
          // An unavailable UI observation cannot erase verified schema evidence.
        }
        return {tableId,columnId,...schema[index]!,...ui,rawRowStyleLexical};
      });
      return {documentId:id,observations};
    });
  }

  async inspectColumnFormula(
    documentIdOrUrl: string, tableId: string, columnId: string,
    includeDependencies = false, recordIds?: readonly number[]
  ): Promise<unknown> {
    const result = await this.inspectColumnFormulas(
      documentIdOrUrl, tableId, [columnId], includeDependencies, recordIds);
    const base = {documentId:result.documentId,tableId:result.tableId,...result.columns[0]!};
    if (!("calculation" in result)) return base;
    const {columnIds: _columns, ...legacy} = result.calculation;
    return {...base, calculation: legacy};
  }

  async inspectColumnFormulas(
    documentIdOrUrl: string, tableId: string, columnIds: readonly string[],
    includeDependencies = false, recordIds?: readonly number[],
    expectations?:readonly CalculationExpectation[]
  ) {
    return this.execute("inspect_column_formula", documentIdOrUrl, undefined, async id => {
      assertPublicTableId(tableId);
      await this.inner.assertDocumentOwner(id);
      const limit = this.inner.maxReadRecords > 0 ? this.inner.maxReadRecords : 5000;
      if (recordIds !== undefined) assertCalculationRecordIds(recordIds, limit);
      if (expectations!==undefined&&!validCalculationExpectations(expectations,recordIds,columnIds))
        throw Error("Provide distinct supported expectations for explicitly selected record and column IDs.");
      const read = () => this.inner.listColumns(id, tableId, {hidden:false});
      const before = await read();
      const columns = inspectColumnFormulas(before, columnIds, limit, includeDependencies)
        .map(({columnId, observation}) => ({columnId, ...observation}));
      const base = {documentId:id,tableId,columns};
      if (recordIds === undefined) return base;
      const eligible = columns.filter(column => column.status === "observed" &&
        column.formulaKind !== "data").map(column => column.columnId);
      const context = {channel:"native_rest_api",identity:"current_grist_credential",
        triggerEventQualified:false,recordIds,columnIds:eligible};
      if (eligible.length === 0) {
        return {...base,calculation:{...context,status:"unsupported"}};
      }
      const calculation = await observeNativeCalculation(() => this.inner.queryRecords(id, tableId, {
        filter:{id:[...recordIds]},limit:recordIds.length,hidden:false,cellFormat:"typed"
      }), read, before, recordIds, eligible, expectations);
      return {...base,calculation:{...context,...calculation}};
    });
  }

  private async readAccessInspection(id:string) {
    await this.inner.assertDocumentOwner(id);
    const snapshot=await this.loadAccessRulesSnapshot(id,true);
    // Native shares can generate rules outside the persisted ACL tables.
    // Observe only presence, never share identifiers, options or public keys.
    let shareMetadataObservation: "row_observed" | "empty_result" | "unknown" = "unknown";
    try {
      const response = await this.inner.queryRecords(id, "_grist_Shares", { limit: 1, hidden: true });
      const rows = (response as {records?: unknown} | null)?.records;
      if (Array.isArray(rows)) {
        if (rows.length === 0) shareMetadataObservation = "empty_result";
        else if (rows.length === 1 && Number.isSafeInteger(rows[0]?.id) && rows[0].id > 0) {
          shareMetadataObservation = "row_observed";
        }
      }
    } catch {
      // Unavailable share metadata does not erase independently read ACLs.
    }
    return {snapshot,sharePolicyContext:{metadataObservation:shareMetadataObservation,effectiveRulesObserved:false as const}};
  }

  async inspectAccessRules(
    documentIdOrUrl: string,
    schemaImpact?: AccessRuleSchemaImpactTarget,
    policyCoverage?: AccessPolicyCoverageRequest
  ): Promise<unknown> {
    return this.execute("inspect_access_rules", documentIdOrUrl, undefined, async (id) => {
      const {snapshot,sharePolicyContext}=await this.readAccessInspection(id);
      return {
        documentId: id,
        ...(projectAccessRules(snapshot) as Record<string, unknown>),
        sharePolicyContext,
        ...(schemaImpact ? { schemaChangeImpact: projectAccessRuleSchemaImpact(snapshot, schemaImpact) } : {}),
        ...(policyCoverage ? { policyCoverage: projectAccessPolicyCoverage(snapshot, policyCoverage) } : {})
      };
    });
  }

  async inspectAccessRuleChecks(documentIdOrUrl:string,checks:readonly AccessRuleCheck[]):Promise<unknown>{
    return this.execute("inspect_access_rules",documentIdOrUrl,undefined,async id=>{
      if(!validAccessRuleChecks(checks))throw Error("Provide one to eight distinct public structural ACL checks.");
      const {snapshot,sharePolicyContext}=await this.readAccessInspection(id);
      const observations=checks.map(check=>check.kind==="schema_impact"
        ? {kind:check.kind,observation:projectAccessRuleSchemaImpact(snapshot,check.target)}
        : {kind:check.kind,observation:projectAccessPolicyCoverage(snapshot,check)});
      return {documentId:id,sharePolicyContext,observations};
    });
  }

  async getPages(documentIdOrUrl: string): Promise<unknown> {
    return this.execute("get_pages", documentIdOrUrl, undefined, async (id) => {
      const ui = await this.loadDocumentUi(id);
      const navigation = await this.inspectNavigation(id);
      const projected = exposeUiSnapshotCompleteness(
        this.documentUi.listPages(ui),
        ui
      );
      return {
        ...(projected as Record<string, unknown>),
        ...navigation
      };
    });
  }

  async getPageWidgets(documentIdOrUrl: string, pageId: number): Promise<unknown> {
    if (!Number.isInteger(pageId) || pageId < 1) {
      throw new Error("Grist page ID must be a positive integer.");
    }
    return this.execute("get_page_widgets", documentIdOrUrl, undefined, async (id) => {
      const tableResponse = await this.inner.listTables(id, { expandColumns: true });
      const ui = await this.loadDocumentUi(id, tableResponse, true, true);
      const fields = ui[SECTION_FIELDS_METADATA];
      const metadataLimit = this.inner.maxReadRecords || 5000;
      let summaryGroups:SummaryDrillDownGroups|undefined;
      const grids=ui.pages.find(page=>page.id===pageId)?.widgets.filter(widget=>widget.type==="record")??[];
      try {
        if(hasSummaryDrillDownCandidate(tableResponse,grids.map(widget=>widget.tableRef))) {
          await this.inner.assertDocumentOwner(id);
          const state=await this.readSummaryState(id,tableResponse);
          summaryGroups=summaryDrillDownGroups(state.visible,state.complete);
        }
      } catch {
        // Unavailable group provenance does not suppress existing direct links.
      }
      return exposeUiSnapshotCompleteness(
        this.documentUi.getPageWidgets(
          ui, pageId, tableResponse,
          fields && !metadataResponseReachedLimit(fields, metadataLimit) ? fields : undefined,
          summaryGroups
        ),
        ui
      );
    });
  }

  async createPage(
    documentIdOrUrl: string,
    tableId: string,
    name: string
  ): Promise<unknown> {
    return this.execute("create_page", documentIdOrUrl, 1, async (id) => {
      await this.resolveTableRef(id, tableId);
      const before = await this.loadDocumentUi(id);
      assertCompleteUiSnapshot(before);
      const created = await this.uiActions.createEmptyPage(id, tableId, name);
      const createdId = acknowledgedNewUiIds(before, "views", [created.pageId], 1)?.[0];
      try {
        if (createdId === undefined) throw new Error("Native page creation returned an existing identity.");
        const ui = await this.loadDocumentUi(id);
        assertCompleteUiSnapshot(ui);
        const page = ui.pages.find((candidate) => candidate.id === created.pageId);
        if (!page) {
          throw new Error(`Created page ${created.pageId} was not found on re-read.`);
        }
        const { widgets } = page;
        return {
          documentId: id,
          page: {
            ...projectPublicPage(page),
            widgetCount: widgets.length,
            widgetIds: widgets.map((widget) => widget.id)
          }
        };
      } catch (error) {
        throw new UiWriteVerificationError(
          "create_page",
          error instanceof Error ? error.message : "Created page could not be verified.",
          createdId
        );
      }
    });
  }


  /**
   * Reconcile a logical application page by its unique public name.
   * Grist does not persist the source table on an empty AddView, so tableId is
   * only a validated creation prerequisite, not an assertion of page origin.
   */
  async ensurePage(
    documentIdOrUrl: string, tableId: string, name: string, {preview=false}:{preview?:boolean}={}
  ): Promise<unknown> {
    assertPublicTableId(tableId);
    const pageName = name.trim();
    if (!pageName || pageName.length > 128) {
      throw new Error("A nonempty page reconciliation name of at most 128 characters is required.");
    }
    return this.execute("ensure_page", documentIdOrUrl, 1, async id => {
      const sourceRef = await this.resolveTableRef(id, tableId);
      const before = await this.loadDocumentUi(id);
      assertCompleteUiSnapshot(before);
      const matches = before.pages.filter(page => page.name === pageName);
      if (matches.length > 1) {
        throw new Error("Native page name is ambiguous; use stable page IDs to reconcile.");
      }
      const project = (page: typeof before.pages[number]) => ({
        ...projectPublicPage(page),
        widgetCount: page.widgets.length,
        widgetIds: page.widgets.map(widget => widget.id)
      });
      if (matches.length === 1) {
        if(preview)return {documentId:id,preview:true,pageId:matches[0]!.id,pendingCreation:false};
        return {documentId:id,page:project(matches[0]!),changed:false,
          persistedPageVerified:true};
      }
      if (!sameUiCreationSnapshot(before, await this.loadDocumentUi(id), "views") ||
          sourceRef !== await this.resolveTableRef(id, tableId)) {
        throw new Error("Native page names or creation table changed before write; reconcile first.");
      }
      if(preview)return {documentId:id,preview:true,pageId:null,pendingCreation:true};
      let createdId: number | undefined;
      try {
        const created = await this.uiActions.createEmptyPage(id, tableId, pageName);
        createdId = acknowledgedNewUiIds(before, "views", [created.pageId], 1)?.[0];
        if (createdId === undefined) throw new Error("Native page creation returned an existing identity.");
        const after = await this.loadDocumentUi(id);
        assertCompleteUiSnapshot(after);
        const unique = after.pages.filter(page => page.name === pageName);
        const page = unique[0];
        if (unique.length !== 1 || !page || page.id !== createdId ||
            page.type !== "empty" || page.widgets.length !== 0 ||
            after.pages.length !== before.pages.length + 1 ||
            before.pages.some(previous =>
              !isDeepStrictEqual(previous, after.pages.find(current => current.id === previous.id)))) {
          throw new Error("Native page creation changed other pages or has an ambiguous result.");
        }
        return {documentId:id,page:project(page),changed:true,createdPageId:createdId,
          persistedPageVerified:true};
      } catch (error) {
        throw new UiWriteVerificationError("ensure_page",
          error instanceof Error ? error.message : "Native page creation could not be verified.",
          createdId);
      }
    });
  }

  /**
   * Reconcile a single native widget by page, table, type, and optional grouping.
   */
  async ensurePageWidget(
    documentIdOrUrl: string, pageId: number, tableId: string, type: NativeWidgetType,
    groupByColumnIds?: readonly string[], {preview=false}:{preview?:boolean}={}
  ): Promise<unknown> {
    if (!Number.isSafeInteger(pageId) || pageId < 1) {
      throw new Error("Grist page ID must be a positive integer.");
    }
    assertPublicTableId(tableId);
    if (!NATIVE_WIDGET_TYPES.includes(type)) {
      throw new Error("Unsupported native widget type.");
    }
    return this.execute("ensure_page_widget", documentIdOrUrl, 1, async id => {
      if (groupByColumnIds !== undefined) await this.inner.assertDocumentOwner(id);
      const readSummaryState = () => this.readSummaryState(id);
      const tables = groupByColumnIds === undefined ? undefined : await readSummaryState();
      const summaryPlan = groupByColumnIds === undefined ? undefined :
        resolveSummaryCreationPlan(tables?.visible, tableId, groupByColumnIds);
      const tableRef = summaryPlan?.sourceTableRef ?? await this.resolveTableRef(id, tableId);
      const existingRef = summaryPlan ? findSummaryTableRef(tables?.complete, summaryPlan) : tableRef;
      const before = await this.loadDocumentUi(id, tables?.visible);
      assertCompleteUiSnapshot(before);
      const oldPage = before.pages.find(page => page.id === pageId);
      if (!oldPage) throw new Error("Native target page does not exist.");
      const matching = (targetRef: number | undefined) => (widget: typeof oldPage.widgets[number]) =>
        widget.tableRef === targetRef && widget.type === type;
      const matches = oldPage.widgets.filter(matching(existingRef));
      if (matches.length > 1) {
        throw new Error("Native widget identity is ambiguous; reconcile by stable widget ID.");
      }
      if (matches.length === 1) {
        const widget = matches[0]!;
        const summary = summaryPlan ? verifySummaryCreation(tables?.complete, summaryPlan, widget.tableRef) : undefined;
        if (widget.tableId !== (summary?.summaryTableId ?? tableId)) {
          throw new Error("Native widget target identity is incomplete; reconcile by stable widget ID.");
        }
        if(preview)return {documentId:id,pageId,preview:true,widgetId:widget.id,pendingCreation:false};
        return { documentId: id, pageId, widget: projectPublicWidget(widget),
          ...(summary ? { summary } : {}), changed: false, persistedWidgetVerified: true };
      }
      const latestTables = summaryPlan ? await readSummaryState() : undefined;
      if (!sameUiCreationSnapshot(before, await this.loadDocumentUi(id, latestTables?.visible), "sections") ||
          (summaryPlan ? !isDeepStrictEqual(tables, latestTables) :
            tableRef !== await this.resolveTableRef(id, tableId))) {
        throw new Error("Native widget or source table changed before creation; reconcile first.");
      }
      if(preview)return {documentId:id,pageId,preview:true,widgetId:null,pendingCreation:true};
      let createdId: number | undefined;
      try {
        const created = await this.uiActions.addPageWidget(
          id, pageId, tableRef, type, summaryPlan?.groupByColumnRefs
        );
        createdId = acknowledgedNewUiIds(before, "sections", [created.widgetId], 1)?.[0];
        if (createdId === undefined) throw new Error("Native widget creation returned an existing or invalid identity.");
        const afterTables = summaryPlan ? await readSummaryState() : undefined;
        const after = await this.loadDocumentUi(id, afterTables?.visible);
        assertCompleteUiSnapshot(after);
        const page = after.pages.find(candidate => candidate.id === pageId);
        const oldIds = new Set(oldPage.widgets.map(widget => widget.id));
        const added = page?.widgets.filter(widget => !oldIds.has(widget.id)) ?? [];
        const targetRef = summaryPlan ? findSummaryTableRef(afterTables?.complete, summaryPlan) : tableRef;
        const unique = page?.widgets.filter(matching(targetRef)) ?? [];
        const summary = summaryPlan && targetRef ?
          verifySummaryCreation(afterTables?.complete, summaryPlan, targetRef) : undefined;
        if (!page || after.pages.length !== before.pages.length ||
            page.pageRecordId !== oldPage.pageRecordId ||
            page.name !== oldPage.name || page.type !== oldPage.type ||
            page.indentation !== oldPage.indentation ||
            page.pagePos !== oldPage.pagePos ||
            !isDeepStrictEqual(page.layoutSpec, oldPage.layoutSpec) ||
            after.pages.some(current => current.id !== pageId &&
              !isDeepStrictEqual(current, before.pages.find(old => old.id === current.id))) ||
            oldPage.widgets.some(previous => !isDeepStrictEqual(
              previous, page.widgets.find(current => current.id === previous.id))) ||
            added.length !== 1 || added[0]?.id !== createdId ||
            unique.length !== 1 || unique[0]?.id !== createdId ||
            (summaryPlan && !summary) || unique[0]?.tableId !== (summary?.summaryTableId ?? tableId)) {
          throw new Error("Native widget creation or preservation could not be verified.");
        }
        return { documentId: id, pageId, widget: projectPublicWidget(unique[0]!),
          ...(summary ? { summary } : {}), changed: true, createdWidgetId: createdId,
          persistedWidgetVerified: true };
      } catch (error) {
        throw new UiWriteVerificationError("ensure_page_widget",
          error instanceof Error ? error.message : "Native widget effect is uncertain.", createdId);
      }
    });
  }

  async addPageWidget(
    documentIdOrUrl: string,
    pageId: number,
    tableId: string,
    type: NativeWidgetType,
    groupByColumnIds?: readonly string[]
  ): Promise<unknown> {
    if (!Number.isInteger(pageId) || pageId < 1) {
      throw new Error("Grist page ID must be a positive integer.");
    }
    return this.execute("add_page_widget", documentIdOrUrl, 1, async (id) => {
      const before = await this.loadDocumentUi(id);
      assertCompleteUiSnapshot(before);
      if (!before.pages.some((page) => page.id === pageId)) {
        throw new Error(`Grist page ${pageId} does not exist in document "${id}".`);
      }

      const summaryPlan =
        groupByColumnIds !== undefined
          ? resolveSummaryCreationPlan(
              await this.inner.listTables(id, { expandColumns: true }),
              tableId,
              groupByColumnIds
            )
          : undefined;
      const tableRef =
        summaryPlan?.sourceTableRef ?? (await this.resolveTableRef(id, tableId));
      const created = await this.uiActions.addPageWidget(
        id,
        pageId,
        tableRef,
        type,
        summaryPlan?.groupByColumnRefs
      );

      const createdId = acknowledgedNewUiIds(before, "sections", [created.widgetId], 1)?.[0];
      try {
        if (createdId === undefined) throw new Error("Native widget creation returned an existing or invalid identity.");
        const afterTables = summaryPlan
          ? await this.inner.listTables(id, { expandColumns: true })
          : undefined;
        const after = await this.loadDocumentUi(id, afterTables);
        assertCompleteUiSnapshot(after);
        const page = after.pages.find((candidate) => candidate.id === pageId);
        const widget = page?.widgets.find(
          (candidate) => candidate.id === created.widgetId
        );
        if (!widget) {
          throw new Error(
            `Created widget ${created.widgetId} was not found on re-read.`
          );
        }

        if (!summaryPlan) {
          if (widget.tableRef !== created.tableRef) {
            throw new Error(
              `Created widget ${created.widgetId} did not target the returned source table on re-read.`
            );
          }
          return { documentId: id, pageId, widget: projectPublicWidget(widget) };
        }

        const summary = verifySummaryCreation(
          afterTables,
          summaryPlan,
          widget.tableRef
        );
        if (widget.tableId !== summary.summaryTableId) {
          throw new Error(
            "Created summary widget does not target the verified generated table."
          );
        }
        return { documentId: id, pageId, widget: projectPublicWidget(widget), summary };
      } catch (error) {
        throw new UiWriteVerificationError(
          "add_page_widget",
          error instanceof Error ? error.message : "Created widget could not be verified.",
          createdId
        );
      }
    });
  }

  /** One homogeneous native section-creation bundle; never replay an uncertain batch. */
  async addPageWidgets(
    documentIdOrUrl: string, pageId: number,
    specs: readonly {tableId: string; type: NativeWidgetType}[]
  ): Promise<unknown> {
    if (!Number.isSafeInteger(pageId) || pageId < 1 ||
        !Array.isArray(specs) || specs.length < 2 || specs.length > 8) {
      throw new Error("Native widget creation batch requires one page and two to eight items.");
    }
    for (const item of specs) {
      assertPublicTableId(item.tableId);
      if (!NATIVE_WIDGET_TYPES.includes(item.type)) {
        throw new Error("Unsupported native widget type.");
      }
    }
    return this.execute("add_page_widgets", documentIdOrUrl, specs.length, async id => {
      const before = await this.loadDocumentUi(id);
      assertCompleteUiSnapshot(before);
      const oldPage = before.pages.find(page => page.id === pageId);
      if (!oldPage) throw new Error("Native target page does not exist.");
      const sourceRefs = await Promise.all(specs.map(item => this.resolveTableRef(id, item.tableId)));
      if (!sameUiCreationSnapshot(before, await this.loadDocumentUi(id), "sections") ||
          !isDeepStrictEqual(sourceRefs,
            await Promise.all(specs.map(item => this.resolveTableRef(id, item.tableId))))) {
        throw new Error("Native page or source tables changed before batch creation; reconcile first.");
      }
      let created: Array<{pageId:number;tableRef:number;widgetId:number}> = [];
      let newIds: number[] | undefined;
      try {
        created = await this.uiActions.addPageWidgets(id, pageId,
          specs.map((item, index) => ({tableRef:sourceRefs[index]!,type:item.type})));
        newIds = acknowledgedNewUiIds(before, "sections", created.map(item => item.widgetId), specs.length);
        if (!newIds) throw new Error("Native widget batch returned an existing or invalid identity.");
        const after = await this.loadDocumentUi(id);
        assertCompleteUiSnapshot(after);
        const page = after.pages.find(candidate => candidate.id === pageId);
        if (!page || created.length !== specs.length ||
            after.pages.some(currentPage => currentPage.id !== pageId &&
              !isDeepStrictEqual(currentPage, before.pages.find(old => old.id === currentPage.id))) ||
            after.pages.length !== before.pages.length ||
            oldPage.widgets.some(old => !page.widgets.some(current => current.id === old.id))) {
          throw new Error("Native batch modified unrelated pages or omitted existing widgets.");
        }
        const oldIds = new Set(oldPage.widgets.map(widget => widget.id));
        const createdIds = new Set(created.map(item => item.widgetId));
        const actualNew = page.widgets.filter(widget => !oldIds.has(widget.id));
        if (actualNew.length !== specs.length ||
            createdIds.size !== specs.length ||
            actualNew.some(widget => !createdIds.has(widget.id))) {
          throw new Error("Native batch generated unexpected or duplicated sections.");
        }
        const widgets = created.map((entry,index) => {
          const widget = actualNew.find(candidate => candidate.id === entry.widgetId);
          if (!widget || widget.pageId !== pageId ||
              widget.tableRef !== sourceRefs[index] ||
              widget.tableId !== specs[index]!.tableId ||
              widget.type !== specs[index]!.type) {
            throw new Error("Native batch section identity or source table differs on re-read.");
          }
          return projectPublicWidget(widget);
        });
        return {documentId:id,pageId,widgets,createdWidgetIds:created.map(item=>item.widgetId)};
      } catch (error) {
        throw new UiWriteVerificationError("add_page_widgets",
          "Native section batch effect uncertain; inspect before retry.",
          newIds);
      }
    });
  }

  /**
   * Reconcile bounded explicit counts of ungrouped (table, type) widgets on
   * one page. Stable native IDs order indistinguishable instances; refuse
   * excess matches and never blindly retry a possibly partial native effect.
   */
  async ensurePageWidgets(
    documentIdOrUrl: string, pageId: number,
    specs: readonly { tableId: string; type: NativeWidgetType }[],
    {preview=false}:{preview?:boolean}={}
  ): Promise<unknown> {
    if (!Number.isSafeInteger(pageId) || pageId < 1 ||
        !Array.isArray(specs) || specs.length < 2 || specs.length > 8) {
      throw new Error("Native widget reconciliation needs one page and two to eight items.");
    }
    for (const item of specs) {
      assertPublicTableId(item.tableId);
      if (!NATIVE_WIDGET_TYPES.includes(item.type)) {
        throw new Error("Unsupported native widget type.");
      }
    }
    return this.execute("ensure_page_widgets", documentIdOrUrl, specs.length, async id => {
      const before = await this.loadDocumentUi(id);
      assertCompleteUiSnapshot(before);
      const oldPage = before.pages.find(page => page.id === pageId);
      if (!oldPage) throw new Error("Native target page does not exist.");
      const resolved = await Promise.all(specs.map(async spec => ({
        ...spec, tableRef: await this.resolveTableRef(id, spec.tableId)
      })));
      const nativeKeys = resolved.map(item => JSON.stringify([item.tableRef, item.type]));
      const counts = new Map<string, number>();
      const sourceIds = new Map<number, string>();
      const ordinals = nativeKeys.map((key, index) => {
        const item = resolved[index]!;
        const sourceId = sourceIds.get(item.tableRef);
        if (sourceId !== undefined && sourceId !== item.tableId) {
          throw new Error("Widget source identities are ambiguous.");
        }
        sourceIds.set(item.tableRef, item.tableId);
        const ordinal = counts.get(key) ?? 0;
        counts.set(key, ordinal + 1);
        return ordinal;
      });
      const find = (page: typeof oldPage) => resolved.map((item, index) => {
        const matches = page.widgets.filter(widget =>
          widget.tableRef === item.tableRef && widget.type === item.type)
          .sort((a, b) => a.id - b.id);
        if (matches.length > counts.get(nativeKeys[index]!)! ||
            matches.some(widget => widget.tableId !== item.tableId)) {
          throw new Error("Native widget identity is ambiguous; use explicit stable widget IDs.");
        }
        return matches[ordinals[index]!];
      });
      const previous = find(oldPage);
      const missing = resolved.filter((_item, index) => previous[index] === undefined);
      const base = { documentId: id, pageId };
      if(missing.length){
        const fresh = await this.loadDocumentUi(id);
        assertCompleteUiSnapshot(fresh);
        if (!sameUiCreationSnapshot(before, fresh, "sections") ||
            !isDeepStrictEqual(resolved.map(item => item.tableRef),
              await Promise.all(specs.map(item => this.resolveTableRef(id, item.tableId))))) {
          throw new Error("Native page or source table changed before reconciliation; inspect first.");
        }
      }
      if(preview)return {...base,preview:true,widgetIds:previous.map(widget=>widget?.id??null),
        pendingCreationIndices:previous.flatMap((widget,index)=>widget?[]:[index])};
      if (missing.length === 0) {
        return { ...base, widgets: previous.map(widget => ({
          ...projectPublicWidget(widget!), created: false
        })), changed: false, persistedWidgetsVerified: true };
      }
      let created: Array<{pageId:number;tableRef:number;widgetId:number}> = [];
      let newIds: number[] | undefined;
      try {
        created = missing.length === 1
          ? [await this.uiActions.addPageWidget(id, pageId,
            missing[0]!.tableRef, missing[0]!.type)]
          : await this.uiActions.addPageWidgets(id, pageId,
            missing.map(item => ({ tableRef: item.tableRef, type: item.type })));
        newIds = acknowledgedNewUiIds(before, "sections", created.map(item => item.widgetId), missing.length);
        if (!newIds) throw new Error("Native widget batch returned an existing or invalid identity.");
        const after = await this.loadDocumentUi(id);
        assertCompleteUiSnapshot(after);
        const page = after.pages.find(item => item.id === pageId);
        if (!page || after.pages.length !== before.pages.length ||
            page.pageRecordId !== oldPage.pageRecordId ||
            page.name !== oldPage.name || page.type !== oldPage.type ||
            page.indentation !== oldPage.indentation ||
            page.pagePos !== oldPage.pagePos ||
            !isDeepStrictEqual(page.layoutSpec, oldPage.layoutSpec) ||
            after.pages.some(item => item.id !== pageId &&
              !isDeepStrictEqual(item, before.pages.find(old => old.id === item.id))) ||
            oldPage.widgets.some(old => !isDeepStrictEqual(
              old, page.widgets.find(current => current.id === old.id)))) {
          throw new Error("Native widget reconciliation changed unrelated UI.");
        }
        const oldIds = new Set(oldPage.widgets.map(widget => widget.id));
        const added = page.widgets.filter(widget => !oldIds.has(widget.id));
        const createdIds = new Set(created.map(item => item.widgetId));
        if (created.length !== missing.length || createdIds.size !== missing.length ||
            added.length !== missing.length ||
            added.some(widget => !createdIds.has(widget.id))) {
          throw new Error("Native widget reconciliation created unexpected sections.");
        }
        const current = find(page);
        if (current.some((widget, index) => !widget ||
              (previous[index] !== undefined && previous[index]!.id !== widget.id)) ||
            created.some((entry, index) => {
              const widget = added.find(item => item.id === entry.widgetId);
              return entry.pageId !== pageId || !widget ||
                entry.tableRef !== missing[index]!.tableRef ||
                widget.tableRef !== missing[index]!.tableRef ||
                widget.tableId !== missing[index]!.tableId ||
                widget.type !== missing[index]!.type;
            })) {
          throw new Error("Native widget identity or type could not be verified.");
        }
        return { ...base, widgets: current.map(widget => ({
          ...projectPublicWidget(widget!),
          created: createdIds.has(widget!.id)
        })), changed: true, persistedWidgetsVerified: true };
      } catch (error) {
        throw new UiWriteVerificationError("ensure_page_widgets",
          "Native section reconciliation effect uncertain; inspect before retry.",
          newIds);
      }
    });
  }

  async renamePage(
    documentIdOrUrl: string,
    pageId: number,
    name: string, options:{preview?:boolean}={}
  ): Promise<unknown> {
    if (!Number.isInteger(pageId) || pageId < 1) {
      throw new Error("Grist page ID must be a positive integer.");
    }
    const pageName = name.trim();
    if (!pageName) throw new Error("Page name must not be empty.");

    return this.execute("rename_page", documentIdOrUrl, 1, async (id) => {
      const before = await this.loadDocumentUi(id);
      assertCompleteUiSnapshot(before);
      if (!before.pages.some((page) => page.id === pageId)) {
        throw new Error(`Grist page ${pageId} does not exist in document "${id}".`);
      }

      if(options.preview===true)return {documentId:id,pageId,preview:true,pendingNativeDispatch:true};
      await this.uiActions.renamePage(id, pageId, pageName);
      try {
        const after = await this.loadDocumentUi(id);
        assertCompleteUiSnapshot(after);
        const page = after.pages.find((candidate) => candidate.id === pageId);
        if (!page || page.name !== pageName) {
          throw new Error(`Renamed page ${pageId} did not match the requested name on re-read.`);
        }
        const { widgets } = page;
        return {
          documentId: id,
          page: {
            ...projectPublicPage(page),
            widgetCount: widgets.length,
            widgetIds: widgets.map((widget) => widget.id)
          }
        };
      } catch (error) {
        throw new UiWriteVerificationError(
          "rename_page",
          error instanceof Error ? error.message : "Renamed page could not be verified.", "acknowledged");
      }
    });
  }

  async deletePage(documentIdOrUrl: string, pageId: number): Promise<unknown> {
    if (!Number.isInteger(pageId) || pageId < 1) {
      throw new Error("Grist page ID must be a positive integer.");
    }

    return this.execute("delete_page", documentIdOrUrl, 1, async (id) => {
      const before = await this.loadDocumentUi(id);
      assertCompleteUiSnapshot(before);
      if (!before.pages.some((page) => page.id === pageId)) {
        throw new Error(`Grist page ${pageId} does not exist in document "${id}".`);
      }

      await this.uiActions.deletePage(id, pageId);
      try {
        const after = await this.loadDocumentUi(id);
        assertCompleteUiSnapshot(after);
        if (after.pages.some((page) => page.id === pageId)) {
          throw new Error(`Deleted page ${pageId} was still present on re-read.`);
        }
        return { documentId: id, deletedPageId: pageId };
      } catch (error) {
        throw new UiWriteVerificationError(
          "delete_page",
          error instanceof Error ? error.message : "Deleted page could not be verified.", "acknowledged");
      }
    });
  }

  /** Create one native page-parent relation without moving or deleting pages. */
  async nestPage(
    documentIdOrUrl: string, pageId: number, parentPageId: number, options:{preview?:boolean}={}
  ): Promise<unknown> {
    return this.execute("nest_page", documentIdOrUrl, 1, async id => {
      const before = await this.loadPageOrderSnapshot(id);
      const plan = resolvePageNestingUpdate(before, pageId, parentPageId);
      const result = {documentId:id,pageId,parentPageId};
      if (plan.changed&&!isDeepStrictEqual(await this.loadPageOrderSnapshot(id), before)) {
        throw new Error("Native page hierarchy changed before nesting; reconcile first.");
      }
      if(options.preview===true)return {...result,preview:true,pendingChange:plan.changed};
      if (!plan.changed) return {...result,changed:false,nativeHierarchyVerified:true};
      await this.uiActions.updatePageIndentation(id, plan.pageRecordId, plan.indentation);
      try {
        const after = await this.loadPageOrderSnapshot(id);
        if (!isDeepStrictEqual(after, plan.expected)) {
          throw new Error("Native page nesting altered unrelated hierarchy, visibility or positions.");
        }
        return {...result,changed:true,nativeHierarchyVerified:true};
      } catch(error) {
        throw new UiWriteVerificationError("nest_page",
          "Native page nesting postcondition failed: " +
          (error instanceof Error ? error.message : "unknown result"), "acknowledged");
      }
    });
  }

  /** Promote a verified last nested leaf to its parent's level without reordering. */
  async unnestPage(documentIdOrUrl: string, pageId: number, options:{preview?:boolean}={}): Promise<unknown> {
    return this.execute("unnest_page", documentIdOrUrl, 1, async id => {
      const before = await this.loadPageOrderSnapshot(id);
      const plan = resolvePageUnnestUpdate(before, pageId);
      const result = {documentId:id,pageId};
      if (plan.changed&&!isDeepStrictEqual(await this.loadPageOrderSnapshot(id), before)) {
        throw new Error("Native page hierarchy changed before unnesting; reconcile first.");
      }
      if(options.preview===true)return {...result,preview:true,pendingChange:plan.changed};
      if (!plan.changed) return {...result,changed:false,nativeHierarchyVerified:true};
      await this.uiActions.updatePageIndentation(id, plan.pageRecordId, plan.indentation);
      try {
        const after = await this.loadPageOrderSnapshot(id);
        if (!isDeepStrictEqual(after, plan.expected)) {
          throw new Error("Native page unnesting altered unrelated hierarchy, visibility or positions.");
        }
        return {...result,changed:true,nativeHierarchyVerified:true};
      } catch(error) {
        throw new UiWriteVerificationError("unnest_page",
          "Native page unnesting postcondition failed: " +
          (error instanceof Error ? error.message : "unknown result"), "acknowledged");
      }
    });
  }

  async reorderPages(
    documentIdOrUrl: string,
    pageIds: readonly number[], options:{preview?:boolean;expected?:readonly number[]|undefined}={}
  ): Promise<unknown> {
    return this.execute("reorder_pages", documentIdOrUrl, pageIds.length, async (id) => {
      const before = await this.loadPageOrderSnapshot(id);
      const resolved = resolvePageOrderUpdate(before, pageIds);
      if(options.expected!==undefined) {
        const expected = resolvePageOrderUpdate(before, options.expected);
        if(resolved.updates.length!==0&&expected.updates.length!==0)
          throw new Error("Native page order differs from expected and desired; reconcile first.");
      }
      if(options.preview===true)return {documentId:id,pageIds:[...pageIds],preview:true,pendingChange:resolved.updates.length!==0};
      if (resolved.updates.length === 0) return { documentId: id, pageIds: [...before.visiblePageIds] };
      await this.uiActions.reorderPages(id, resolved.updates);

      try {
        const after = await this.loadPageOrderSnapshot(id);
        if (!samePageOrderSnapshot(after, resolved.expected)) {
          throw new Error(
            "Updated Grist navigation did not match the requested page order and preserved hierarchy on re-read."
          );
        }
        return {
          documentId: id,
          pageIds: [...after.visiblePageIds]
        };
      } catch (error) {
        throw new UiWriteVerificationError(
          "reorder_pages",
          error instanceof Error ? error.message : "Updated page order could not be verified.", "acknowledged");
      }
    });
  }

  async deletePageWidget(
    documentIdOrUrl: string,
    pageId: number,
    widgetId: number
  ): Promise<unknown> {
    if (!Number.isInteger(pageId) || pageId < 1) {
      throw new Error("Grist page ID must be a positive integer.");
    }
    if (!Number.isInteger(widgetId) || widgetId < 1) {
      throw new Error("Grist widget ID must be a positive integer.");
    }

    return this.execute("delete_page_widget", documentIdOrUrl, 1, async (id) => {
      const before = await this.loadDocumentUi(id);
      assertCompleteUiSnapshot(before);
      const page = before.pages.find((candidate) => candidate.id === pageId);
      if (!page) {
        throw new Error(`Grist page ${pageId} does not exist in document "${id}".`);
      }
      if (!page.widgets.some((widget) => widget.id === widgetId)) {
        throw new Error(`Grist widget ${widgetId} does not exist on page ${pageId}.`);
      }

      await this.uiActions.deletePageWidget(id, widgetId);
      try {
        const after = await this.loadDocumentUi(id);
        assertCompleteUiSnapshot(after);
        const updatedPage = after.pages.find((candidate) => candidate.id === pageId);
        if (!updatedPage) {
          throw new Error(`Page ${pageId} disappeared while deleting widget ${widgetId}.`);
        }
        const lingeringPage = after.pages.find((candidate) =>
          candidate.widgets.some((widget) => widget.id === widgetId)
        );
        if (lingeringPage) {
          throw new Error(
            `Deleted widget ${widgetId} was still present on page ${lingeringPage.id} on re-read.`
          );
        }
        return { documentId: id, pageId, deletedWidgetId: widgetId };
      } catch (error) {
        throw new UiWriteVerificationError(
          "delete_page_widget",
          error instanceof Error ? error.message : "Deleted widget could not be verified.", "acknowledged");
      }
    });
  }

  async updatePageLayout(
    documentIdOrUrl: string,
    pageId: number,
    layout: PageLayoutUpdateInput, options:{preview?:boolean;expected?:PageLayoutUpdateInput}={}
  ): Promise<unknown> {
    if (!Number.isInteger(pageId) || pageId < 1) {
      throw new Error("Grist page ID must be a positive integer.");
    }

    return this.execute("update_page_layout", documentIdOrUrl, 1, async (id) => {
      const before = await this.loadDocumentUi(id);
      assertCompleteUiSnapshot(before);
      const page = before.pages.find((candidate) => candidate.id === pageId);
      if (!page) {
        throw new Error(`Grist page ${pageId} does not exist in document "${id}".`);
      }
      if (page.layoutNormalizationIncomplete) {
        throw new Error(
          `Grist page ${pageId} has incomplete or unsupported current layout metadata; refusing to overwrite it.`
        );
      }

      const resolved = resolvePageLayoutUpdate(
        layout,
        page.widgets.map((widget) => widget.id)
      );
      const result = (current: typeof page, changed: boolean) => ({
        documentId: id,
        changed,
        ...(options.expected!==undefined?{persistedPageLayoutVerified:true,nativeRenderingQualified:false}:{}),
        page: {
          ...projectPublicPage(current),
          widgetCount: current.widgets.length,
          widgetIds: current.widgets.map(widget => widget.id)
        }
      });
      const guarded=options.expected!==undefined;
      const changed=options.expected===undefined
        ? !sameJsonValue(page.layoutNormalized,resolved.expectedLayout)
        : guardPageLayout(page.layoutSpec,page.widgets.map(widget=>widget.id),resolved,options.expected);
      if(guarded){
        const fresh=await this.loadDocumentUi(id);
        assertCompleteUiSnapshot(fresh);
        if(!sameUiCreationSnapshot(before,fresh,"views")||
          !isDeepStrictEqual(before[NATIVE_UI_IDENTITIES],fresh[NATIVE_UI_IDENTITIES]))
          throw Error("Native page layout or observed UI identity changed before writing; reconcile first.");
      }
      if(options.preview===true)return {documentId:id,pageId,preview:true,pendingChange:changed};
      if (!changed) {
        return result(page, false);
      }
      await this.uiActions.updatePageLayout(id, pageId, resolved.layoutSpecJson);

      try {
        const after = await this.loadDocumentUi(id);
        assertCompleteUiSnapshot(after);
        const updatedPage = after.pages.find((candidate) => candidate.id === pageId);
        if (!updatedPage) {
          throw new Error(`Updated page ${pageId} was not found on re-read.`);
        }
        if (
          updatedPage.layoutNormalizationIncomplete ||
          !sameJsonValue(updatedPage.layoutNormalized, resolved.expectedLayout)
        ) {
          throw new Error(
            `Updated page ${pageId} did not match the requested normalized layout on re-read.`
          );
        }
        if(guarded){
          const withoutLayout=(p:typeof page)=>p.id===pageId
            ? {...p,layoutSpec:undefined,layoutNormalized:undefined,layoutNormalizationIncomplete:undefined}:p;
          if(!isDeepStrictEqual(updatedPage.layoutSpec,resolved.layoutSpec)||
            !isDeepStrictEqual(after[NATIVE_UI_IDENTITIES],before[NATIVE_UI_IDENTITIES])||
            !isDeepStrictEqual(after.pages.map(withoutLayout),before.pages.map(withoutLayout)))
            throw Error("Guarded native page layout did not preserve observed UI identities or untargeted page/widget state.");
        }
        return result(updatedPage, true);
      } catch (error) {
        throw new UiWriteVerificationError(
          "update_page_layout",
          error instanceof Error ? error.message : "Updated page layout could not be verified.", "acknowledged");
      }
    });
  }

  /** Change one native Form publication flag only, preserving the existing public share. */
  async unpublishForm(
    documentIdOrUrl: string, pageId: number, widgetId: number,
    confirmUnpublish: true
  ): Promise<unknown> {
    if (confirmUnpublish !== true ||
        !Number.isInteger(pageId) || pageId < 1 ||
        !Number.isInteger(widgetId) || widgetId < 1) {
      throw new Error("Explicit Form unpublication confirmation and positive IDs are required.");
    }
    return this.execute("unpublish_form", documentIdOrUrl, 1, async id => {
      await this.inner.assertDocumentOwner(id);
      const before = await this.loadDocumentUi(id);
      assertCompleteUiSnapshot(before);
      const page = before.pages.find(item => item.id === pageId);
      const widget = page?.widgets.find(item => item.id === widgetId);
      if (!page || !widget || widget.type !== "form") {
        throw new Error("Target must be an existing native Form on the requested page.");
      }
      const limit = this.inner.maxReadRecords > 0 ? this.inner.maxReadRecords : 5000;
      const nativeShare = async () => {
        const [pages, shares] = await Promise.all([
          this.inner.queryRecords(id, "_grist_Pages", { limit, hidden: true }),
          this.inner.queryRecords(id, "_grist_Shares", { limit, hidden: true })
        ]);
        if (readNativeFormPageShare(
          pages, shares, page.pageRecordId, pageId, limit
        ) !== "published") {
          throw new Error("Unpublication requires a verified existing native Form page share.");
        }
        return { pages, shares };
      };
      const originalShare = await nativeShare();
      const plan = planFormUnpublication(widget.formShareOptions);
      const result = { documentId: id, pageId, widgetId };
      if (!plan.changed) return { ...result, changed: false,
        persistedUnpublicationIntentVerified: true, nativePageSharePreserved: true,
        publicAccessRevocationQualified: false };
      const latest = await this.loadDocumentUi(id);
      assertCompleteUiSnapshot(latest);
      const latestWidget = latest.pages.find(p => p.id === pageId)?.widgets
        .find(w => w.id === widgetId);
      if (!latestWidget || !sameJsonValue(latestWidget, widget) ||
          !isDeepStrictEqual(await nativeShare(), originalShare)) {
        throw new Error("Native Form changed before unpublication; reconcile first.");
      }
      await this.uiActions.unpublishForm(id, widgetId, plan.shareOptions);
      try {
        const [after, share] = await Promise.all([
          this.loadDocumentUi(id), nativeShare()
        ]);
        assertCompleteUiSnapshot(after);
        const current = after.pages.find(p => p.id === pageId)?.widgets
          .find(w => w.id === widgetId);
        if (!current || current.type !== "form" ||
            current.tableRef !== widget.tableRef || current.tableId !== widget.tableId ||
            !sameJsonValue(current.layoutSpec, widget.layoutSpec) ||
            !sameJsonValue(current.options, widget.options) ||
            !sameJsonValue(current.formShareOptions, plan.shareOptions) ||
            !isDeepStrictEqual(share, originalShare)) {
          throw new Error("Native Form unpublication or retained share failed postconditions.");
        }
        return { ...result, changed: true, persistedUnpublicationIntentVerified: true,
          nativePageSharePreserved: true, publicAccessRevocationQualified: false };
      } catch (error) {
        throw new UiWriteVerificationError("unpublish_form",
          "Native Form unpublication postcondition failed: " +
          (error instanceof Error ? error.message : "unknown result"), "acknowledged");
      }
    });
  }

  async publishForm(
    documentIdOrUrl: string, pageId: number, widgetId: number,
    confirmPublic: true
  ): Promise<unknown> {
    if (confirmPublic !== true ||
        !Number.isInteger(pageId) || pageId < 1 ||
        !Number.isInteger(widgetId) || widgetId < 1) {
      throw new Error("Explicit public Form confirmation and positive target IDs are required.");
    }
    return this.execute("publish_form", documentIdOrUrl, 1, async (id) => {
      // Local doc.schema:write is necessary but not sufficient: Grist Owner is also required.
      await this.inner.assertDocumentOwner(id);
      const before = await this.loadDocumentUi(id);
      assertCompleteUiSnapshot(before);
      const page = before.pages.find(page => page.id === pageId);
      const widget = page?.widgets.find(item => item.id === widgetId);
      if (!page || !widget || widget.type !== "form") {
        throw new Error("Target must be an existing native Form on the selected page.");
      }
      const limit = this.inner.maxReadRecords > 0 ? this.inner.maxReadRecords : 5000;
      const nativeShare = async () => {
        const [pages, shares] = await Promise.all([
          this.inner.queryRecords(id, "_grist_Pages", { limit, hidden: true }),
          this.inner.queryRecords(id, "_grist_Shares", { limit, hidden: true })
        ]);
        return readNativeFormPageShare(pages, shares, page.pageRecordId, pageId, limit);
      };
      const originalShare = await nativeShare();
      const plan = planFormPublication(widget.formShareOptions);
      const base = { documentId: id, pageId, widgetId, publicationRequested: true };
      if (!plan.changed && originalShare === "published") return { ...base,
        changed: false, persistedPublicationIntentVerified: true,
        persistedPageShareVerified: true, publicSubmissionQualified: false };
      // One native action bundle creates the share and links the page before
      // publishing the Form. No generated link identifier enters the MCP result.
      await this.uiActions.publishForm(
        id, widgetId, page.pageRecordId, plan.shareOptions, originalShare === "missing"
      );
      try {
        const [after, share] = await Promise.all([this.loadDocumentUi(id), nativeShare()]);
        assertCompleteUiSnapshot(after);
        const current = after.pages.find(candidate => candidate.id === pageId)?.widgets
          .find(item => item.id === widgetId);
        if (!current || current.type !== "form" ||
            current.tableRef !== widget.tableRef || current.tableId !== widget.tableId ||
            !sameJsonValue(current.layoutSpec, widget.layoutSpec) ||
            !sameJsonValue(current.options, widget.options) ||
            planFormPublication(current.formShareOptions).changed || share !== "published") {
          throw new Error("Native Form publication or page share failed verification.");
        }
        return { ...base, changed: true, persistedPublicationIntentVerified: true,
          persistedPageShareVerified: true, publicSubmissionQualified: false };
      } catch (error) {
        throw new UiWriteVerificationError("publish_form",
          error instanceof Error ? error.message : "Form publication state could not be reread.", "acknowledged");
      }
    });
  }

  async updateFormLayout(
    documentIdOrUrl: string, pageId: number, widgetId: number,
    layout: FormLayoutInput, options:{preview?:boolean}={}
  ): Promise<unknown> {
    if (!Number.isInteger(pageId) || pageId < 1 ||
        !Number.isInteger(widgetId) || widgetId < 1) {
      throw new Error("Form page and widget IDs must be positive integers.");
    }
    return this.execute("update_form_layout", documentIdOrUrl, 1, async (id) => {
      const links = layout.children.flatMap(node =>
        node.type === "form_link" ? [node] :
        node.type === "section" ? node.children.filter(child => child.type === "form_link") : []
      );
      if (links.length > 1) throw new Error("A Form layout can contain one native Form link.");
      const paragraphLink = links[0];
      const redirect = layout.successRedirect;
      if (paragraphLink && redirect && (paragraphLink.targetPageId !== redirect.targetPageId ||
          paragraphLink.targetWidgetId !== redirect.targetWidgetId)) {
        throw new Error("A Form link and redirect must use the same verified target.");
      }
      const link = paragraphLink ?? redirect;
      if (link) {
        if (layout.confirmPublicLink !== true) throw new Error("Form links require confirmPublicLink:true.");
        await this.inner.assertDocumentOwner(id);
      }
      const tables = await this.inner.listTables(id, { expandColumns: true });
      const before = await this.loadDocumentUi(id, tables, true);
      assertCompleteUiSnapshot(before);
      const widget = before.pages.find(page => page.id === pageId)?.widgets
        .find(item => item.id === widgetId);
      if (!widget || widget.type !== "form") {
        throw new Error("Target widget is not a verified native Form on the requested page.");
      }
      const targetLinkId = async (context: typeof before): Promise<string | undefined> => {
        if (!link) return undefined;
        const targetPage = context.pages.find(page => page.id === link.targetPageId);
        const target = targetPage?.widgets.find(item => item.id === link.targetWidgetId);
        if (!targetPage || !target || target.type !== "form" || target.id === widgetId ||
            planFormPublication(target.formShareOptions).changed) {
          throw new Error("Form link requires another published Form in the same document.");
        }
        const limit = this.inner.maxReadRecords > 0 ? this.inner.maxReadRecords : 5000;
        const [pages, shares] = await Promise.all([
          this.inner.queryRecords(id, "_grist_Pages", { limit, hidden: true }),
          this.inner.queryRecords(id, "_grist_Shares", { limit, hidden: true })
        ]);
        const linkId = readNativeFormPageLinkId(pages, shares, targetPage.pageRecordId, targetPage.id, limit);
        if (!linkId) throw new Error("The target Form has no verified published page share.");
        return linkId;
      };
      const publicPaths = async (linkId: string | undefined) => {
        if (!link || !linkId) return { paths: new Map<string, string>(), redirectUrl: undefined };
        const resolved = await this.inner.resolvePublicFormPath(id, linkId, link.targetWidgetId, !!redirect);
        const path = redirect ? new URL(resolved).pathname : resolved;
        return { paths: new Map([[link.targetPageId + ":" + link.targetWidgetId, path]]),
          redirectUrl: redirect ? resolved : undefined };
      };
      const nativeLinkId = await targetLinkId(before);
      const { paths, redirectUrl } = await publicPaths(nativeLinkId);
      const fields = before[SECTION_FIELDS_METADATA];
      if (nativeLinkId) {
        // The public lookup crosses several native calls. Revalidate the source and
        // the target binding after that network window, before declaring or writing a layout.
        const currentTables = await this.inner.listTables(id, { expandColumns: true });
        const [current, currentLinkId] = await Promise.all([
          this.loadDocumentUi(id, currentTables, true),
          targetLinkId(before)
        ]);
        assertCompleteUiSnapshot(current);
        if (currentLinkId !== nativeLinkId || !isDeepStrictEqual(currentTables, tables) ||
            !isDeepStrictEqual(current.pages, before.pages) ||
            !isDeepStrictEqual(current[SECTION_FIELDS_METADATA], fields)) {
          throw new Error("Native Form or its share changed during link resolution; reconcile first.");
        }
      }
      const resolved = resolveFormLayoutUpdate(widget, tables, fields, layout, paths, redirectUrl);
      const base = { documentId: id, pageId, widgetId };
      const changed=!sameJsonValue(widget.layoutSpec,resolved.layoutSpec);
      if(options.preview===true)return {...base,preview:true,pendingChange:changed};
      if (!changed) {
        return { ...base, changed: false, persistedLayoutVerified: true,
          nativeFormSubmissionQualified: false };
      }
      await this.uiActions.updateFormLayout(id, widgetId, resolved.layoutSpecJson);
      try {
        const currentTables = await this.inner.listTables(id, { expandColumns: true });
        const after = await this.loadDocumentUi(id, currentTables, true);
        assertCompleteUiSnapshot(after);
        const current = after.pages.find(page => page.id === pageId)?.widgets
          .find(item => item.id === widgetId);
        const verified = await publicPaths(await targetLinkId(after));
        if (!current || current.type !== "form" ||
            current.tableRef !== widget.tableRef || current.tableId !== widget.tableId ||
            !sameJsonValue(current.layoutSpec, resolved.layoutSpec) ||
            !sameJsonValue(resolveFormLayoutUpdate(current, currentTables,
              after[SECTION_FIELDS_METADATA], layout, verified.paths, verified.redirectUrl)
              .layoutSpec, resolved.layoutSpec)) {
          throw new Error("Native Form layout differs from the requested persisted state.");
        }
        return { ...base, changed: true, persistedLayoutVerified: true,
          nativeFormSubmissionQualified: false };
      } catch (error) {
        throw new UiWriteVerificationError("update_form_layout",
          error instanceof Error ? error.message : "Native Form layout post-read failed.", "acknowledged");
      }
    });
  }

  async updateFormFieldOptions(
    documentIdOrUrl: string, pageId: number, widgetId: number,
    columnId: string, update: FormOptionsUpdate, options:{preview?:boolean;expected?:FormOptionsUpdate|undefined}={}
  ): Promise<unknown> {
    if (!Number.isInteger(pageId) || pageId < 1 ||
        !Number.isInteger(widgetId) || widgetId < 1 || !columnId.trim()) {
      throw new Error("Form field update needs positive page/widget IDs and a stable column ID.");
    }
    return this.execute("update_form_field_options", documentIdOrUrl, 1, async (id) => {
      if((options.preview===true||options.expected!==undefined)&&!PUBLIC_FORMULA_COLUMN_ID.test(columnId))
        throw new Error("Form option preview or expectation requires a public column ID.");
      const tables = await this.inner.listTables(id, { expandColumns: true });
      const before = await this.loadDocumentUi(id, tables, true);
      assertCompleteUiSnapshot(before);
      const form = before.pages.find(page => page.id === pageId)?.widgets
        .find(widget => widget.id === widgetId);
      if (!form || form.type !== "form") {
        throw new Error("Target is not a verified native Form on the requested page.");
      }
      const sectionFields = before[SECTION_FIELDS_METADATA];
      const currentFields = existingWidgetFields(form, tables, sectionFields);
      const target = currentFields?.find(field => field.columnId === columnId);
      if (!target) {
        throw new Error("Form column is not an existing uniquely resolved native section field.");
      }
      const limit = this.inner.maxReadRecords > 0 ? this.inner.maxReadRecords : 5000;
      const read = (response: unknown) => readFormFieldOptions(
        response, widgetId, target.fieldId, target.columnRef, limit
      );
      const plan = planGuardedPresentation(read(sectionFields),update,options.expected,planFormOptions,"Form");
      const base = { documentId: id, pageId, widgetId, columnId };
      if(options.preview===true)return {...base,preview:true,pendingChange:plan.changed};
      if (!plan.changed) return { ...base, changed: false,
        persistedOptionsVerified: true, nativeFormRenderingQualified: false };
      await this.uiActions.updateFormFieldOptions(id, target.fieldId, plan.widgetOptions);
      try {
        const after = await this.inner.queryRecords(id, "_grist_Views_section_field",
          { limit, hidden: true });
        if (!sameJsonValue(read(after), plan.options)) {
          throw new Error("Native Form field options did not match the requested preserved state.");
        }
        return { ...base, changed: true, persistedOptionsVerified: true,
          nativeFormRenderingQualified: false };
      } catch (error) {
        throw new UiWriteVerificationError("update_form_field_options",
          error instanceof Error ? error.message : "Native Form field option post-read failed.", "acknowledged");
      }
    });
  }

  async installTrustedWidget(
    documentIdOrUrl: string, pageId: number, widgetId: number,
    trustedKey: string, confirmExternalWidget: true
  ): Promise<unknown> {
    if (confirmExternalWidget !== true) throw new Error("External widget confirmation required.");
    if (!Number.isInteger(pageId) || pageId < 1 ||
        !Number.isInteger(widgetId) || widgetId < 1) {
      throw new Error("Page and widget IDs must be positive integers.");
    }
    const approved = approvedWidgets(
      process.env.GIA_TRUSTED_CUSTOM_WIDGETS_JSON, process.env.GRIST_BASE_URL ?? ""
    ).find(entry => entry.key === trustedKey);
    if (!approved) throw new Error("Widget key is not operator-approved.");
    return this.execute("install_trusted_widget", documentIdOrUrl, 1, async id => {
      await this.inner.assertDocumentOwner(id);
      const before = await this.loadDocumentUi(id);
      assertCompleteUiSnapshot(before);
      const widget = before.pages.find(p => p.id === pageId)
        ?.widgets.find(w => w.id === widgetId);
      if (!widget) throw new Error("Widget does not exist on requested page.");
      const plan = planTrustedWidgetInstall(widget, approved);
      const base = { documentId: id, pageId, widgetId, trustedKey };
      if (!plan.changed) return { ...base, changed: false, persistedWidgetVerified: true };
      await this.uiActions.updatePageWidget(id, widgetId, { optionsJson: plan.optionsJson });
      try {
        const after = await this.loadDocumentUi(id);
        assertCompleteUiSnapshot(after);
        const installed = after.pages.find(p => p.id === pageId)
          ?.widgets.find(w => w.id === widgetId);
        if (!installed || !sameJsonValue(installed.options, plan.options) ||
            installed.customWidgetSettingsNormalizationIncomplete ||
            !matchesTrustedWidgetSelection(installed.options, approved) ||
            installed.customWidgetSettings?.access !== "none") {
          throw new Error("Native widget identity or initial zero access could not be verified.");
        }
        return { ...base, changed: true, persistedWidgetVerified: true,
          remoteCodeExecutionQualified: false, widget: projectPublicWidget(installed) };
      } catch (error) {
        throw new UiWriteVerificationError("install_trusted_widget",
          "Native trusted widget postcondition failed: " +
          (error instanceof Error ? error.message : "unknown result"), "acknowledged");
      }
    });
  }


  /** Change the URL of an approved revision-labeled widget before data access. */
  async updateTrustedWidgetRevision(
    documentIdOrUrl: string, pageId: number, widgetId: number,
    previousTrustedKey: string, trustedKey: string, confirmExternalWidget: true
  ): Promise<unknown> {
    if (confirmExternalWidget !== true ||
        !Number.isSafeInteger(pageId) || pageId < 1 ||
        !Number.isSafeInteger(widgetId) || widgetId < 1) {
      throw new Error("Trusted widget revision requires confirmation and stable page/widget IDs.");
    }
    const registry = approvedWidgets(
      process.env.GIA_TRUSTED_CUSTOM_WIDGETS_JSON, process.env.GRIST_BASE_URL ?? ""
    );
    const previous = registry.find(entry => entry.key === previousTrustedKey);
    const next = registry.find(entry => entry.key === trustedKey);
    if (!previous || !next) throw new Error("Both widget revisions must be operator-approved.");
    return this.execute("update_trusted_widget_revision", documentIdOrUrl, 1, async id => {
      await this.inner.assertDocumentOwner(id);
      const read = async () => {
        const snapshot = await this.loadDocumentUi(id);
        assertCompleteUiSnapshot(snapshot);
        const page = snapshot.pages.find(page => page.id === pageId);
        const widget = page?.widgets.find(candidate => candidate.id === widgetId);
        if (!widget) throw new Error("Native widget is absent from its intended page.");
        if (widget.selectBy?.sourceSectionId !== undefined &&
            page?.widgets.some(candidate => candidate.id === widget.selectBy?.sourceSectionId &&
              candidate.selectBy?.sourceSectionId === widgetId)) {
          throw new Error("Clear the reciprocal cursor link before changing a trusted widget revision.");
        }
        return widget;
      };
      const before = await read();
      const plan = planTrustedWidgetRevisionUpdate(before, previous, next);
      const result = {documentId:id,pageId,widgetId,previousTrustedKey,trustedKey};
      if (!plan.changed) return {...result,changed:false,persistedWidgetVerified:true};
      if (!sameJsonValue((await read()).options,before.options)) {
        throw new Error("Native widget changed before revision update; reconcile first.");
      }
      await this.uiActions.updatePageWidget(id,widgetId,{optionsJson:plan.optionsJson});
      try {
        const after = await read();
        if (!sameJsonValue(after.options,plan.options) ||
            after.customWidgetSettingsNormalizationIncomplete ||
            !matchesTrustedWidgetSelection(after.options, next) ||
            after.customWidgetSettings?.access !== "none") {
          throw new Error("Trusted widget revision postconditions not verified.");
        }
        return {...result,changed:true,persistedWidgetVerified:true,
          remoteCodeExecutionQualified:false,widget:projectPublicWidget(after)};
      } catch(error) {
        throw new UiWriteVerificationError("update_trusted_widget_revision",
          "Native widget revision postcondition failed: " +
          (error instanceof Error ? error.message : "unknown result"), "acknowledged");
      }
    });
  }

  async configureTrustedWidgetReferences(
    documentIdOrUrl: string, pageId: number, widgetId: number, trustedKey: string,
    confirmExternalWidget: true, references: TrustedWidgetReferences
  ): Promise<unknown> {
    if (confirmExternalWidget !== true || !Number.isSafeInteger(pageId) || pageId < 1 ||
        !Number.isSafeInteger(widgetId) || widgetId < 1) {
      throw new Error("Trusted widget references require confirmation and stable page/widget IDs.");
    }
    const approved = approvedWidgets(
      process.env.GIA_TRUSTED_CUSTOM_WIDGETS_JSON, process.env.GRIST_BASE_URL ?? ""
    ).find(item => item.key === trustedKey);
    if (!approved?.referenceOption) throw new Error("Widget reference option is not operator-approved.");
    return this.execute("configure_trusted_widget_references", documentIdOrUrl, 1, async id => {
      await this.inner.assertDocumentOwner(id);
      const read = async () => {
        const tables = await this.inner.listTables(id, { expandColumns: true });
        const snapshot = await this.loadDocumentUi(id, tables);
        assertCompleteUiSnapshot(snapshot);
        const page = snapshot.pages.find(candidate => candidate.id === pageId);
        const widget = page?.widgets.find(candidate => candidate.id === widgetId);
        if (!page || !widget) throw new Error("Native widget is absent from its intended page.");
        return { pageRecordId: page.pageRecordId, widget,
          plan: planTrustedWidgetReferences(widget, approved, references, tables) };
      };
      const before = await read();
      const result = { documentId: id, pageId, widgetId, trustedKey,
        persistedOptionsVerified: true, remoteCodeExecutionQualified: false };
      if (!before.plan.changed) return { ...result, changed: false };
      const fresh = await read();
      if (!isDeepStrictEqual(fresh, before)) {
        throw new Error("Native widget or reference targets changed before configuration; reconcile first.");
      }
      await this.uiActions.updatePageWidget(id, widgetId, { optionsJson: before.plan.optionsJson });
      try {
        const after = await read();
        if (after.pageRecordId !== before.pageRecordId || after.widget.tableRef !== before.widget.tableRef ||
            after.plan.changed || !sameJsonValue(after.widget.options, before.plan.options)) {
          throw new Error("Native widget reference configuration or preserved options could not be verified.");
        }
        return { ...result, changed: true };
      } catch {
        throw new UiWriteVerificationError("configure_trusted_widget_references", "Native widget reference configuration could not be verified.", "acknowledged");
      }
    });
  }

  async updatePageWidget(
    documentIdOrUrl: string,
    pageId: number,
    widgetId: number,
    update: PageWidgetUpdateInput,
    execution?: {preview: boolean}
  ): Promise<unknown> {
    if (!Number.isInteger(pageId) || pageId < 1) {
      throw new Error("Grist page ID must be a positive integer.");
    }
    if (!Number.isInteger(widgetId) || widgetId < 1) {
      throw new Error("Grist widget ID must be a positive integer.");
    }
    if (
      update.title === undefined &&
      update.description === undefined &&
      update.chartType === undefined &&
      update.chartConfig === undefined &&
      update.chartAppearance === undefined &&
      update.sort === undefined &&
      update.selectBy === undefined &&
      update.customWidgetSettings === undefined &&
      update.calendarConfig === undefined &&
      update.gridOptions === undefined &&
      update.visibleFields === undefined &&
      update.cardLayout === undefined &&
      update.filters === undefined
    ) {
      throw new Error("At least one widget UI field must be updated.");
    }
    if (update.visibleFields !== undefined && update.cardLayout !== undefined) {
      throw new Error(
        "visibleFields and cardLayout are separate bounded intentions; update visible fields first, then set the card layout."
      );
    }
    const guardedSort=update.expectedSort!==undefined;
    if(guardedSort&&(update.sort===undefined||
      Object.entries(update).some(([key,value])=>key!=="sort"&&key!=="expectedSort"&&value!==undefined)||
      [...(update.sort??[]),...(update.expectedSort??[])].some(item=>!PUBLIC_FORMULA_COLUMN_ID.test(item.columnId)))) {
      throw Error("Expected saved sort requires a standalone sort update with public stable column IDs.");
    }
    const guardedFilters=update.expectedFilters!==undefined;
    if(update.expectedFilters!==undefined&&(!update.filters||
      Object.entries(update).some(([key,value])=>key!=="filters"&&key!=="expectedFilters"&&value!==undefined)||
      !validGuardedFilterTargets(update.filters,update.expectedFilters))) {
      throw Error("Expected saved filters require a standalone patch on the same distinct public columns with explicit pinning.");
    }
    const guardedFieldOrder=update.expectedVisibleFieldOrder!==undefined;
    if(update.expectedVisibleFieldOrder!==undefined&&(!update.visibleFields||
      Object.entries(update).some(([key,value])=>key!=="visibleFields"&&key!=="expectedVisibleFieldOrder"&&value!==undefined)||
      !validGuardedFieldOrder(update.visibleFields,update.expectedVisibleFieldOrder)))
      throw Error("Expected grid field order requires a standalone complete public field permutation without widths.");
    const chartIntention=update.chartConfig!==undefined?"chartConfig":update.chartAppearance!==undefined?"chartAppearance":undefined;
    if(update.expectedChartConfig!==undefined&&update.chartConfig===undefined)
      throw Error("Expected chart roles require a desired chart configuration.");
    if(update.expectedChartAppearance!==undefined&&update.chartAppearance===undefined)
      throw Error("Expected chart appearance requires a desired chart appearance patch.");
    if(chartIntention&&Object.entries(update).some(([key,value])=>key!==chartIntention&&
      !(chartIntention==="chartAppearance"&&key==="expectedChartAppearance")&&
      !(chartIntention==="chartConfig"&&key==="expectedChartConfig")&&value!==undefined)) {
      throw new Error("Chart roles and appearance are separate bounded intentions.");
    }
    const guardedCardLayout=update.expectedCardLayout!==undefined;
    if(guardedCardLayout&&(!update.cardLayout||Object.entries(update).some(([key,value])=>
      key!=="cardLayout"&&key!=="expectedCardLayout"&&value!==undefined)))
      throw Error("Expected Card layout requires a standalone desired Card layout.");
    const guardedCalendar=update.expectedCalendarConfig!==undefined;
    if(guardedCalendar&&(!update.calendarConfig||Object.entries(update).some(([key,value])=>
      key!=="calendarConfig"&&key!=="expectedCalendarConfig"&&value!==undefined)))
      throw Error("Expected calendar mapping requires a standalone calendarConfig update.");
    const frozenIntent=update.gridOptions?.frozenColumnIds!==undefined;
    const rowHeightIntent=update.gridOptions?.rowHeight!==undefined;
    const verifiedGridIntent=frozenIntent||rowHeightIntent;
    if(verifiedGridIntent&&Object.entries(update).some(([key,value])=>key!=="gridOptions"&&value!==undefined))
      throw Error("Frozen columns and row height require a standalone gridOptions update.");
    const grantsWidgetData = update.customWidgetSettings?.access !== undefined &&
      update.customWidgetSettings.access !== "none";
    const trustedSourceKey = update.selectBy?.trustedSourceKey;
    if (trustedSourceKey !== undefined && (update.selectBy?.sourceColumnId !== undefined ||
        update.selectBy?.targetColumnId !== undefined ||
        Object.entries(update).some(([key, value]) => key !== "selectBy" && value !== undefined))) {
      throw new Error("Trusted custom widget sources require a separate direct select-by update.");
    }

    return this.execute("update_page_widget", documentIdOrUrl, 1, async (id) => {
      const trustedSource = trustedSourceKey === undefined ? undefined : approvedWidgets(
        process.env.GIA_TRUSTED_CUSTOM_WIDGETS_JSON, process.env.GRIST_BASE_URL ?? ""
      ).find(item => item.key === trustedSourceKey && item.allowSelectBy === true);
      if (trustedSourceKey !== undefined) {
        if (!trustedSource) throw new Error("Widget is not operator-approved as a select-by source.");
        await this.inner.assertDocumentOwner(id);
      }
      const usesColumnSelectBy =
        update.selectBy !== undefined &&
        update.selectBy !== null &&
        (update.selectBy.sourceColumnId !== undefined ||
          update.selectBy.targetColumnId !== undefined);
      const tableResponse = await this.inner.listTables(id, {
        expandColumns:
          usesColumnSelectBy ||
          update.sort !== undefined ||
          update.customWidgetSettings !== undefined ||
          update.calendarConfig !== undefined ||
          chartIntention !== undefined || verifiedGridIntent ||
          update.visibleFields !== undefined ||
          update.cardLayout !== undefined ||
          update.filters !== undefined
      });
      const before = await this.loadDocumentUi(
        id,
        tableResponse,
        update.visibleFields !== undefined || update.cardLayout !== undefined || chartIntention !== undefined || verifiedGridIntent || guardedCalendar,
        update.filters !== undefined
      );
      assertCompleteUiSnapshot(before);
      const page = before.pages.find((candidate) => candidate.id === pageId);
      if (!page) {
        throw new Error(`Grist page ${pageId} does not exist in document "${id}".`);
      }
      const target = page.widgets.find((candidate) => candidate.id === widgetId);
      if (!target) {
        throw new Error(`Grist widget ${widgetId} does not exist on page ${pageId}.`);
      }
      const config = update.customWidgetSettings;
      const needsStandingGrant = grantsWidgetData && config?.confirmDataAccess !== true;
      const needsDirectOptions = target.type === "custom" &&
        target.customWidgetSettings?.widgetId === undefined &&
        (config?.optionsPatch !== undefined || config?.resetWidgetOptions === true);
      const registeredDirect = target.type === "custom" && (needsStandingGrant || needsDirectOptions) &&
        approvedWidgets(process.env.GIA_TRUSTED_CUSTOM_WIDGETS_JSON, process.env.GRIST_BASE_URL ?? "")
          .some(item => item.directUrl === true && matchesTrustedWidgetSelection(target.options, item));
      if (needsStandingGrant && !registeredDirect) {
        throw new Error("Granting data access outside a registered direct selection requires confirmDataAccess:true.");
      }
      const approvedDirect = needsDirectOptions && registeredDirect;
      if (grantsWidgetData || config?.resetWidgetOptions === true || approvedDirect) {
        // Raising remote data access or clearing its persisted configuration requires native Owner.
        await this.inner.assertDocumentOwner(id);
      }
      if (update.chartType !== undefined && target.type !== "chart") {
        throw new Error(`Grist widget ${widgetId} is not a chart widget.`);
      }
      if (update.calendarConfig !== undefined && target.type !== "calendar") {
        throw new Error(`Grist widget ${widgetId} is not a calendar widget.`);
      }
      if (
        update.cardLayout !== undefined &&
        target.type !== "single" &&
        target.type !== "detail"
      ) {
        throw new Error(
          `Grist widget ${widgetId} is not a Card or Card List widget.`
        );
      }
      if (
        update.cardLayout !== undefined &&
        target.cardLayoutNormalizationIncomplete
      ) {
        throw new Error(
          `Grist widget ${widgetId} has incomplete or unsupported current card-layout metadata; refusing to overwrite it.`
        );
      }

      const adapterUpdate: Parameters<GristUiActionsAdapter["updatePageWidget"]>[2] = {};
      const expectedTitle = update.title !== undefined ? update.title.trim() : undefined;
      if (expectedTitle !== undefined) {
        adapterUpdate.title = expectedTitle;
      }
      const expectedDescription =
        update.description !== undefined ? update.description.trim() : undefined;
      if (expectedDescription !== undefined) {
        adapterUpdate.description = expectedDescription;
      }
      const expectedChartType = update.chartType;
      if (expectedChartType !== undefined) {
        adapterUpdate.chartType = expectedChartType;
      }
      const expectedSortColRefs =
        update.sort !== undefined
          ? resolveWidgetSort(target, tableResponse, update.sort)
          : undefined;
      let sortChanged=true;
      if(update.expectedSort!==undefined) {
        if(!target.tableId||!PUBLIC_FORMULA_COLUMN_ID.test(target.tableId)||
          target.sortNormalizationIncomplete!==false||expectedSortColRefs===undefined)
          throw Error("Complete public native saved-sort metadata required.");
        const prior=resolveWidgetSort(target,tableResponse,update.expectedSort);
        sortChanged=!sameSortSpec(target.sortColRefs,expectedSortColRefs);
        if(sortChanged&&!sameSortSpec(target.sortColRefs,prior))
          throw Error("Native saved sort conflicts with expected and desired state; reconcile first.");
      }
      if (expectedSortColRefs !== undefined&&sortChanged) {
        adapterUpdate.sortColRefs = expectedSortColRefs;
      }

      const expectedChartConfig=update.chartConfig!==undefined?
        planGuardedChartConfig(target,tableResponse,before[SECTION_FIELDS_METADATA],update.chartConfig,update.expectedChartConfig):undefined;
      const expectedChartAppearance=update.chartAppearance!==undefined?
        planGuardedPresentation(target,update.chartAppearance,update.expectedChartAppearance,resolveChartAppearanceUpdate,"chart appearance"):undefined;
      const expectedChart=expectedChartConfig??expectedChartAppearance;
      const expectedCalendarConfig =
        update.calendarConfig !== undefined
          ? planGuardedCalendarConfig(
              target,
              tableResponse,
              update.calendarConfig,
              update.expectedCalendarConfig
            )
          : undefined;
      let expectedOptions =
        update.customWidgetSettings !== undefined
          ? resolveCustomWidgetSettingsUpdate(
              target,
              tableResponse,
              update.customWidgetSettings,
              approvedDirect
            )
          : expectedChart??expectedCalendarConfig;
      if (update.gridOptions !== undefined) {
        expectedOptions = resolveGridOptionsUpdate(
          expectedOptions !== undefined
            ? { ...target, options: expectedOptions.options }
            : target,
          update.gridOptions,
          frozenIntent?{tables:tableResponse,fields:before[SECTION_FIELDS_METADATA]}:undefined
        );
      }
      const gridChanged=verifiedGridIntent&&!sameJsonValue(target.options,expectedOptions?.options);
      if (expectedOptions !== undefined && expectedChart?.optionsChanged!==false) {
        adapterUpdate.optionsJson = expectedOptions.optionsJson;
      }

      const expectedVisibleFields =
        update.visibleFields !== undefined
          ? resolveWidgetFieldsUpdate(
              target,
              tableResponse,
              before[SECTION_FIELDS_METADATA],
              update.visibleFields
            )
          : expectedChartConfig?.fields;
      let guardedFieldState:ReturnType<typeof nativeFieldStateWithoutPosition>|undefined;
      if(update.expectedVisibleFieldOrder!==undefined) {
        if(target.type!=="record"||!target.tableId||!PUBLIC_FORMULA_COLUMN_ID.test(target.tableId)||
          !update.visibleFields||!expectedVisibleFields)
          throw Error("Guarded visible field order requires a native grid on a public table.");
        guardWidgetFieldOrder(target,tableResponse,before[SECTION_FIELDS_METADATA],
          update.visibleFields,update.expectedVisibleFieldOrder,expectedVisibleFields);
        guardedFieldState=nativeFieldStateWithoutPosition(target,before[SECTION_FIELDS_METADATA]);
      }
      const fieldOrderChanged=guardedFieldOrder&&!!expectedVisibleFields?.reposition.length;
      if (expectedVisibleFields !== undefined) {
        adapterUpdate.visibleFields = expectedVisibleFields;
      }
      const expectedCardLayout =
        update.cardLayout !== undefined
          ? planGuardedCardLayout(
              target,
              tableResponse,
              before[SECTION_FIELDS_METADATA],
              update.cardLayout,
              update.expectedCardLayout
            )
          : undefined;
      if (expectedCardLayout?.changed) {
        adapterUpdate.cardLayoutJson = expectedCardLayout.layoutSpecJson;
      }
      const expectedFilters =
        update.filters !== undefined
          ? resolveWidgetFiltersUpdate(
              target,
              tableResponse,
              before[FILTERS_METADATA],
              update.filters
            )
          : undefined;
      const filtersChanged=expectedFilters!==undefined&&hasWidgetFilterChanges(expectedFilters);
      if(update.expectedFilters!==undefined) {
        if(!target.tableId||!PUBLIC_FORMULA_COLUMN_ID.test(target.tableId)||expectedFilters===undefined)
          throw Error("Complete public native saved-filter target required.");
        const prior=resolveWidgetFiltersUpdate(target,tableResponse,before[FILTERS_METADATA],update.expectedFilters);
        if(filtersChanged&&hasWidgetFilterChanges(prior))
          throw Error("Native saved filters conflict with expected and desired state; reconcile first.");
      }
      if (expectedFilters !== undefined) {
        adapterUpdate.filters = expectedFilters;
      }

      let reciprocalCursorPair = false;
      let summaryLinkState:Awaited<ReturnType<AuthorizedGristService["readSummaryState"]>>|undefined;
      let expectedSourceWidgetId: number | null | undefined;
      let expectedSourceColumnRef: number | undefined;
      let expectedTargetColumnRef: number | undefined;
      if (update.selectBy !== undefined) {
        if (update.selectBy === null) {
          adapterUpdate.selectBy = null;
          expectedSourceWidgetId = null;
        } else {
          const sourceWidgetId = update.selectBy.sourceWidgetId;
          if (!Number.isInteger(sourceWidgetId) || sourceWidgetId < 1) {
            throw new Error("Select-by source widget ID must be a positive integer.");
          }
          if (sourceWidgetId === widgetId) {
            throw new Error("A Grist widget cannot select itself.");
          }
          const source = page.widgets.find((candidate) => candidate.id === sourceWidgetId);
          if (!source) {
            throw new Error(`Select-by source widget ${sourceWidgetId} does not exist on page ${pageId}.`);
          }

          if (usesColumnSelectBy) {
            const resolved = resolveColumnSelectByAllowed(
              before,
              tableResponse,
              source,
              target,
              update.selectBy
            );
            adapterUpdate.selectBy = resolved;
            expectedSourceColumnRef = resolved.sourceColumnRef;
            expectedTargetColumnRef = resolved.targetColumnRef;
          } else {
            if (trustedSource) {
              assertTrustedWidgetSelectBySource(source, trustedSource);
              if (!source.tableId || source.tableRef < 1) {
                throw new Error("Trusted select-by requires a verified source table.");
              }
            }
            let allowTrustedCustomCursorPair = trustedSource?.allowReciprocalCursor === true;
            // The ordinary edge is created first. Once the pair exists,
            // replaying that edge must be a no-op, never a new cycle creation.
            if (!trustedSource && target.type === "custom" &&
                source.selectBy?.sourceSectionId === widgetId &&
                target.selectBy?.sourceSectionId === sourceWidgetId) {
              const approvedTarget = approvedWidgets(process.env.GIA_TRUSTED_CUSTOM_WIDGETS_JSON,
                process.env.GRIST_BASE_URL ?? "").find(item => item.allowReciprocalCursor === true &&
                  matchesTrustedWidgetSelection(target.options, item));
              if (approvedTarget) {
                await this.inner.assertDocumentOwner(id);
                assertTrustedWidgetSelectBySource(target, approvedTarget);
                allowTrustedCustomCursorPair = true;
              }
            }
            if(source.tableRef!==target.tableRef && !trustedSource && source.type==="record" && target.type==="record"){
              if(Object.entries(update).some(([key,value])=>key!=="selectBy"&&value!==undefined))
                throw Error("Summary drill-down requires a separate direct select-by update.");
              await this.inner.assertDocumentOwner(id);
              summaryLinkState=await this.readSummaryState(id);
            }
            assertDirectSelectByAllowed(before, source, target, trustedSource !== undefined,
              allowTrustedCustomCursorPair,summaryLinkState&&summaryDrillDownGroups(summaryLinkState.visible,summaryLinkState.complete));
            reciprocalCursorPair = source.selectBy?.sourceSectionId === widgetId;
            if (reciprocalCursorPair && Object.entries(update).some(([key, value]) => key !== "selectBy" && value !== undefined)) {
              throw new Error("Reciprocal cursor links require a separate direct select-by update.");
            }
            if ((trustedSource || reciprocalCursorPair || summaryLinkState) && target.selectBy?.sourceSectionId === sourceWidgetId &&
                target.selectBy.sourceColumnRef === undefined && target.selectBy.targetColumnRef === undefined) {
              return execution?.preview === true
                ? {documentId: id, pageId, widgetId, preview: true, pendingNativeDispatch: false}
                : { documentId: id, pageId, widget: projectPublicWidget(target) };
            }
            adapterUpdate.selectBy = { sourceSectionId: sourceWidgetId };
          }
          expectedSourceWidgetId = sourceWidgetId;
        }
      }

      if (trustedSource || reciprocalCursorPair || summaryLinkState) {
        const fresh = await this.loadDocumentUi(id);
        assertCompleteUiSnapshot(fresh);
        if (!isDeepStrictEqual(fresh.pages.find(candidate => candidate.id === pageId), page)) {
          throw new Error("Native select-by page changed before writing; reconcile first.");
        }
      }
      if(summaryLinkState && !isDeepStrictEqual(summaryLinkState,await this.readSummaryState(id)))
        throw Error("Native summary drill-down provenance changed before writing; reconcile first.");
      if (needsStandingGrant) {
        const fresh = await this.loadDocumentUi(id);
        assertCompleteUiSnapshot(fresh);
        const current = fresh.pages.find(candidate => candidate.id === pageId)
          ?.widgets.find(candidate => candidate.id === widgetId);
        if (current?.type !== target.type || current.tableRef !== target.tableRef ||
            !sameJsonValue(current.options, target.options)) {
          throw new Error("Trusted widget changed before granting data access; reconcile first.");
        }
      }
      if(expectedChart||verifiedGridIntent||guardedSort||guardedFilters||guardedFieldOrder||guardedCalendar||guardedCardLayout) {
        const freshTables=await this.inner.listTables(id,{expandColumns:true});
        const fresh=await this.loadDocumentUi(id,freshTables,!guardedSort&&!guardedFilters,guardedFilters);
        assertCompleteUiSnapshot(fresh);
        const current=fresh.pages.find(candidate=>candidate.id===pageId)?.widgets.find(candidate=>candidate.id===widgetId);
        if(!isDeepStrictEqual(current,target)||!isDeepStrictEqual(freshTables,tableResponse)||
          !isDeepStrictEqual(fresh[SECTION_FIELDS_METADATA],before[SECTION_FIELDS_METADATA])||
          !isDeepStrictEqual(fresh[FILTERS_METADATA],before[FILTERS_METADATA])) {
          throw new Error(guardedCardLayout?"Native Card layout or schema changed before writing; reconcile first.":guardedCalendar?"Native calendar mapping or schema changed before writing; reconcile first.":guardedFieldOrder?"Native grid fields or schema changed before writing; reconcile first.":guardedFilters?"Native saved filters or schema changed before writing; reconcile first.":guardedSort?"Native saved sort or schema changed before writing; reconcile first.":verifiedGridIntent?"Native verified grid configuration changed before writing; reconcile first.":"Native chart configuration changed before writing; reconcile first.");
        }
      }
      // Only the adapter knows whether a differential plan emitted native actions.
      // Let native request errors retain their typed uncertainty before acknowledgement.
      const dispatchCandidate = sortChanged&&(!guardedFilters||filtersChanged)&&(!guardedFieldOrder||fieldOrderChanged)&&
        (update.expectedChartConfig===undefined||expectedChartConfig?.changed===true)&&
        (!guardedCalendar||expectedCalendarConfig?.changed===true)&&
        (!guardedCardLayout||expectedCardLayout?.changed===true)&&
        expectedChartAppearance?.changed!==false&&(!verifiedGridIntent||gridChanged);
      if (execution?.preview === true) {
        return {documentId: id, pageId, widgetId, preview: true,
          pendingNativeDispatch: dispatchCandidate && this.uiActions.previewPageWidgetUpdate(widgetId, adapterUpdate)};
      }
      const dispatched = dispatchCandidate
        ? await this.uiActions.updatePageWidget(id, widgetId, adapterUpdate)
        : false;
      try {
        const afterTableResponse =
          update.customWidgetSettings !== undefined ||
          update.calendarConfig !== undefined ||
          chartIntention !== undefined || verifiedGridIntent || guardedSort ||
          update.visibleFields !== undefined ||
          update.cardLayout !== undefined ||
          update.filters !== undefined
            ? await this.inner.listTables(id, { expandColumns: true })
            : undefined;
        const after = await this.loadDocumentUi(
          id,
          afterTableResponse,
          update.visibleFields !== undefined || update.cardLayout !== undefined || chartIntention !== undefined || verifiedGridIntent || guardedCalendar,
          update.filters !== undefined
        );
        assertCompleteUiSnapshot(after);
        const updatedPage = after.pages.find((candidate) => candidate.id === pageId);
        const widget = updatedPage?.widgets.find((candidate) => candidate.id === widgetId);
        if (!widget) {
          throw new Error(`Updated widget ${widgetId} was not found on re-read.`);
        }
        if (reciprocalCursorPair && (!updatedPage ||
            !isDeepStrictEqual(updatedPage.widgets.filter(candidate => candidate.id !== widgetId),
              page.widgets.filter(candidate => candidate.id !== widgetId)) ||
            !sameJsonValue(widget.options, target.options))) {
          throw new Error("Reciprocal cursor link did not preserve the counterpart or other widgets.");
        }
        if(summaryLinkState){
          const withoutLink=(w:GristPageWidget)=>({...w,selectBy:undefined,selectByNormalized:undefined,
            selectByNormalizationIncomplete:undefined,nativeCursorCycleEligible:undefined});
          if(!updatedPage||!isDeepStrictEqual(summaryLinkState,await this.readSummaryState(id))||
              !isDeepStrictEqual(updatedPage.widgets.filter(candidate=>candidate.id!==widgetId),
                page.widgets.filter(candidate=>candidate.id!==widgetId))||
              !isDeepStrictEqual(withoutLink(widget),withoutLink(target)))
            throw Error("Native summary drill-down did not preserve provenance or untargeted widget state.");
        }
        if (trustedSource) {
          const source = updatedPage?.widgets.find(candidate => candidate.id === expectedSourceWidgetId);
          if (!source || source.tableRef !== widget.tableRef || source.tableId !== widget.tableId ||
              !isDeepStrictEqual(source, page.widgets.find(candidate => candidate.id === source.id)) ||
              !sameJsonValue(widget.options, target.options)) {
            throw new Error("Trusted select-by source or target changed before readback.");
          }
          assertTrustedWidgetSelectBySource(source, trustedSource);
        }
        if (expectedTitle !== undefined && widget.title !== expectedTitle) {
          throw new Error(`Updated widget ${widgetId} did not match the requested title on re-read.`);
        }
        if (
          expectedDescription !== undefined &&
          (expectedDescription === ""
            ? widget.description !== undefined
            : widget.description !== expectedDescription)
        ) {
          throw new Error(`Updated widget ${widgetId} did not match the requested description on re-read.`);
        }
        if (
          expectedChartType !== undefined &&
          widget.chartType !== expectedChartType
        ) {
          throw new Error(`Updated widget ${widgetId} did not match the requested chart type on re-read.`);
        }
        if (
          expectedSortColRefs !== undefined &&
          !sameSortSpec(widget.sortColRefs, expectedSortColRefs)
        ) {
          throw new Error(`Updated widget ${widgetId} did not match the requested saved sort on re-read.`);
        }
        if(guardedSort) {
          const withoutSort=(w:GristPageWidget)=>({...w,sortColRefs:undefined,sort:undefined,sortNormalizationIncomplete:undefined});
          if(widget.sortNormalizationIncomplete!==false||!isDeepStrictEqual(afterTableResponse,tableResponse)||
            !isDeepStrictEqual(withoutSort(widget),withoutSort(target)))
            throw Error("Native guarded saved sort did not preserve visible schema or untargeted widget state.");
        }
        if (
          expectedOptions !== undefined &&
          !sameJsonValue(widget.options, expectedOptions.options)
        ) {
          throw new Error(
            `Updated widget ${widgetId} did not preserve the exact expected options on re-read.`
          );
        }
        const frozenColumns=frozenIntent?inspectFrozenColumns(widget,{tables:afterTableResponse,fields:after[SECTION_FIELDS_METADATA]}):undefined;
        const gridRowHeight=rowHeightIntent?inspectGridRowHeight(widget):undefined;
        if(verifiedGridIntent){
          const withoutOptions=(w:GristPageWidget)=>({...w,options:undefined,gridOptions:undefined,gridOptionsNormalizationIncomplete:undefined});
          if((frozenIntent&&(!frozenColumns||frozenColumns.status!=="observed"||frozenColumns.clamped||
              !isDeepStrictEqual(frozenColumns.columnIds,update.gridOptions?.frozenColumnIds)))||
              (rowHeightIntent&&!isDeepStrictEqual(gridRowHeight,{status:"observed",...update.gridOptions?.rowHeight}))||
              !isDeepStrictEqual(afterTableResponse,tableResponse)||
              !isDeepStrictEqual(after[SECTION_FIELDS_METADATA],before[SECTION_FIELDS_METADATA])||
              !isDeepStrictEqual(withoutOptions(widget),withoutOptions(target)))
            throw Error("Native verified grid configuration did not preserve fields, schema or untargeted widget state.");
        }
        if(expectedChart&&(widget.type!==target.type||widget.tableId!==target.tableId||
          widget.tableRef!==target.tableRef||widget.chartType!==target.chartType)) {
          throw new Error("Updated native chart identity differs on re-read.");
        }
        if(expectedChartAppearance&&(!isDeepStrictEqual(after[SECTION_FIELDS_METADATA],before[SECTION_FIELDS_METADATA])||
          !isDeepStrictEqual({...widget,options:target.options,chartAppearance:target.chartAppearance,
            chartAppearanceNormalizationIncomplete:target.chartAppearanceNormalizationIncomplete},
          {...target,chartAppearance:target.chartAppearance,chartAppearanceNormalizationIncomplete:target.chartAppearanceNormalizationIncomplete}))) {
          throw new Error("Updated native chart appearance did not preserve fields and untargeted widget state.");
        }
        if(expectedChartConfig&&(widget.chartConfigNormalizationIncomplete||
          !isDeepStrictEqual(widget.chartConfig,expectedChartConfig.chartConfig)||
          !verifyChartFieldPreservation(widget,after[SECTION_FIELDS_METADATA],expectedChartConfig))) {
          throw new Error("Updated native chart roles or retained field metadata differ on re-read.");
        }
        if(update.expectedChartConfig!==undefined) {
          const withoutRoles=(w:GristPageWidget)=>({...w,options:undefined,visibleFields:undefined,
            visibleFieldsNormalizationIncomplete:undefined,chartConfig:undefined,chartConfigNormalizationIncomplete:undefined});
          const currentFields=existingWidgetFields(widget,afterTableResponse,after[SECTION_FIELDS_METADATA]);
          if(!currentFields||new Set(currentFields.map(field=>field.parentPos)).size!==currentFields.length||
            !isDeepStrictEqual(afterTableResponse,tableResponse)||
            !isDeepStrictEqual(withoutRoles(widget),withoutRoles(target)))
            throw Error("Guarded native chart roles did not preserve visible schema or untargeted observed widget state.");
        }
        if (
          expectedCalendarConfig !== undefined &&
          (widget.calendarConfigNormalizationIncomplete ||
            !sameCalendarConfig(
              widget.calendarConfig,
              expectedCalendarConfig.calendarConfig
            ))
        ) {
          throw new Error(
            `Updated widget ${widgetId} did not match the requested calendar configuration on re-read.`
          );
        }
        if(guardedCalendar) {
          const withoutMapping=(w:GristPageWidget)=>({...w,options:undefined,calendarConfig:undefined,calendarConfigNormalizationIncomplete:undefined});
          if(!isDeepStrictEqual(afterTableResponse,tableResponse)||
            !isDeepStrictEqual(after[SECTION_FIELDS_METADATA],before[SECTION_FIELDS_METADATA])||
            !isDeepStrictEqual(withoutMapping(widget),withoutMapping(target)))
            throw Error("Guarded native calendar mapping did not preserve schema, fields or untargeted observed widget state.");
        }
        if (
          expectedVisibleFields !== undefined &&
          (widget.visibleFieldsNormalizationIncomplete ||
            !sameJsonValue(widget.visibleFields, expectedVisibleFields.expected))
        ) {
          throw new Error(
            `Updated widget ${widgetId} did not match the requested visible fields on re-read.`
          );
        }
        if(guardedFieldState) {
          const withoutFields=(w:GristPageWidget)=>({...w,visibleFields:undefined,visibleFieldsNormalizationIncomplete:undefined});
          const currentFields=existingWidgetFields(widget,afterTableResponse,after[SECTION_FIELDS_METADATA]);
          if(!currentFields||new Set(currentFields.map(field=>field.parentPos)).size!==currentFields.length||
            !isDeepStrictEqual(nativeFieldStateWithoutPosition(widget,after[SECTION_FIELDS_METADATA]),guardedFieldState)||
            !isDeepStrictEqual(afterTableResponse,tableResponse)||
            !isDeepStrictEqual(withoutFields(widget),withoutFields(target)))
            throw Error("Native guarded grid field order did not preserve field identities, options, schema or untargeted widget state.");
        }
        if (
          expectedCardLayout !== undefined &&
          (widget.cardLayoutNormalizationIncomplete ||
            !sameJsonValue(widget.cardLayout, expectedCardLayout.expectedLayout))
        ) {
          throw new Error(
            `Updated widget ${widgetId} did not match the requested card layout on re-read.`
          );
        }
        if(guardedCardLayout&&expectedCardLayout) {
          const withoutLayout=(w:GristPageWidget)=>({...w,layoutSpec:undefined,cardLayout:undefined,cardLayoutNormalizationIncomplete:undefined});
          if(!isDeepStrictEqual(widget.layoutSpec,JSON.parse(expectedCardLayout.layoutSpecJson))||
            !isDeepStrictEqual(afterTableResponse,tableResponse)||
            !isDeepStrictEqual(after[SECTION_FIELDS_METADATA],before[SECTION_FIELDS_METADATA])||
            !isDeepStrictEqual(withoutLayout(widget),withoutLayout(target)))
            throw Error("Guarded native Card layout did not preserve schema, fields or untargeted observed widget state.");
        }
        if (
          expectedFilters !== undefined &&
          !verifyWidgetFiltersUpdate(widget,afterTableResponse,after[FILTERS_METADATA],expectedFilters)
        ) {
          throw new Error(
            `Updated widget ${widgetId} did not match the requested persistent filters on re-read.`
          );
        }
        if(guardedFilters) {
          const withoutFilters=(w:GristPageWidget)=>({...w,filters:undefined,protectedFilterColumnIds:undefined,filtersNormalizationIncomplete:undefined});
          if(!isDeepStrictEqual(afterTableResponse,tableResponse)||
            !isDeepStrictEqual(withoutFilters(widget),withoutFilters(target)))
            throw Error("Native guarded saved filters did not preserve visible schema or untargeted widget state.");
        }
        if (expectedSourceWidgetId === null && widget.selectBy !== undefined) {
          throw new Error(`Updated widget ${widgetId} still had a select-by link after clearing it.`);
        }
        if (
          typeof expectedSourceWidgetId === "number" &&
          (widget.selectBy?.sourceSectionId !== expectedSourceWidgetId ||
            widget.selectBy.sourceColumnRef !== expectedSourceColumnRef ||
            widget.selectBy.targetColumnRef !== expectedTargetColumnRef)
        ) {
          throw new Error(`Updated widget ${widgetId} did not match the requested select-by link on re-read.`);
        }
        return { documentId: id, pageId,
          widget: {...projectPublicWidget(widget),...(frozenColumns?{frozenColumns}:{}),...(gridRowHeight?{gridRowHeight}:{})},
          ...(guardedSort?{changed:sortChanged,persistedSortVerified:true,nativeRenderingQualified:false}:{}),
          ...(guardedFilters?{changed:filtersChanged,persistedFiltersVerified:true,nativeSelectionQualified:false}:{}),
          ...(guardedFieldOrder?{changed:fieldOrderChanged,persistedFieldOrderVerified:true,nativeRenderingQualified:false}:{}),
          ...(guardedCalendar?{changed:expectedCalendarConfig?.changed,persistedCalendarConfigVerified:true,nativeRenderingQualified:false}:{}),
          ...(guardedCardLayout?{changed:expectedCardLayout?.changed,persistedCardLayoutVerified:true,nativeRenderingQualified:false}:{}),
          ...(verifiedGridIntent?{changed:gridChanged,nativeRenderingQualified:false}:{}),
          ...(frozenIntent?{persistedFrozenColumnsVerified:true}:{}),
          ...(rowHeightIntent?{persistedRowHeightVerified:true}:{}),
          ...(expectedChartConfig?{changed:expectedChartConfig.changed,persistedChartConfigVerified:true,nativeRenderingQualified:false}:{}),
          ...(expectedChartAppearance?{changed:expectedChartAppearance.changed,persistedChartAppearanceVerified:true,nativeRenderingQualified:false}:{}) };
      } catch (error) {
        if (dispatched === false) {
          throw new Error("Widget state could not be verified; no native write was dispatched. Inspect before retry.");
        }
        throw new UiWriteVerificationError(
          "update_page_widget",
          error instanceof Error ? error.message : "Updated widget could not be verified.",
          dispatched === true ? "acknowledged" : undefined
        );
      }
    });
  }

  async listTables(
    documentIdOrUrl: string,
    options: { expandColumns?: boolean } = {}
  ): Promise<unknown> {
    return this.execute("list_tables", documentIdOrUrl, undefined, async (id) =>
      projectPublicTables(await this.inner.listTables(id, options))
    );
  }

  async listColumns(
    documentIdOrUrl: string,
    tableId: string,
    options: { hidden?: boolean } = {}
  ): Promise<unknown> {
    return this.execute("list_columns", documentIdOrUrl, undefined, async (id) => {
      assertPublicTableId(tableId);
      return projectPublicColumns(await this.inner.listColumns(id, tableId, options));
    });
  }

  async queryRecords(
    documentIdOrUrl: string,
    tableId: string,
    options: QueryRecordsOptions = {}
  ): Promise<unknown> {
    return this.execute("query_records", documentIdOrUrl, undefined, (id) => {
      assertPublicTableId(tableId);
      return this.inner.queryRecords(id, tableId, options);
    });
  }

  /** Observe one native row ID and an optional control, without returning cells. */
  async observeRecordAccess(documentId: string, tableId: string, recordId: number,
    columnId?: string, controlRecordId?: number): Promise<unknown> {
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(documentId) ||
        !Number.isSafeInteger(recordId) || recordId < 1) {
      throw new Error("A plain document ID and positive safe record ID are required.");
    }
    if (controlRecordId !== undefined && (!Number.isSafeInteger(controlRecordId) ||
        controlRecordId < 1 || controlRecordId === recordId)) {
      throw new Error("The control record ID must be positive, safe and distinct from the target.");
    }
    const ids = controlRecordId === undefined ? [recordId] : [recordId, controlRecordId];
    const {rows, columnIds: _columns, ...scope} = await this.readRecordAccess(
      documentId, tableId, ids, columnId === undefined ? [] : [columnId]);
    const legacy = (row: typeof rows[number]) => ({
      observation: row.observation,
      ...(columnId === undefined ? {} : {fieldObservation: row.fields[0]!.observation})
    });
    return {...scope, recordId, ...(columnId === undefined ? {} : {columnId}),
      ...legacy(rows[0]!), ...(controlRecordId === undefined ? {} :
        {control: {recordId: controlRecordId, ...legacy(rows[1]!)}})};
  }

  /** Observe a bounded explicit matrix, with one native read and no cell values. */
  async observeRecordsAccess(documentId: string, tableId: string,
    recordIds: number[], columnIds: string[], expectations?:readonly CalculationExpectation[]): Promise<unknown> {
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(documentId) ||
        !Array.isArray(recordIds) || recordIds.length < 1 || recordIds.length > 16 ||
        new Set(recordIds).size !== recordIds.length ||
        recordIds.some(id => !Number.isSafeInteger(id) || id < 1)) {
      throw new Error("A plain document ID and 1–16 distinct positive safe record IDs are required.");
    }
    if (!Array.isArray(columnIds) || columnIds.length > 16 ||
        new Set(columnIds).size !== columnIds.length) {
      throw new Error("Provide 0–16 distinct public field IDs.");
    }
    if(expectations!==undefined&&(!validCalculationExpectations(expectations,recordIds,columnIds)||
      expectations.some(item=>!PUBLIC_FORMULA_COLUMN_ID.test(item.columnId)))) {
      throw Error("Provide distinct supported expectations for explicitly selected public record and column IDs.");
    }
    return this.readRecordAccess(documentId, tableId, recordIds, columnIds, expectations);
  }

  private async readRecordAccess(documentId: string, tableId: string,
    ids: number[], columnIds: string[], expectations?:readonly CalculationExpectation[]) {
    assertPublicTableId(tableId);
    if (columnIds.some(columnId => typeof columnId !== "string" ||
        !/^(?!_grist_|gristHelper_|id$)[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(columnId))) {
      throw new Error("A plain public field ID is required.");
    }
    // execute returns the callback result with its native scope and authorization.
    return this.execute("query_records", documentId, ids.length, async id => {
      if (this.inner.maxReadRecords > 0 && this.inner.maxReadRecords < ids.length) {
        throw new Error("Record access observation exceeds the configured read limit.");
      }
      const scope = {documentId: id, tableId, operation: "read",
        channel: "native_rest_api", identity: "current_grist_credential", policyAttested: false,
        columnIds};
      const outcome = (recordId: number, observation: string, fields?: Record<string, unknown>) => ({
        recordId, observation, fields: columnIds.map(columnId => {
          const value = fields?.[columnId];
          return {columnId, observation: !fields ? "unknown" :
            !Object.hasOwn(fields, columnId) ? "not_returned" :
            Array.isArray(value) && value[0] === "C" ?
              (value.length === 1 ? "censored" : "unknown") : "returned"};
        })
      });
      const shared = (observation: string) => ({...scope,
        rows: ids.map(recordId => outcome(recordId, observation))});
      try {
        const response = await this.inner.queryRecords(id, tableId, {
          filter: {id: ids}, limit: ids.length, hidden: false,
          ...(columnIds.length === 0 ? {} : {cellFormat: "typed"})
        });
        const rows = selectNativeRows(response, ids);
        if (!rows) return shared("unknown");
        return {...scope, rows: ids.map(recordId => rows.has(recordId)
          ? outcome(recordId, "visible", rows.get(recordId))
          : outcome(recordId, "not_returned")),
          ...(expectations===undefined?{}:{expectations:projectNativeExpectations(rows,columnIds,expectations)})};
      } catch (error) {
        // HTTP refusal is a request-level observation, not proof of its cause.
        return shared(error instanceof GristApiError && error.status === 403
          ? "http_403" : "unknown");
      }
    });
  }

  async createRecords(
    documentIdOrUrl: string,
    tableId: string,
    records: NewGristRecord[]
  ): Promise<unknown> {
    return this.execute("create_records", documentIdOrUrl, records.length, (id) => {
      assertPublicTableId(tableId);
      return this.inner.createRecords(id, tableId, records);
    });
  }


  /** Reconcile one Owner-visible row by an explicit supported key. */
  async ensureRecord(
    documentIdOrUrl: string, tableId: string, keyColumnId: SeedKey,
    record: NewGristRecord, options:{preview?:boolean}={}
  ): Promise<unknown> {
    return this.reconcileKeyedRecords("ensure_record", documentIdOrUrl, tableId, keyColumnId, [record], options);
  }

  /** Reconcile a bounded group of Owner-visible keyed rows. */
  async ensureRecords(
    documentIdOrUrl: string, tableId: string, keyColumnId: SeedKey,
    records: NewGristRecord[], options:{preview?:boolean}={}
  ): Promise<unknown> {
    return this.reconcileKeyedRecords("ensure_records", documentIdOrUrl, tableId, keyColumnId, records, options);
  }

  private async reconcileKeyedRecords(
    operation: "ensure_record" | "ensure_records", documentIdOrUrl: string,
    tableId: string, keyColumnId: SeedKey, records: NewGristRecord[],
    {preview=false}:{preview?:boolean}={}
  ): Promise<unknown> {
    const single = operation === "ensure_record";
    assertPublicTableId(tableId);
    const composite=typeof keyColumnId!=="string";
    const keyColumns=seedKeyColumns(keyColumnId);
    if ((typeof keyColumnId==="string"? !keyColumnId.trim()||keyColumnId.startsWith("_grist_"):
        !compositeSeedKeySupported(keyColumnId)) ||
        records.length < (single ? 1 : 2) || records.length > (single ? 1 : 16)) {
      throw new Error(single
        ? "A nonempty Text reconciliation key and at most 32 explicit fields are required."
        : "Batch reconciliation requires 2–16 records and a public Text key.");
    }
    const keys = records.map(record => {
      const fields = record?.fields;
      if (!fields || Object.keys(fields).length < 1 || Object.keys(fields).length > 32) {
        throw new Error(single
          ? "A nonempty Text reconciliation key and at most 32 explicit fields are required."
          : "Each keyed record requires a nonempty Text key and at most 32 fields.");
      }
      return seedKeyTuple(keyColumnId,fields);
    });
    if (new Set(keys.map(tuple=>JSON.stringify(tuple))).size !== keys.length) {
      throw new Error("Keyed batch contains duplicate requested Text keys.");
    }
    return this.execute(operation, documentIdOrUrl, records.length, async id => {
      if(composite&&!this.inner.nativeLookupQualified)
        throw Error("Native lookup is not qualified for this deployment.");
      // Without native Owner visibility a filtered lookup could hide duplicate rows.
      await this.inner.assertDocumentOwner(id);
      const limit = single ? 2 : 2 * records.length + 1;
      if (this.inner.maxReadRecords > 0 && this.inner.maxReadRecords < limit) {
        throw new Error(single ? "Record reconciliation requires a read limit of at least two."
          : "Keyed batch requires complete native read capacity.");
      }
      const readSchema = async () => readKeyedRecordSchema(
        await this.inner.listTables(id, {expandColumns:true}), tableId, keyColumnId, records);
      const schema = await readSchema();
      const assertCompositePolicy=async()=>{
        await this.inner.assertDocumentOwner(id);
        if(!await this.inner.hasUnrestrictedBootstrapPolicy(id))
          throw Error("Composite keys require verified unrestricted native bootstrap policy.");
      };
      if(composite){
        if(!useNativeCreateOnly(schema,keyColumnId,records,this.inner.writeBatchRecords)||
          (this.inner.maxWriteRecords>0&&records.length>this.inner.maxWriteRecords))
          throw Error("Composite keys require one homogeneous qualified native create-only batch.");
        await assertCompositePolicy();
      }
      const read = async () => {
        if(typeof keyColumnId==="string"){
          const response = await this.inner.queryRecords(id, tableId, {
            filter: { [keyColumnId]: keys.map(tuple=>tuple[0]!) }, limit, hidden: false, cellFormat: "normal"
          });
          return single ? [readUniqueKeyRecord(response, records[0]!.fields)]
            : readUniqueTextKeyRecords(response, keyColumnId, records, limit);
        }
        // Independent IN sets form a Cartesian superset. Use one bounded
        // exact native conjunction per tuple; never infer absence from a
        // truncated candidate set or merge unrelated native row identities.
        const ids:(number|undefined)[]=[];
        for(const [index,tuple] of keys.entries()){
          const response=await this.inner.queryRecords(id,tableId,{
            filter:Object.fromEntries(keyColumns.map((column,i)=>[column,[nativeLookupValue(tuple[i]!)]])),
            limit:2,hidden:false,cellFormat:"typed"
          });
          const recordId=readUniqueKeyRecord(response,records[index]!.fields);
          if(recordId!==undefined&&ids.includes(recordId))
            throw Error("Native tuple read returned an ambiguous row identity.");
          ids.push(recordId);
        }
        return ids;
      };
      const before = await read();
      const missing = records.map((record, index) => ({record, index}))
        .filter(item => before[item.index] === undefined);
      const result = (ids: (number | undefined)[], createdIndices: number[]) => ({
        documentId: id, tableId,
        ...(single ? { recordId: ids[0], persistedRecordVerified: true } : {
          recordIds: ids, createdIndices,
          persistedRecordsVerified: true
        }),
        changed: createdIndices.length>0
      });
      const seeds=missing.map(item=>item.record);
      const createOnly=composite||this.inner.nativeLookupQualified&&missing.length>0&&useNativeCreateOnly(schema,keyColumnId,seeds,this.inner.writeBatchRecords)&&
        await this.inner.hasUnrestrictedBootstrapPolicy(id);
      if ((missing.length > 0 && !isDeepStrictEqual(before, await read())) ||
          !isDeepStrictEqual(schema, await readSchema())) {
        throw new Error(single ? "Native record or schema changed before creation; reconcile first."
          : "Native schema or keyed batch changed before creation; reconcile first.");
      }
      if(composite)await assertCompositePolicy();
      // Legacy POST enforces this same pending-write cap at dispatch. Check
      // before the shared preview boundary, including the zero-disabled case.
      if(this.inner.maxWriteRecords>0&&missing.length>this.inner.maxWriteRecords)
        throw Error(`Write count ${missing.length} exceeds configured maximum ${this.inner.maxWriteRecords}.`);
      if(preview)return {documentId:id,tableId,preview:true,
        recordIds:before.map(recordId=>recordId??null),
        pendingCreationIndices:missing.map(item=>item.index)};
      if (!missing.length) return result(before, []);
      let acknowledged = false;
      let createdIds: (number|null)[] | undefined;
      try {
        const response = createOnly
          ? await this.inner.createMissingKeyedRecords(id,tableId,keyColumnId,seeds)
          : await this.inner.createRecords(id,tableId,seeds);
        acknowledged = true;
        createdIds = createOnly ? acknowledgedCreateOnlyIds(response,missing.length)
          : acknowledgedRecordIds(response,missing.length);
        const after = await read();
        const schemaAfter=await readSchema();
        if(composite)await this.inner.assertDocumentOwner(id);
        if(createOnly&&!await this.inner.hasUnrestrictedBootstrapPolicy(id)){
          createdIds=undefined;
          throw Error("Native create-only policy changed during reconciliation.");
        }
        if (after.some((recordId, index) =>
          recordId === undefined ||
          (before[index] !== undefined && before[index] !== recordId)) ||
          missing.some(({index}, position) => createdIds![position]!==null&&after[index] !== createdIds![position]) ||
          !isDeepStrictEqual(schema, schemaAfter)) {
          throw new Error("Native keyed batch did not persist all expected stable rows.");
        }
        return result(after,missing.filter((_item,position)=>createdIds![position]!==null).map(item=>item.index));
      } catch (error) {
        // A skipped slot alone can disclose a hidden key after concurrent
        // policy drift. Only report skips corroborated by visible readback.
        // A single native creation has no completed prefix or remaining suffix.
        // Retain its original error envelope and no extra recovery read.
        if (single) {
          if (!acknowledged && !(error instanceof UncertainWriteError) && !isUncertainGristEffect(error))
            throw error;
          throw new UncertainWriteError(operation, 0, 0, 1, 1, 0, 0, [],
            acknowledged ? undefined : error instanceof UncertainWriteError ? error.cause : error);
        }
        const innerBatch = !acknowledged &&
          (error instanceof PartialBatchError || error instanceof UncertainWriteError) ? error : undefined;
        // createRecords reports transport/HTTP write uncertainty explicitly.
        // A first definite refusal (including local pre-dispatch guards) is
        // not response loss and must not be "recovered" from unrelated rows.
        if (!acknowledged && !innerBatch && !isUncertainGristEffect(error)) throw error;

        const acknowledgedPrefix = acknowledged ? missing.length : innerBatch?.completedItems ?? 0;
        const uncertainDispatchItems = acknowledged ? 0 : innerBatch instanceof UncertainWriteError
          ? innerBatch.uncertainItems : innerBatch ? 0 : missing.length;
        const remainingItems = innerBatch?.remainingItems ?? 0;
        const remainingBatches = innerBatch?.remainingBatches ?? 0;
        let notAppliedItems = innerBatch instanceof PartialBatchError ? innerBatch.failedItems : 0;
        if (innerBatch && acknowledgedPrefix > 0) {
          try {
            createdIds = acknowledgedRecordIds({
              batches: innerBatch.completedBatches, results: innerBatch.confirmedResults
            }, acknowledgedPrefix);
          } catch { /* No trustworthy mapping for the acknowledged prefix. */ }
        }

        const confirmed: { requestIndex: number; recordId: number }[] = [];
        const recoveryObservations: { requestIndex: number; recordId: number }[] = [];
        try {
          const after = await read();
          if(composite)await this.inner.assertDocumentOwner(id);
          if (isDeepStrictEqual(schema, await readSchema()) &&
            (!createOnly||await this.inner.hasUnrestrictedBootstrapPolicy(id)) &&
            after.every((recordId, index) => before[index] === undefined || before[index] === recordId)) {
            missing.forEach(({index}, position) => {
              const recordId = after[index];
              if (recordId === undefined) return;
              if (position < acknowledgedPrefix) {
                if (createdIds?.[position] === recordId) confirmed.push({requestIndex:index,recordId});
                else if (createdIds?.[position] === null) notAppliedItems++;
              } else if (position < acknowledgedPrefix + uncertainDispatchItems) {
                // A matching row may have been inserted by a concurrent writer.
                // This is observation only, never a confirmed write effect.
                recoveryObservations.push({requestIndex:index,recordId});
              }
            });
          }
        } catch { /* Ambiguous post-state remains uncertain, never assume no effect. */ }
        if(createOnly&&notAppliedItems===missing.length)
          throw Error("Native keyed reconciliation could not verify the original operation.");
        if (innerBatch instanceof PartialBatchError && confirmed.length === acknowledgedPrefix) {
          throw new PartialBatchError(operation, innerBatch.completedBatches,
            confirmed.length, innerBatch.failedBatch, innerBatch.cause, confirmed,
            notAppliedItems, remainingBatches, remainingItems);
        }
        throw new UncertainWriteError(
          operation, 0, confirmed.length, 1,
          missing.length - confirmed.length - remainingItems - notAppliedItems,
          remainingBatches, remainingItems, confirmed,
          acknowledged ? undefined : innerBatch instanceof UncertainWriteError ? innerBatch.cause : error,
          { recoveryObservations, notAppliedItems }
        );
      }
    });
  }

  /** Reconcile explicitly named supported stored cells; never infer a missing row or overwrite a conflict. */
  async reconcileRecord(documentIdOrUrl:string,tableId:string,recordId:number,
    expected:Record<string,unknown>,fields:Record<string,unknown>,
    options:{requireNativeMatch?:boolean;preview?:boolean}={}):Promise<unknown> {
    return this.reconcileStoredRows("reconcile_record",documentIdOrUrl,tableId,[{recordId,expected,fields}],options);
  }

  async reconcileRecords(documentIdOrUrl:string,tableId:string,records:RecordReconciliation[],
    options:{requireNativeMatch?:boolean;preview?:boolean}={}):Promise<unknown> {
    return this.reconcileStoredRows("reconcile_records",documentIdOrUrl,tableId,records,options);
  }

  async deleteVerifiedRecords(documentIdOrUrl:string,tableId:string,records:RecordExpectation[],
    options:{preview?:boolean}={}):Promise<unknown> {
    // Deletion uses the same typed field/schema comparison, with no desired write.
    return this.reconcileStoredRows("delete_verified_records",documentIdOrUrl,tableId,
      records.map(row=>({...row,fields:row.expected})),options);
  }

  private async reconcileStoredRows(operation:"reconcile_record"|"reconcile_records"|"delete_verified_records",
    documentIdOrUrl:string,tableId:string,records:RecordReconciliation[],
    {requireNativeMatch=false,preview=false}:{requireNativeMatch?:boolean;preview?:boolean}={}):Promise<unknown> {
    const single=operation==="reconcile_record",deletion=operation==="delete_verified_records";
    const requiresPolicy=deletion||requireNativeMatch;
    assertPublicTableId(tableId);
    if(!Array.isArray(records)||records.length<(single||deletion?1:2)||records.length>(single?1:16))
      throw Error("Provide one reconciliation row, 2–16 batch rows or 1–16 deletion targets.");
    const keys=[...new Set(records.flatMap(row=>
      validateRecordReconciliation(row.recordId,row.expected,row.fields)))].sort();
    if(keys.length>MAX_RECONCILIATION_COLUMNS)
      throw Error("Record reconciliation exceeds the 32-column union bound.");
    if(requireNativeMatch&&!records.every(row=>nativeMatchSupported(row.expected,row.fields)))
      throw Error("Native conditional matching requires 1–8 selected supported scalar or ordinary Ref fields.");
    const ids=records.map(row=>row.recordId);
    if(new Set(ids).size!==ids.length)throw Error("Batch reconciliation requires distinct record IDs.");
    return this.execute(operation,documentIdOrUrl,records.length,async id=>{
      if(requireNativeMatch&&!this.inner.nativeLookupQualified)
        throw Error("Native lookup is not qualified for this deployment.");
      await this.inner.assertDocumentOwner(id);
      if(!single&&this.inner.maxWriteRecords>0&&records.length>this.inner.maxWriteRecords)
        throw Error("Record reconciliation exceeds the configured write limit.");
      const assertPolicy=async()=>{
        if(!await this.inner.hasUnrestrictedBootstrapPolicy(id))
          throw Error("Verified deletion or native conditional matching requires unrestricted native bootstrap policy.");
      };
      const assertOwnerPolicy=async()=>{
        await this.inner.assertDocumentOwner(id);
        await assertPolicy();
      };
      if(requiresPolicy){
        if(records.length>this.inner.writeBatchRecords)
          throw Error("Operation requires one bounded native write batch.");
        await assertPolicy();
      }
      const readSchema=async()=>recordReconciliationSchema(
        await this.inner.listTables(id,{expandColumns:true}),tableId,keys,records,requireNativeMatch);
      const before=await readSchema();
      const readRows=()=>this.inner.queryRecords(id,tableId,{filter:{id:ids},limit:ids.length,hidden:false,cellFormat:"typed"});
      const read=async()=>readReconciliationValues(await readRows(),records,before,requireNativeMatch);
      const values=await read();
      const patches=records.map(({recordId,expected,fields},index)=>({
        id:recordId,fields:planRecordReconciliation(values[index]!,expected,fields,requireNativeMatch)
      })).filter(row=>Object.keys(row.fields).length>0);
      const changed=deletion||patches.length>0;
      if(requiresPolicy)await assertOwnerPolicy();
      if(changed&&patches.length>this.inner.writeBatchRecords)
        throw Error("Reconciliation requires one bounded native write bundle; split the request.");
      if(changed&&!isDeepStrictEqual(values,await read()))
        throw Error("Native reconciliation values changed before writing; reconcile first.");
      if(!isDeepStrictEqual(before,await readSchema()))
        throw Error("Native reconciliation schema changed before writing; reconcile first.");
      if(preview)return {documentId:id,tableId,preview:true,...(deletion?
        {pendingDeletionRecordIds:ids}:
        {recordIds:ids,pendingChanges:patches.map(({id,fields})=>({recordId:id,columnIds:Object.keys(fields).sort()}))})};
      const writeIds=deletion?ids:patches.map(row=>row.id);
      const result=()=>({documentId:id,tableId,changed,
        ...(requireNativeMatch?{nativeMatch:changed?"matched":"not_dispatched"}:{}),...(deletion?
        {recordIds:ids,deletedRecordIds:ids,persistedAbsenceVerified:true}:single
        ? {recordId:ids[0],persistedRecordVerified:true}
        : {recordIds:ids,updatedRecordIds:patches.map(row=>row.id),persistedRecordsVerified:true})});
      if(!changed)return result();
      // One fixed native bundle; never pad or rewrite already-desired fields.
      let matchedIds:number[]=[];
      const uncertainNativeMatch=(cause:unknown)=>new UncertainWriteError(operation,0,0,1,writeIds.length,0,0,[],cause,undefined,writeIds);
      try {
        if(deletion)await this.inner.deleteReconciledRecords(id,tableId,ids);
        else if(requireNativeMatch){
          const observedById=new Map(records.map((row,index)=>[row.recordId,values[index]!]));
          matchedIds=await this.inner.updateConditionallyReconciledRecords(id,tableId,
            patches.map(row=>({...row,expected:observedById.get(row.id)!})));
        }
        else await this.inner.updateReconciledRecords(id,tableId,patches);
      } catch(error) {
        if(requireNativeMatch&&isUncertainGristEffect(error))throw uncertainNativeMatch(error);
        if(!single&&error instanceof UncertainWriteError)
          throw new UncertainWriteError(operation,error.completedBatches,error.completedItems,
            error.uncertainBatch,error.uncertainItems,error.remainingBatches,error.remainingItems,
            error.confirmedResults,error.cause,undefined,writeIds);
        throw error;
      }
      if(requireNativeMatch){
        // Neither native slot is a current-credential observation. Do not
        // distinguish matched from skipped if visibility cannot be corroborated.
        let observed:Awaited<ReturnType<typeof read>>;
        try {
          observed=await read();
          if(!isDeepStrictEqual(before,await readSchema()))
            throw Error("Native reconciliation schema changed.");
          await assertOwnerPolicy();
        } catch { throw uncertainNativeMatch(undefined); }
        const matchedSet=new Set(matchedIds),writeSet=new Set(writeIds);
        const skippedIds=writeIds.filter(rowId=>!matchedSet.has(rowId));
        const skippedSet=new Set(skippedIds);
        const unverifiedIds=records.filter((row,index)=>!skippedSet.has(row.recordId)&&
          !isDeepStrictEqual(observed[index],row.fields)).map(row=>row.recordId);
        if(single){
          if(skippedIds.length)throw new NativeRecordMatchConflictError(ids[0]!);
          if(unverifiedIds.length)throw new RecordReconciliationVerificationError(operation,writeIds);
        }else if(skippedIds.length||unverifiedIds.length){
          const unverifiedSet=new Set(unverifiedIds);
          throw new NativeRecordBatchMatchError(matchedIds,skippedIds,
            matchedIds.filter(rowId=>!unverifiedSet.has(rowId)),unverifiedIds,
            ids.filter(rowId=>!writeSet.has(rowId)));
        }
        return result();
      }
      try {
        if(deletion){
          if(selectNativeRows(await readRows(),ids)?.size!==0||
            !isDeepStrictEqual(before,await readSchema()))
            throw Error("Native record absence could not be verified.");
          await assertOwnerPolicy();
        }else{
          if(!isDeepStrictEqual(await read(),records.map(row=>row.fields))||
            !isDeepStrictEqual(before,await readSchema()))
            throw Error("Native record postcondition differs.");
        }
      } catch {
        throw new RecordReconciliationVerificationError(operation,single?undefined:writeIds);
      }
      return result();
    });
  }

  async updateRecords(
    documentIdOrUrl: string,
    tableId: string,
    records: UpdateGristRecord[]
  ): Promise<unknown> {
    return this.execute("update_records", documentIdOrUrl, records.length, (id) => {
      assertPublicTableId(tableId);
      return this.inner.updateRecords(id, tableId, records);
    });
  }

  async deleteRecords(
    documentIdOrUrl: string,
    tableId: string,
    recordIds: number[]
  ): Promise<unknown> {
    return this.execute("delete_records", documentIdOrUrl, recordIds.length, (id) => {
      assertPublicTableId(tableId);
      return this.inner.deleteRecords(id, tableId, recordIds);
    });
  }

  async createDocument(
    workspaceId: number,
    name: string
  ): Promise<unknown> {
    const definition = getOperation("create_document");
    const capability = getRequiredCapability(definition.name);
    const requestId = this.audit.nextRequestId();
    const started = Date.now();
    let createdDocumentId: string | undefined;
    try {
      await this.authorization.assertWorkspaceAllowed(
        this.principal,
        workspaceId,
        capability
      );
      createdDocumentId = await this.inner.createDocument(workspaceId, name);
      await this.verifyCreatedDocumentWorkspace(
        createdDocumentId,
        workspaceId,
        capability
      );
      this.audit.record({
        requestId,
        principal: this.principal.id,
        transport: this.principal.transport,
        operation: definition.name,
        capability,
        documentId: createdDocumentId,
        itemCount: 1,
        status: "success",
        durationMs: Date.now() - started
      });
      return {
        documentId: createdDocumentId,
        workspaceId,
        created: true,
        bootstrap: "empty",
        destinationMembershipVerified: true,
        creatorOwnershipIsNativeGristBehavior: true
      };
    } catch (error) {
      this.auditFailure(
        requestId,
        started,
        definition.name,
        capability,
        createdDocumentId,
        error,
        1
      );
      throw error;
    }
  }

  async copyDocument(
    sourceDocumentIdOrUrl: string,
    workspaceId: number,
    name: string
  ): Promise<unknown> {
    return this.copyDocumentToWorkspace(sourceDocumentIdOrUrl, workspaceId, name, false);
  }

  async copyDocumentAsTemplate(
    sourceDocumentIdOrUrl: string,
    workspaceId: number,
    name: string
  ): Promise<unknown> {
    return this.copyDocumentToWorkspace(sourceDocumentIdOrUrl, workspaceId, name, true);
  }

  private async copyDocumentToWorkspace(
    sourceDocumentIdOrUrl: string,
    workspaceId: number,
    name: string,
    asTemplate: boolean
  ): Promise<unknown> {
    const definition = getOperation(asTemplate ? "copy_document_as_template" : "copy_document");
    const capability = getRequiredCapability(definition.name);
    const requestId = this.audit.nextRequestId();
    const started = Date.now();
    let sourceDocumentId = sourceDocumentIdOrUrl;
    let createdDocumentId: string | undefined;
    try {
      await this.authorization.assertWorkspaceAllowed(
        this.principal,
        workspaceId,
        capability
      );
      sourceDocumentId = await this.authorization.assertDocumentAllowed(
        this.principal,
        sourceDocumentIdOrUrl,
        asTemplate ? "doc:read" : "doc:download"
      );
      if (!asTemplate) await this.inner.assertDocumentOwner(sourceDocumentId);
      createdDocumentId = asTemplate
        ? await this.inner.copyDocumentAsTemplate(sourceDocumentId, workspaceId, name)
        : await this.inner.copyDocument(sourceDocumentId, workspaceId, name);
      await this.verifyCreatedDocumentWorkspace(
        createdDocumentId,
        workspaceId,
        capability
      );
      this.audit.record({
        requestId,
        principal: this.principal.id,
        transport: this.principal.transport,
        operation: definition.name,
        capability,
        documentId: createdDocumentId,
        itemCount: 1,
        status: "success",
        durationMs: Date.now() - started
      });
      return {
        documentId: createdDocumentId,
        sourceDocumentId,
        workspaceId,
        created: true,
        bootstrap: asTemplate ? "template_copy" : "full_copy",
        asTemplate,
        destinationMembershipVerified: true,
        creatorOwnershipIsNativeGristBehavior: true,
        nativeCopyAuthorizationVerifiedByGrist: true,
        ...(!asTemplate ? { sourceOwnershipVerified: true } : {})
      };
    } catch (error) {
      this.auditFailure(
        requestId,
        started,
        definition.name,
        capability,
        createdDocumentId,
        error,
        1
      );
      throw error;
    }
  }

  async createTables(
    documentIdOrUrl: string,
    tables: GristTableSpec[]
  ): Promise<unknown> {
    const itemCount = tables.reduce(
      (count, table) => count + 1 + (table.columns?.length ?? 0),
      0
    );
    return this.execute("create_tables", documentIdOrUrl, itemCount, (id) => {
      for (const table of tables) {
        assertPublicTableId(table.id);
      }
      return this.inner.createTables(id, tables);
    });
  }


  async ensureTables(documentIdOrUrl:string,tables:GristTableSpec[],options:{preview?:boolean}={}):Promise<unknown>{
    const count=tables.reduce((n,t)=>n+1+(t.columns?.length??0),0);
    return this.execute("ensure_tables",documentIdOrUrl,count,id=>{
      for(const table of tables)assertPublicTableId(table.id);
      return this.inner.ensureTables(id,tables,options);
    });
  }

  async ensureOwnerSchemaGuard(documentIdOrUrl: string, confirmed: true): Promise<unknown> {
    if (confirmed !== true) throw new Error("Explicit Owner-only schema guard confirmation required.");
    return this.execute("ensure_owner_schema_guard", documentIdOrUrl, 1, async id => {
      await this.inner.assertDocumentOwner(id);
      const before = await this.loadAccessRulesSnapshot(id);
      const plan = planOwnerSchemaGuard(before);
      const base = { documentId: id, policy: "owner_only_schema" };
      if (plan.mode === "noop") {
        return { ...base, ...verifyOwnerSchemaGuard(before, before, plan) };
      }
      await this.uiActions.ensureOwnerSchemaGuard(id, plan);
      try {
        const after = await this.loadAccessRulesSnapshot(id);
        return { ...base, ...verifyOwnerSchemaGuard(before, after, plan) };
      } catch {
        throw new SchemaWriteVerificationError("access_rule_group", "APPLIED",
          "Native schema guard could not be verified.");
      }
    });
  }

  async grantDocumentUser(
    documentIdOrUrl: string,
    email: string,
    role: "viewers" | "editors"
  ): Promise<unknown> {
    assertIndividualGrantEmail(email);
    if (role !== "viewers" && role !== "editors") {
      throw new Error("Only individual viewer/editor grants are supported.");
    }
    return this.execute("grant_document_user", documentIdOrUrl, 1, async (id) => {
      await this.inner.assertDocumentOwner(id);
      const before = documentGrantSnapshot(await this.inner.listDocumentAccess(id));
      const target = before.users.find(user => user.email === email);
      // Grist's native share delta creates a home-db account for an unknown email.
      // A native Owner-visible org member with a stable user ID is the bounded
      // proof of an existing principal; never attempt an arbitrary invitation.
      if (!target) {
        throw new Error("Recipient is not an existing Owner-visible Grist document/org user; refusing account creation.");
      }
      if (target.access === role) {
        if (target.parentAccess !== null && target.parentAccess !== undefined) {
          throw new Error("Existing inherited document access is protected.");
        }
        return { documentId: id, role, changed: false, persistedGrantVerified: true,
          effectiveAclVerified: false };
      }
      if (target.access !== null || target.isMember !== true ||
          target.parentAccess !== null && target.parentAccess !== undefined) {
        throw new Error("Recipient must be a known org member without direct or inherited document access.");
      }
      // This documented native Grist user ID already exists, so no new Grist
      // account is created by the one-address document-scoped access delta.
      await this.inner.grantDocumentUser(id, email, role);
      try {
        const after = documentGrantSnapshot(await this.inner.listDocumentAccess(id));
        const granted = after.users.filter(user => user.email === email);
        const unrelated = (users: readonly DocumentGrantUser[]) =>
          users.filter(user => user.email !== email)
            .map(user => JSON.stringify(user)).sort();
        if (granted.length !== 1 || granted[0]?.access !== role ||
            granted[0]?.id !== target.id || granted[0]?.isMember !== true ||
            granted[0]?.parentAccess !== target.parentAccess ||
            before.maxInheritedRole !== after.maxInheritedRole ||
            JSON.stringify(unrelated(before.users)) !== JSON.stringify(unrelated(after.users))) {
          throw new Error("Grist document grant or unrelated grants changed unexpectedly.");
        }
        return { documentId: id, role, changed: true,
          persistedGrantVerified: true, effectiveAclVerified: false };
      } catch {
        throw new SchemaWriteVerificationError("grant_document_user", "APPLIED",
          "Native persisted document grant could not be verified.");
      }
    });
  }

  /** Change only one confirmed, existing direct document role: never invite an unknown identity. */
  async changeDocumentUserRole(
    documentIdOrUrl: string, email: string,
    expectedRole: "viewers" | "editors", role: "viewers" | "editors",
    confirmRoleChange: true
  ): Promise<unknown> {
    assertIndividualGrantEmail(email);
    if (!(["viewers", "editors"] as const).includes(expectedRole) ||
        !(["viewers", "editors"] as const).includes(role) || expectedRole === role) {
      throw new Error("Role change requires distinct, exact viewer/editor prior and target roles.");
    }
    if (confirmRoleChange !== true) {
      throw new Error("Role change requires explicit confirmation.");
    }
    return this.execute("change_document_user_role", documentIdOrUrl, 1, async id => {
      await this.inner.assertDocumentOwner(id);
      const before = documentGrantSnapshot(await this.inner.listDocumentAccess(id));
      const target = before.users.find(user => user.email === email);
      if (!target || (target.parentAccess !== null && target.parentAccess !== undefined) ||
          (target.access !== "viewers" && target.access !== "editors")) {
        throw new Error("Target must have an existing direct, non-inherited viewer/editor role.");
      }
      if (target.access === role) {
        return {documentId: id, role, changed: false, persistedRoleVerified: true,
          effectiveAclVerified: false};
      }
      if (target.access !== expectedRole) {
        throw new Error("Target role differs from the expected previous direct role.");
      }
      // Existing known native user ID: one per-user delta, not a new invitation.
      await this.inner.grantDocumentUser(id, email, role);
      try {
        const after = documentGrantSnapshot(await this.inner.listDocumentAccess(id));
        const updated = after.users.find(user => user.email === email);
        const unrelated = (users: readonly DocumentGrantUser[]) => users
          .filter(user => user.email !== email).map(user => JSON.stringify(user)).sort();
        if (!updated || updated.id !== target.id || updated.access !== role ||
            updated.parentAccess !== target.parentAccess ||
            updated.isMember !== target.isMember ||
            before.maxInheritedRole !== after.maxInheritedRole ||
            !isDeepStrictEqual(unrelated(before.users), unrelated(after.users))) {
          throw new Error("Native Grist role change or unrelated access changed unexpectedly.");
        }
        return {documentId: id, role, changed: true, persistedRoleVerified: true,
          effectiveAclVerified: false};
      } catch {
        throw new SchemaWriteVerificationError("change_document_user_role", "APPLIED",
          "Native persisted document role change could not be verified.");
      }
    });
  }

  async revokeDocumentUser(
    documentIdOrUrl: string, email: string,
    expectedRole: "viewers" | "editors", confirmRevocation: true
  ): Promise<unknown> {
    assertIndividualGrantEmail(email);
    if (expectedRole !== "viewers" && expectedRole !== "editors") {
      throw new Error("Revocation requires the exact prior direct viewer/editor role.");
    }
    if (confirmRevocation !== true) {
      throw new Error("Revocation requires explicit confirmation.");
    }
    return this.execute("revoke_document_user", documentIdOrUrl, 1, async id => {
      await this.inner.assertDocumentOwner(id);
      const before = documentGrantSnapshot(await this.inner.listDocumentAccess(id));
      const target = before.users.find(user => user.email === email);
      if (!target) {
        throw new Error("The target is not present in the native document access snapshot.");
      }
      if (target.parentAccess !== null && target.parentAccess !== undefined) {
        throw new Error("Inherited document access cannot be revoked by this action.");
      }
      if (target.access === null) {
        return { documentId: id, changed: false, persistedRevocationVerified: true,
          effectiveAclVerified: false };
      }
      if (target.access !== expectedRole) {
        throw new Error("Target direct access differs from the explicitly expected viewer/editor role.");
      }
      // Native Grist PermissionDelta maps an email to null to remove direct
      // access, never to delete a user or manipulate workspace membership.
      await this.inner.revokeDocumentUser(id, email);
      try {
        const after = documentGrantSnapshot(await this.inner.listDocumentAccess(id));
        const updated = after.users.find(user => user.email === email);
        const unrelated = (users: readonly DocumentGrantUser[]) =>
          users.filter(user => user.email !== email)
            .map(user => JSON.stringify(user)).sort();
        if ((updated && (updated.id !== target.id || updated.access !== null ||
              updated.parentAccess !== target.parentAccess)) ||
            before.maxInheritedRole !== after.maxInheritedRole ||
            !isDeepStrictEqual(unrelated(before.users), unrelated(after.users))) {
          throw new Error("Native Grist revocation or unrelated access changed unexpectedly.");
        }
        return { documentId: id, changed: true, persistedRevocationVerified: true,
          effectiveAclVerified: false };
      } catch {
        throw new SchemaWriteVerificationError("revoke_document_user", "APPLIED",
          "Native persisted document revocation could not be verified.");
      }
    });
  }

  private async assertAccessRulesUnchanged(id: string, before: AccessRulesSnapshot): Promise<void> {
    // Detection of stale planning state, not an atomic compare-and-set.
    if (!isDeepStrictEqual(before, await this.loadAccessRulesSnapshot(id))) {
      throw new Error("Native access-rule state changed before mutation; reconcile first.");
    }
  }

  async patchAccessRule(
    documentIdOrUrl: string, target: AccessRuleTarget,
    expected: AccessRuleInput, replacement: AccessRulePatchReplacement, options:{preview?:boolean}={}
  ): Promise<unknown> {
    return this.execute("change_access_rule_group", documentIdOrUrl, "swapWith" in replacement ? 2 : 1, async id => {
      await this.inner.assertDocumentOwner(id);
      const before = await this.loadAccessRulesSnapshot(id);
      const plan = resolveAccessRulePatch(before, target, expected, replacement);
      const result = {documentId: id, target, changed: plan.changed,
        persistedDefinitionVerified: true, effectiveEnforcementVerified: false};
      if (plan.changed) await this.assertAccessRulesUnchanged(id, before);
      if (options.preview===true) return {documentId:id,preview:true,pendingChange:plan.changed};
      if (!plan.changed) return result;
      await this.uiActions.patchAccessRule(id, plan);
      try {
        verifyAccessRulePatch(before, await this.loadAccessRulesSnapshot(id), plan);
        return result;
      } catch {
        throw new SchemaWriteVerificationError("access_rule_group", "APPLIED",
          "Native ACL patch could not be verified.");
      }
    });
  }

  async retargetAccessRuleColumns(documentIdOrUrl: string, target: AccessRuleTarget,
    expectedRules: readonly AccessRuleInput[], newColumnIds: readonly string[], options:{preview?:boolean}={}): Promise<unknown> {
    return this.execute("change_access_rule_group", documentIdOrUrl, 1, async id => {
      await this.inner.assertDocumentOwner(id);
      const before = await this.loadAccessRulesSnapshot(id);
      const plan = resolveAccessRuleColumnRetarget(before, target, expectedRules, newColumnIds);
      const result = {documentId: id, target: plan.target, changed: plan.changed,
        persistedDefinitionVerified: true, effectiveEnforcementVerified: false};
      if (plan.changed) await this.assertAccessRulesUnchanged(id, before);
      if (options.preview===true) return {documentId:id,preview:true,pendingChange:plan.changed};
      if (!plan.changed) return result;
      await this.uiActions.retargetAccessRuleColumns(id, plan);
      try {
        verifyAccessRuleColumnRetarget(before, await this.loadAccessRulesSnapshot(id), plan);
        return result;
      } catch {
        throw new SchemaWriteVerificationError("access_rule_group", "APPLIED",
          "Native ACL column retarget could not be verified.");
      }
    });
  }

  async changeAccessRuleGroup(
    documentIdOrUrl: string,
    target: AccessRuleTarget | AccessUserAttributeTarget,
    mode: AccessRuleMutationIntent,
    rules?: readonly AccessRuleInput[],
    definition?: AccessUserAttributeDefinitionInput,
    options:{preview?:boolean}={}
  ): Promise<unknown> {
    return this.execute("change_access_rule_group", documentIdOrUrl, 1, async (id) => {
      await this.inner.assertDocumentOwner(id);
      const before = await this.loadAccessRulesSnapshot(id);
      if ("userAttributeName" in target) {
        if (rules !== undefined) {
          throw new Error("User-attribute mutations do not accept access rules.");
        }
        const plan = resolveUserAttributeMutation(before, target, mode, definition);
        const base = { documentId: id, target, mode };
        if (plan.mode !== "noop") await this.assertAccessRulesUnchanged(id, before);
        if (options.preview===true) return {documentId:id,preview:true,pendingChange:plan.mode!=="noop"};
        if (plan.mode === "noop") {
          return { ...base, changed: false, persistedDefinitionVerified: true,
            effectiveEnforcementVerified: false };
        }
        await this.uiActions.mutateUserAttribute(id, plan);
        try {
          const after = await this.loadAccessRulesSnapshot(id);
          return { ...base, ...verifyUserAttributeMutation(before, after, plan) };
        } catch {
          throw new SchemaWriteVerificationError("access_rule_group", "APPLIED",
            "Native user-attribute write could not be verified.");
        }
      }
      if (definition !== undefined) {
        throw new Error("Ordinary access-rule group mutations do not accept a user-attribute definition.");
      }
      const plan = resolveAccessRuleMutation(before, target, mode, rules);

      if (plan.mode !== "noop") await this.assertAccessRulesUnchanged(id, before);
      if (options.preview===true) return {documentId:id,preview:true,pendingChange:plan.mode!=="noop"};
      if (plan.mode === "noop") {
        return {
          documentId: id,
          target:
            plan.target.columnIds.length === 0
              ? { tableId: plan.target.tableId }
              : { tableId: plan.target.tableId, columnIds: [...plan.target.columnIds] },
          mode,
          changed: false,
          ruleCount: plan.normalizedRules.length,
          persistedDefinitionVerified: true,
          effectiveEnforcementVerified: false
        };
      }

      await this.uiActions.mutateAccessRuleGroup(id, plan);
      try {
        const after = await this.loadAccessRulesSnapshot(id);
        const verification = verifyAccessRuleMutation(before, after, plan);
        return {
          documentId: id,
          target:
            plan.target.columnIds.length === 0
              ? { tableId: plan.target.tableId }
              : { tableId: plan.target.tableId, columnIds: [...plan.target.columnIds] },
          mode,
          ...verification
        };
      } catch {
        throw new SchemaWriteVerificationError("access_rule_group", "APPLIED",
          "Updated access-rule state could not be verified.");
      }
    });
  }

  async updateDocument(
    documentIdOrUrl: string,
    update: DocumentMetadataUpdateInput,
    options:{preview?:boolean}={}
  ): Promise<unknown> {
    return this.execute("update_document", documentIdOrUrl, 1, (id) =>
      this.inner.updateDocument(id, update,...(options.preview===true?[options]:[]) as []|[typeof options])
    );
  }

  async updateTables(
    documentIdOrUrl: string,
    tables: GristTableUpdate[], options:{preview?:boolean}={}
  ): Promise<unknown> {
    return this.execute("update_tables", documentIdOrUrl, tables.length, (id) => {
      assertPublicTableUpdates(tables);
      return this.inner.updateTables(id, tables,...(options.preview===true?[options]:[]) as []|[typeof options]);
    });
  }

  async deleteTable(documentIdOrUrl: string, tableId: string, options:{preview?:boolean}={}): Promise<unknown> {
    return this.execute("delete_table", documentIdOrUrl, 1, (id) => {
      assertPublicTableId(tableId);
      return this.inner.deleteTable(id, tableId,...(options.preview===true?[options]:[]) as []|[typeof options]);
    });
  }

  async createColumns(
    documentIdOrUrl: string,
    tableId: string,
    columns: GristColumnSpec[]
  ): Promise<unknown> {
    return this.execute("create_columns", documentIdOrUrl, columns.length, (id) => {
      assertPublicTableId(tableId);
      return this.inner.createColumns(id, tableId, columns);
    });
  }

  async ensureColumns(
    documentIdOrUrl:string,tableId:string,columns:GristColumnSpec[],options:{preview?:boolean}={}
  ):Promise<unknown>{
    return this.execute("ensure_columns",documentIdOrUrl,columns.length,id=>{
      assertPublicTableId(tableId);
      return this.inner.ensureColumns(id,tableId,columns,options);
    });
  }

  async updateColumns(
    documentIdOrUrl: string,
    tableId: string,
    columns: GristColumnUpdate[], options:{preview?:boolean}={}
  ): Promise<unknown> {
    return this.execute("update_columns", documentIdOrUrl, columns.length, (id) => {
      assertPublicTableId(tableId);
      return this.inner.updateColumns(id, tableId, columns,...(options.preview===true?[options]:[]) as []|[typeof options]);
    });
  }

  /** Idempotent, exact native schema replacement for one existing Grist formula. */
  async replaceColumnFormula(
    documentIdOrUrl: string, tableId: string, columnId: string, formula: string,
    formulaKind: ColumnFormulaKind = "calculated", recalculation?: TriggerRecalculation,
    options:{preview?:boolean;expected?:FormulaExpectation}={}
  ): Promise<unknown> {
    const result = await this.replaceFormulaSet(
      documentIdOrUrl,tableId,[{columnId,formula,formulaKind,recalculation,expected:options.expected}],options.preview===true);
    if ("preview" in result) return result;
    const {documentId,changed,persistedFormulaVerified} = result;
    return {documentId,tableId,columnId,changed,persistedFormulaVerified};
  }

  async replaceColumnFormulas(documentIdOrUrl:string,tableId:string,replacements:readonly FormulaReplacement[],
    options:{preview?:boolean}={}) {
    if (!Array.isArray(replacements) || replacements.length < 2 || replacements.length > 8 ||
        replacements.some(entry=>!entry || typeof entry.columnId !== "string" ||
          !PUBLIC_FORMULA_COLUMN_ID.test(entry.columnId))) {
      throw new Error("Provide two to eight distinct public formula targets.");
    }
    return this.replaceFormulaSet(documentIdOrUrl,tableId,replacements,options.preview===true);
  }

  private async replaceFormulaSet(documentIdOrUrl:string,tableId:string,replacements:readonly FormulaReplacement[],preview:boolean) {
    return this.execute("replace_column_formula", documentIdOrUrl, replacements.length, async id => {
      assertPublicTableId(tableId);
      if(preview&&replacements.some(entry=>!PUBLIC_FORMULA_COLUMN_ID.test(entry.columnId)))
        throw new Error("Formula preview requires public source column IDs.");
      if(this.inner.maxSchemaItems > 0 && replacements.length > this.inner.maxSchemaItems)
        throw new Error("Formula replacement exceeds the configured schema limit.");
      const limit = this.inner.maxReadRecords > 0 ? this.inner.maxReadRecords : 5000;
      const read = () => this.inner.listColumns(id, tableId, { hidden: true });
      const before = await read();
      const patches = planColumnFormulaReplacements(before,replacements,limit)
        .filter(({fields})=>Object.keys(fields).length>0);
      const result = {documentId:id,tableId,columnIds:replacements.map(entry=>entry.columnId),
        updatedColumnIds:patches.map(entry=>entry.id),changed:patches.length>0,persistedFormulaVerified:true};
      // Detect stale planning state before a pending write; this is not atomic CAS.
      if (result.changed && !isDeepStrictEqual(before, await read())) {
        throw new Error("Native formula metadata changed before replacement; reconcile first.");
      }
      if (preview) return {documentId:id,tableId,preview:true,
        columnIds:result.columnIds,pendingColumnIds:result.updatedColumnIds};
      if (!result.changed) return result;
      let acknowledged = false;
      try {
        await this.inner.updateColumns(id, tableId, patches);
        acknowledged = true;
        verifyColumnFormulaReplacements(before, await read(), replacements, limit);
      } catch (error) {
        throw new SchemaWriteVerificationError("replace_column_formula", acknowledged || (error instanceof SchemaWriteVerificationError && error.effectState === "APPLIED") ? "APPLIED" : "UNCERTAIN",
          "Native formula effect may be uncertain; inspect before retry: " +
          (error instanceof Error ? error.message : "unknown result"));
      }
      return result;
    });
  }

  async updateFormColumnOptions(
    documentIdOrUrl: string, tableId: string, columnId: string,
    update: FormOptionsUpdate, options:{preview?:boolean;expected?:FormOptionsUpdate|undefined}={}
  ): Promise<unknown> {
    return this.execute("update_form_column_options", documentIdOrUrl, 1, async (id) => {
      assertPublicTableId(tableId);
      if (!columnId.trim()) throw new Error("Form option update requires a stable column ID.");
      if((options.preview===true||options.expected!==undefined)&&(!PUBLIC_FORMULA_COLUMN_ID.test(tableId)||!PUBLIC_FORMULA_COLUMN_ID.test(columnId)))
        throw new Error("Form option preview or expectation requires public table and column IDs.");
      const read = async () => readFormColumnOptions(
        await this.inner.listColumns(id, tableId, { hidden: true }), columnId,
        this.inner.maxReadRecords > 0 ? this.inner.maxReadRecords : 5000
      );
      const before = await read();
      const plan = planGuardedPresentation(before,update,options.expected,planFormOptions,"Form");
      const base = { documentId: id, tableId, columnId };
      if(options.preview===true)return {...base,preview:true,pendingChange:plan.changed};
      if (!plan.changed) return { ...base, changed: false,
        persistedOptionsVerified: true, nativeFormRenderingQualified: false };
      await this.inner.updateColumns(id, tableId, [{
        id: columnId, fields: { widgetOptions: plan.widgetOptions }
      }]);
      try {
        if (!isDeepStrictEqual(await read(), plan.options)) {
          throw new Error("Native Form options differ from requested preserved state.");
        }
      } catch (error) {
        throw new SchemaWriteVerificationError("update_form_column_options", "APPLIED",
          error instanceof Error ? error.message : "Form option post-read failed.");
      }
      return { ...base, changed: true,
        persistedOptionsVerified: true, nativeFormRenderingQualified: false };
    });
  }


  private async loadPresentationMetadata(id:string,limit:number,section=true,field=true,fieldWidgetId?:number) {
    if(fieldWidgetId!==undefined&&(!Number.isSafeInteger(fieldWidgetId)||fieldWidgetId<1)) {
      throw new Error("Provide a positive native widget ID.");
    }
    const [tables,columns,sections,fields]=await Promise.all([
      this.inner.queryRecords(id,"_grist_Tables",{hidden:true,limit}),
      this.inner.queryRecords(id,"_grist_Tables_column",{hidden:true,limit}),
      section?this.inner.queryRecords(id,"_grist_Views_section",{hidden:true,limit}):undefined,
      field?this.inner.queryRecords(id,"_grist_Views_section_field",{hidden:true,limit,
        ...(fieldWidgetId===undefined?{}:{filter:{parentId:[fieldWidgetId]}})}):undefined
    ]);
    return {tables,columns,sections,fields};
  }

  private async inspectPresentation(
    operation:"inspect_choice_options"|"inspect_format_options"|"inspect_appearance_options"|"inspect_presentation_options",documentIdOrUrl:string,tableId:string,columnId:string,
    inspect:(response:unknown,columnId:string,limit:number)=>object,widgetId?:number
  ):Promise<unknown> {
    return this.execute(operation, documentIdOrUrl, undefined, async id => {
      assertPublicTableId(tableId);
      if (!PUBLIC_FORMULA_COLUMN_ID.test(columnId)) throw new Error("Provide a public choice column ID.");
      await this.inner.assertDocumentOwner(id);
      const limit = this.inner.maxReadRecords > 0 ? this.inner.maxReadRecords : 5000;
      if(widgetId!==undefined) {
        const metadata=await this.loadPresentationMetadata(id,limit,true,true,widgetId);
        return {documentId:id,tableId,columnId,widgetId,...inspectFieldPresentation(metadata,tableId,columnId,widgetId,limit,inspect)};
      }
      const snapshot = await this.inner.listColumns(id,tableId,{hidden:false});
      return {documentId:id,tableId,columnId,...inspect(snapshot,columnId,limit)};
    });
  }

  async inspectChoiceOptions(documentIdOrUrl:string,tableId:string,columnId:string,widgetId?:number):Promise<unknown> {
    return this.inspectPresentation("inspect_choice_options",documentIdOrUrl,tableId,columnId,inspectChoiceColumn,widgetId);
  }
  async inspectFormatOptions(documentIdOrUrl:string,tableId:string,columnId:string,widgetId?:number):Promise<unknown> {
    return this.inspectPresentation("inspect_format_options",documentIdOrUrl,tableId,columnId,inspectFormatColumn,widgetId);
  }

  async inspectAppearanceOptions(documentIdOrUrl:string,tableId:string,columnId:string,widgetId?:number):Promise<unknown> {
    return this.inspectPresentation("inspect_appearance_options",documentIdOrUrl,tableId,columnId,inspectAppearanceColumn,widgetId);
  }

  /** The three independent projections share the same resolved native owner. */
  async inspectPresentationOptions(documentIdOrUrl:string,tableId:string,columnId:string,widgetId?:number):Promise<unknown> {
    return this.inspectPresentation("inspect_presentation_options",documentIdOrUrl,tableId,columnId,
      (response,column,limit)=>({
        choiceOptions:inspectChoiceColumn(response,column,limit),
        formatOptions:inspectFormatColumn(response,column,limit),
        appearanceOptions:inspectAppearanceColumn(response,column,limit)
      }),widgetId);
  }

  /** Shared exact pre/post-read boundary for common and local presentation intentions. */
  private async mutatePresentation<S extends PresentationState,P extends PresentationPlan>(
    operation: "append_choice_options" | "reorder_choice_options" | "set_choice_colors" | "remove_choice_option" | "patch_format_options" | "patch_appearance_options" | "patch_presentation_options",
    documentIdOrUrl: string, tableId: string, columnId: string,
    readColumn:(response:unknown,columnId:string,limit:number)=>S,
    makePlan:(before:S)=>P,resultDetail:(plan:P)=>object,widgetId?:number,options:{preview?:boolean;expected?:unknown}={}
  ): Promise<unknown> {
    return this.execute(operation, documentIdOrUrl, 1, async id => {
      assertPublicTableId(tableId);
      if (!columnId.trim()) throw new Error("Choice update requires a stable column ID.");
      if(options.preview===true&&!PUBLIC_FORMULA_COLUMN_ID.test(columnId))
        throw new Error("Presentation preview requires a public column ID.");
      if(options.expected!==undefined&&(operation==="reorder_choice_options"||operation==="set_choice_colors")&&
        (!PUBLIC_FORMULA_COLUMN_ID.test(tableId)||!PUBLIC_FORMULA_COLUMN_ID.test(columnId)))
        throw new Error("Choice expectation requires public table and column IDs.");
      const limit = this.inner.maxReadRecords > 0 ? this.inner.maxReadRecords : 5000;
      if(widgetId!==undefined||operation==="patch_format_options"||operation==="patch_appearance_options"||operation==="patch_presentation_options") {
        if(!PUBLIC_FORMULA_COLUMN_ID.test(columnId)) throw new Error("Provide a public presentation column ID.");
        await this.inner.assertDocumentOwner(id);
      }
      const read=async():Promise<S>=>widgetId===undefined
        ?readColumn(await this.inner.listColumns(id,tableId,{hidden:true}),columnId,limit)
        :readFieldPresentation(await this.loadPresentationMetadata(id,limit,true,true,widgetId),tableId,columnId,widgetId,limit,readColumn);
      const before = await read();
      const plan = makePlan(before);
      if (plan.changed&&!isDeepStrictEqual(await read(),before)) {
        throw new Error("Native presentation changed before update; reconcile first.");
      }
      if(options.preview===true)return {documentId:id,tableId,columnId,preview:true,
        ...(widgetId!==undefined?{widgetId,source:"field"}:{source:"column"}),pendingChange:plan.changed};
      const result = {documentId:id,tableId,columnId,
        ...(widgetId!==undefined?{widgetId,source:"field"}:{}),
        ...resultDetail(plan)};
      if (!plan.changed) return {...result,changed:false,persistedOptionsVerified:true};
      let acknowledged = false;
      try {
        if(before.fieldRef!==undefined) await this.uiActions.updateFormFieldOptions(id,before.fieldRef,plan.widgetOptions);
        else await this.inner.updateColumns(id,tableId,[{id:columnId,fields:{widgetOptions:plan.widgetOptions}}]);
        acknowledged = true;
        const after = await read();
        if (after.fieldRef!==before.fieldRef || !isDeepStrictEqual(after.metadata,before.metadata) || !isDeepStrictEqual(after.options,plan.options)) {
          throw new Error("Native presentation or preserved metadata differs after write.");
        }
        return {...result,changed:true,persistedOptionsVerified:true};
      } catch(error) {
        throw new SchemaWriteVerificationError(operation, acknowledged || (error instanceof SchemaWriteVerificationError && error.effectState === "APPLIED") ? "APPLIED" : "UNCERTAIN",
          "Native presentation update may be uncertain; inspect before retry: " +
          (error instanceof Error ? error.message : "unknown effect"));
      }
    });
  }

  async appendChoiceOptions(
    documentIdOrUrl: string, tableId: string, columnId: string, values: readonly string[],widgetId?:number,options:{preview?:boolean}={}
  ): Promise<unknown> {
    return this.mutatePresentation("append_choice_options",documentIdOrUrl,tableId,columnId,readChoiceColumnState,
      before=>planAppendChoiceOptions(before,values),plan=>({choices:plan.choices}),widgetId,options);
  }

  async reorderChoiceOptions(
    documentIdOrUrl: string, tableId: string, columnId: string, orderedLabels: readonly string[],widgetId?:number,options:{preview?:boolean;expected?:readonly string[]|undefined}={}
  ): Promise<unknown> {
    return this.mutatePresentation("reorder_choice_options",documentIdOrUrl,tableId,columnId,readChoiceColumnState,
      before=>planGuardedPresentation(before,{orderedLabels},
        options.expected===undefined?undefined:{orderedLabels:options.expected},
        (state,patch)=>planReorderChoiceOptions(state,patch.orderedLabels)),plan=>({choices:plan.choices}),widgetId,options);
  }

  async setChoiceColors(
    documentIdOrUrl: string, tableId: string, columnId: string, label: string, colors: ChoiceColors,widgetId?:number,options:{preview?:boolean;expected?:ChoiceColors|undefined}={}
  ): Promise<unknown> {
    return this.mutatePresentation("set_choice_colors",documentIdOrUrl,tableId,columnId,readChoiceColumnState,
      before=>planGuardedPresentation(before,colors,options.expected,
        (state,patch)=>planSetChoiceColors(state,label,patch)),()=>({label}),widgetId,options);
  }

  async removeChoiceOption(
    documentIdOrUrl: string, tableId: string, columnId: string, label: string, confirmRemoveChoice: true,widgetId?:number,options:{preview?:boolean}={}
  ): Promise<unknown> {
    if (confirmRemoveChoice !== true || !PUBLIC_FORMULA_COLUMN_ID.test(columnId)) {
      throw new Error("Confirm retirement of one public choice column label.");
    }
    return this.mutatePresentation("remove_choice_option",documentIdOrUrl,tableId,columnId,readChoiceColumnState,
      before=>planRemoveChoiceOption(before,label),plan=>({choices:plan.choices}),widgetId,options);
  }

  async inspectFieldPresentationSource(documentIdOrUrl:string,tableId:string,columnId:string,widgetId:number):Promise<unknown> {
    return this.execute("inspect_field_presentation_source",documentIdOrUrl,undefined,async id=>{
      assertPublicTableId(tableId);
      if(!PUBLIC_FORMULA_COLUMN_ID.test(columnId))throw new Error("Provide a public presentation column ID.");
      await this.inner.assertDocumentOwner(id);
      const limit=this.inner.maxReadRecords>0?this.inner.maxReadRecords:5000;
      const state=readFieldOwnership(await this.loadPresentationMetadata(id,limit,true,true,widgetId),tableId,columnId,widgetId,limit);
      return {documentId:id,tableId,columnId,widgetId,...inspectFieldOwnership(state)};
    });
  }

  async setFieldPresentationSource(documentIdOrUrl:string,tableId:string,columnId:string,widgetId:number,
    change:FieldPresentationChange, options:{preview?:boolean}={}):Promise<unknown> {
    return this.execute("set_field_presentation_source",documentIdOrUrl,1,async id=>{
      assertPublicTableId(tableId);
      if(!PUBLIC_FORMULA_COLUMN_ID.test(columnId))throw new Error("Provide a public presentation column ID.");
      await this.inner.assertDocumentOwner(id);
      const limit=this.inner.maxReadRecords>0?this.inner.maxReadRecords:5000;
      const read=async()=>readFieldOwnership(await this.loadPresentationMetadata(id,limit,true,true,widgetId),
        tableId,columnId,widgetId,limit);
      const before=await read(),plan=planFieldOwnership(before,change);
      const result={documentId:id,tableId,columnId,widgetId,source:change.source,
        changed:plan.changed,persistedOptionsVerified:true,nativeRenderingQualified:false};
      if(plan.changed&&!isDeepStrictEqual(before,await read()))throw new Error("Native field ownership changed before update; reconcile first.");
      if(options.preview===true)return {documentId:id,tableId,columnId,widgetId,
        source:change.source,preview:true,pendingChange:plan.changed};
      if(!plan.changed)return result;
      let acknowledged = false;
      try {
        await this.uiActions.updateFormFieldOptions(id,before.fieldRef,plan.widgetOptions);
        acknowledged = true;
        const after=await read();
        const expected={...before,source:change.source,localOptions:plan.widgetOptions,
          field:{...before.field,widgetOptions:plan.widgetOptions}};
        if(!isDeepStrictEqual(after,expected))throw new Error("Native field ownership or preserved metadata differs after write.");
        return result;
      }catch(error){
        throw new SchemaWriteVerificationError("set_field_presentation_source", acknowledged ? "APPLIED" : "UNCERTAIN",
          "Native field ownership update may be uncertain; inspect before retry: "+
          (error instanceof Error?error.message:"unknown effect"));
      }
    });
  }

  async patchAppearanceOptions(documentIdOrUrl:string,tableId:string,columnId:string,update:AppearanceUpdate,widgetId?:number,options:{preview?:boolean;expected?:AppearanceUpdate|undefined}={}):Promise<unknown> {
    return this.mutatePresentation("patch_appearance_options",documentIdOrUrl,tableId,columnId,readAppearanceColumnState,
      before=>planGuardedPresentation(before,update,options.expected,planAppearanceUpdate),()=>({nativeRenderingQualified:false}),widgetId,options);
  }

  async patchFormatOptions(documentIdOrUrl:string,tableId:string,columnId:string,update:FormatUpdate,widgetId?:number,options:{preview?:boolean;expected?:FormatUpdate|undefined}={}):Promise<unknown> {
    return this.mutatePresentation("patch_format_options",documentIdOrUrl,tableId,columnId,readFormatColumnState,
      before=>planGuardedPresentation(before,update,options.expected,planFormatUpdate),()=>({nativeRenderingQualified:false}),widgetId,options);
  }

  /** Compose two existing closed planners before the single native options write. */
  async patchPresentationOptions(documentIdOrUrl:string,tableId:string,columnId:string,
    format:FormatUpdate,appearance:AppearanceUpdate,widgetId?:number,options:{preview?:boolean;expected?:{format:FormatUpdate;appearance:AppearanceUpdate}|undefined}={}):Promise<unknown>{
    return this.mutatePresentation("patch_presentation_options",documentIdOrUrl,tableId,columnId,readFormatColumnState,
      before=>{
        if(options.expected!==undefined&&(!options.expected||!options.expected.format||!options.expected.appearance||
          Object.keys(options.expected).length!==2))
          throw new Error("Expected presentation requires both complete domain patches.");
        const formatPlan=planGuardedPresentation(before,format,options.expected?.format,planFormatUpdate);
        const appearancePlan=planGuardedPresentation({...before,options:formatPlan.options},appearance,options.expected?.appearance,planAppearanceUpdate);
        return finishPresentationPlan(before,appearancePlan.options);
      },()=>({nativeRenderingQualified:false}),widgetId,options);
  }

  async updateDropdownCondition(
    documentIdOrUrl: string, tableId: string, columnId: string,
    condition: DropdownConditionInput | null, options:{preview?:boolean;expected?:DropdownConditionInput|null|undefined}={}
  ): Promise<unknown> {
    return this.execute("update_dropdown_condition", documentIdOrUrl, 1, async (id) => {
      assertPublicTableId(tableId);
      if (!columnId.trim()) throw new Error("Dropdown update requires a stable column ID.");
      if((options.preview===true||options.expected!==undefined)&&!PUBLIC_FORMULA_COLUMN_ID.test(columnId))
        throw new Error("Dropdown preview or expectation requires a public column ID.");
      const read = async () => readDropdownConditionSnapshot(
        await this.inner.listTables(id, { expandColumns: true }), tableId, columnId, condition,
        this.inner.maxReadRecords > 0 ? this.inner.maxReadRecords : 5000,options.expected
      );
      const before = await read();
      const plan = planGuardedDropdownCondition(before.options,before.condition,before.expected);
      const base = { documentId: id, tableId, columnId };
      // Detect stale planning state before submission; not an atomic CAS.
      if (plan.changed&&!isDeepStrictEqual(before, await read())) {
        throw new Error("Native dropdown state changed before mutation; reconcile first.");
      }
      if(options.preview===true)return {...base,preview:true,pendingChange:plan.changed};
      if (!plan.changed) return { ...base, changed: false,
        persistedOptionsVerified: true, nativeDropdownRenderingQualified: false };
      await this.inner.updateColumns(id, tableId, [{
        id: columnId, fields: { widgetOptions: plan.widgetOptions }
      }]);
      try {
        const after = await read();
        if (!isDeepStrictEqual(after.options, plan.options) ||
            !isDeepStrictEqual(after.condition, before.condition) ||
            !isDeepStrictEqual(after.expected,before.expected) ||
            !isDeepStrictEqual(after.schema, before.schema)) {
          throw new Error("Native dropdown options or reference schema differ from requested state.");
        }
      } catch (error) {
        throw new SchemaWriteVerificationError("update_dropdown_condition", "APPLIED",
          error instanceof Error ? error.message : "Dropdown post-read failed.");
      }
      return { ...base, changed: true,
        persistedOptionsVerified: true, nativeDropdownRenderingQualified: false };
    });
  }

  async patchStyleRules(documentId: string, target: StyleTarget, patch: StylePatch,
    options:{preview?:boolean;expected?:NativeStyleInput|undefined}={}): Promise<unknown> {
    return this.mutateStyleRules("patch_style_rules", documentId, target, patch, false, options.preview===true,options.expected);
  }

  // Existing MCP action names retain their contract; execution is shared.
  async changeColumnStyleRule(documentId: string, tableId: string, columnId: string, input: ColumnStyleInput) {
    return this.mutateStyleRules("style_rules",documentId,{tableId,columnId},{kind:"legacy_upsert",...input},true);
  }
  async appendColumnStyleRule(documentId: string, tableId: string, columnId: string, input: ColumnStyleInput) {
    return this.mutateStyleRules("append_style_rule",documentId,{tableId,columnId},{kind:"append",...input},true);
  }
  async appendRowStyleRule(documentId: string, tableId: string, input: ColumnStyleInput) {
    return this.mutateStyleRules("append_row_style_rule",documentId,{tableId},{kind:"append",...input},true);
  }
  async updateRowStyleRule(documentId: string, tableId: string, input: ColumnStyleInput) {
    return this.mutateStyleRules("update_row_style_rule",documentId,{tableId},{kind:"legacy_update",...input},true);
  }
  async replaceColumnStyleFormula(documentId: string, tableId: string, columnId: string, previousFormula: string, conditionFormula: string) {
    return this.mutateStyleRules("replace_style_formula",documentId,{tableId,columnId},
      {kind:"replace_formula",previousFormula,conditionFormula},true);
  }
  async replaceRowStyleFormula(documentId: string, tableId: string, previousFormula: string, conditionFormula: string) {
    return this.mutateStyleRules("replace_row_style_formula",documentId,{tableId},
      {kind:"replace_formula",previousFormula,conditionFormula},true);
  }
  async reorderColumnStyleRules(documentId: string, tableId: string, columnId: string, orderedFormulas: readonly string[]) {
    return this.mutateStyleRules("reorder_column_style_rules",documentId,{tableId,columnId},
      {kind:"legacy_reorder",orderedFormulas},true);
  }
  async reorderRowStyleRules(documentId: string, tableId: string, orderedFormulas: readonly string[]) {
    return this.mutateStyleRules("reorder_row_style_rules",documentId,{tableId},
      {kind:"legacy_reorder",orderedFormulas},true);
  }
  async removeColumnStyleRule(documentId: string, tableId: string, columnId: string, conditionFormula: string, confirmRemoveRule: true) {
    return this.mutateStyleRules("remove_column_style_rule",documentId,{tableId,columnId},
      {kind:"remove",conditionFormula,confirmRemoveRule},true);
  }
  async removeRowStyleRule(documentId: string, tableId: string, conditionFormula: string, confirmRemoveRule: true) {
    return this.mutateStyleRules("remove_row_style_rule",documentId,{tableId},
      {kind:"remove",conditionFormula,confirmRemoveRule},true);
  }

  private async mutateStyleRules(operation: string, documentId: string, target: StyleTarget,
    intent: StyleIntent, legacy: boolean, preview=false,expectedAttributes?:NativeStyleInput): Promise<unknown> {
    return this.execute(operation,documentId,1,async id => {
      assertPublicTableId(target.tableId);
      if(preview&&target.columnId!==undefined&&!PUBLIC_FORMULA_COLUMN_ID.test(target.columnId))
        throw new Error("Style preview requires a public column ID.");
      if(expectedAttributes!==undefined&&(legacy||intent.kind!=="update"||!PUBLIC_FORMULA_COLUMN_ID.test(target.tableId)||
        (target.columnId!==undefined&&!PUBLIC_FORMULA_COLUMN_ID.test(target.columnId))))
        throw new Error("Style expectation requires an attribute update and public target IDs.");
      if (!legacy) await this.inner.assertDocumentOwner(id);
      const limit=this.inner.maxReadRecords>0?this.inner.maxReadRecords:5000;
      const read=async()=>{
        const metadata=await this.loadPresentationMetadata(id,limit);
        return {metadata,...readStyleMutationState(metadata,target,limit,!legacy)};
      };
      const before=await read();
      const plan=expectedAttributes!==undefined&&intent.kind==="update"
        ?planGuardedPresentation(before.sequence,intent.style,expectedAttributes,
          (sequence,style)=>planStyleMutation(sequence,{...intent,style},false))
        :planStyleMutation(before.sequence,intent,legacy);
      const base={documentId:id,...target};
      const previewResult={documentId:id,tableId:target.tableId,
        ...(target.columnId===undefined?{}:{columnId:target.columnId}),
        ...(target.widgetId===undefined?{}:{widgetId:target.widgetId}),
        source:before.kind,preview:true,pendingChange:plan.changed};
      if (!plan.changed) return preview?previewResult:{...base,changed:false,persistedStyleVerified:true};
      const exclusive=(snapshot:typeof before,helperRef:number)=>
        exclusiveStyleHelper(snapshot.metadata,snapshot.kind,snapshot.sequence.ownerRef,
          snapshot.tableRef,helperRef,limit);
      const helperToRemove=plan.remove===undefined?undefined:exclusive(before,plan.remove);
      if (plan.formula && before.sequence.rules.find(rule=>rule.helperRef===plan.formula!.helperRef)?.formula!==plan.formula.formula) {
        exclusive(before,plan.formula.helperRef);
      }
      if (!isDeepStrictEqual(await read(),before)) throw new Error("Native style state changed before mutation; reconcile first.");
      if(preview)return previewResult;
      const expected=plan.rules.map(rule=>({...rule}));
      let formula=plan.formula;
      const sameOwner=(snapshot:typeof before)=>snapshot.kind===before.kind &&
        snapshot.tableRef===before.tableRef && snapshot.sequence.ownerRef===before.sequence.ownerRef;
      let acknowledged = false;
      try {
        if (plan.add) {
          const helperRef=await this.uiActions.addStyleRule(id,target.tableId,before.kind,before.sequence.ownerRef);
          const staged=await read();
          const prior=staged.sequence.rules.slice(0,before.sequence.rules.length);
          const last=staged.sequence.rules.at(-1);
          const nonRuleOptions=(options:Record<string,unknown>)=> {
            const {rulesOptions:_rules,...others}=options;return others;
          };
          if (!sameOwner(staged) || !isDeepStrictEqual(prior,before.sequence.rules) ||
              staged.sequence.rules.length!==before.sequence.rules.length+1 ||
              last?.helperRef!==helperRef || last.formula!=="" ||
              !isDeepStrictEqual(nonRuleOptions(staged.sequence.options),nonRuleOptions(before.sequence.options))) {
            throw new Error("Native style helper creation did not preserve the prior owner.");
          }
          exclusive(staged,helperRef);
          expected.at(-1)!.helperRef=helperRef;
          formula={helperRef,formula:expected.at(-1)!.formula};
        }
        await this.uiActions.writeStyleMutation(id,target.tableId,before.kind,before.sequence.ownerRef,{
          ...(formula ? {formula}:{}),
          ...((plan.add || plan.remove!==undefined || plan.reorder || !isDeepStrictEqual(plan.options,before.sequence.options))
            ? {optionsJson:JSON.stringify(plan.options)} : {}),
          ...(plan.reorder?{refs:expected.map(rule=>rule.helperRef)}:{}),
          ...(helperToRemove?{removeColumnId:helperToRemove}:{})
        });
        acknowledged = true;
        const after=await read();
        const columns=(after.metadata.columns as {records?:Array<{id:number}>}).records;
        if (!sameOwner(after) || !isDeepStrictEqual(after.sequence.rules,expected) ||
            !isDeepStrictEqual(after.sequence.options,plan.options) ||
            (plan.remove!==undefined && (!Array.isArray(columns) || columns.some(row=>row.id===plan.remove)))) {
          throw new Error("Native style mutation failed complete postconditions.");
        }
        return {...base,changed:true,persistedStyleVerified:true,
          ...(plan.remove!==undefined?{remainingStyleRuleCount:expected.length}:
            operation==="style_rules"&&before.sequence.rules.length<=1?{}:{styleRuleCount:expected.length})};
      } catch {
        // No private native error payload or helper identity leaves this adapter.
        throw new SchemaWriteVerificationError(operation, acknowledged ? "APPLIED" : "UNCERTAIN","Native style effect may be partial or uncertain; inspect before retry.");
      }
    });
  }

  async renameColumn(
    documentIdOrUrl: string,
    tableId: string,
    oldColumnId: string,
    newColumnId: string,
    options:{preview?:boolean}={}
  ): Promise<unknown> {
    return this.execute("rename_column", documentIdOrUrl, 1, (id) => {
      assertPublicTableId(tableId);
      return this.inner.renameColumn(id, tableId, oldColumnId, newColumnId,
        ...(options.preview===true?[options]:[]) as []|[typeof options]);
    });
  }

  async deleteColumns(
    documentIdOrUrl: string,
    tableId: string,
    columnIds: string[],
    options:{preview?:boolean}={}
  ): Promise<unknown> {
    return this.execute("delete_columns", documentIdOrUrl, columnIds.length, (id) => {
      assertPublicTableId(tableId);
      return this.inner.deleteColumns(id, tableId, columnIds,
        ...(options.preview===true?[options]:[]) as []|[typeof options]);
    });
  }

  private async resolveTableRef(documentId: string, tableId: string): Promise<number> {
    assertPublicTableId(tableId);
    const raw = await this.inner.listTables(documentId);
    const root = raw !== null && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : null;
    const tables = Array.isArray(root?.tables) ? root.tables : [];
    for (const entry of tables) {
      if (entry === null || typeof entry !== "object" || Array.isArray(entry)) continue;
      const table = entry as Record<string, unknown>;
      if (table.id !== tableId) continue;
      const fields = table.fields !== null && typeof table.fields === "object" && !Array.isArray(table.fields)
        ? (table.fields as Record<string, unknown>)
        : null;
      const tableRef = fields?.tableRef;
      if (typeof tableRef === "number" && Number.isInteger(tableRef) && tableRef > 0) {
        return tableRef;
      }
      throw new Error(`Grist table "${tableId}" has no usable table reference.`);
    }
    throw new Error(`Grist table "${tableId}" does not exist in document "${documentId}".`);
  }

  private async loadAccessRulesSnapshot(
    documentId: string,
    observeProtectedScopes = false
  ): Promise<AccessRulesSnapshot> {
    const metadataLimit = this.inner.maxReadRecords > 0
      ? this.inner.maxReadRecords
      : 5000;
    const options = { limit: metadataLimit, hidden: true } as const;
    const [resources, rules, tables, columns] = await Promise.all([
      this.inner.queryRecords(documentId, "_grist_ACLResources", options),
      this.inner.queryRecords(documentId, "_grist_ACLRules", options),
      this.inner.queryRecords(documentId, "_grist_Tables", options),
      this.inner.queryRecords(documentId, "_grist_Tables_column", options)
    ]);
    if (
      metadataResponseReachedLimit(resources, metadataLimit) ||
      metadataResponseReachedLimit(rules, metadataLimit) ||
      metadataResponseReachedLimit(tables, metadataLimit) ||
      metadataResponseReachedLimit(columns, metadataLimit)
    ) {
      throw new Error(
        "Grist access-rule metadata reached the configured read limit and may be incomplete; refusing to inspect or mutate policy state."
      );
    }
    return normalizeAccessRulesSnapshot(resources, rules, tables, columns, observeProtectedScopes);
  }

  private async inspectNavigation(documentId: string): Promise<
    | { navigationPageIds: number[] }
    | { navigationNormalizationIncomplete: true }
  > {
    try {
      const snapshot = await this.loadPageOrderSnapshot(documentId);
      return { navigationPageIds: [...snapshot.visiblePageIds] };
    } catch {
      // Unavailable navigation state must not discard otherwise authorized inspection.
      // Reorder writes continue to use the strict snapshot loader directly.
      return { navigationNormalizationIncomplete: true };
    }
  }

  private async loadPageOrderSnapshot(
    documentId: string
  ): Promise<PageOrderSnapshot> {
    const metadataLimit = this.inner.maxReadRecords > 0
      ? this.inner.maxReadRecords
      : 5000;
    const options = { limit: metadataLimit, hidden: true } as const;
    const [pages, views, tables] = await Promise.all([
      this.inner.queryRecords(documentId, "_grist_Pages", options),
      this.inner.queryRecords(documentId, "_grist_Views", options),
      this.inner.queryRecords(documentId, "_grist_Tables", options)
    ]);
    if (
      metadataResponseReachedLimit(pages, metadataLimit) ||
      metadataResponseReachedLimit(views, metadataLimit) ||
      metadataResponseReachedLimit(tables, metadataLimit)
    ) {
      throw new Error(
        "Grist page-order metadata reached the configured read limit and may be incomplete; refusing to reorder navigation."
      );
    }
    return normalizePageOrderSnapshot(pages, views, tables);
  }

  private async loadDocumentUi(
    documentId: string,
    tableResponse?: unknown,
    includeWidgetFields = false,
    includeWidgetFilters = false
  ): Promise<CompletenessAwareDocumentUiContext> {
    const metadataLimit = this.inner.maxReadRecords > 0
      ? this.inner.maxReadRecords
      : 5000;
    const sectionFieldsPromise = includeWidgetFields
      ? this.inner.queryRecords(documentId, "_grist_Views_section_field", {
          limit: metadataLimit,
          hidden: true
        })
      : Promise.resolve(undefined);
    const filtersPromise = includeWidgetFilters
      ? this.inner.queryRecords(documentId, "_grist_Filters", {
          limit: metadataLimit,
          hidden: true
        })
      : Promise.resolve(undefined);
    const [tables, pages, views, sections, sectionFields, filters] = await Promise.all([
      tableResponse ?? this.inner.listTables(documentId),
      this.inner.queryRecords(documentId, "_grist_Pages", {
        limit: metadataLimit,
        hidden: true
      }),
      this.inner.queryRecords(documentId, "_grist_Views", {
        limit: metadataLimit,
        hidden: true
      }),
      this.inner.queryRecords(documentId, "_grist_Views_section", {
        limit: metadataLimit,
        hidden: true
      }),
      sectionFieldsPromise,
      filtersPromise
    ]);
    const context: CompletenessAwareDocumentUiContext = this.documentUi.build(
      documentId,
      tables,
      pages,
      views,
      sections,
      sectionFields,
      filters
    );
    if (sectionFields !== undefined) {
      context[SECTION_FIELDS_METADATA] = sectionFields;
    }
    if (filters !== undefined) {
      context[FILTERS_METADATA] = filters;
    }
    if (
      metadataResponseReachedLimit(pages, metadataLimit) ||
      metadataResponseReachedLimit(views, metadataLimit) ||
      metadataResponseReachedLimit(sections, metadataLimit) ||
      (sectionFields !== undefined &&
        metadataResponseReachedLimit(sectionFields, metadataLimit)) ||
      (filters !== undefined && metadataResponseReachedLimit(filters, metadataLimit))
    ) {
      context.metadataSnapshotIncomplete = true;
    }
    return context;
  }

  private async verifyCreatedDocumentWorkspace(
    documentId: string,
    workspaceId: number,
    capability: GristCapability
  ): Promise<void> {
    try {
      const documents = await this.authorization.listDocuments(
        this.principal,
        capability
      );
      const match = documents.find(({ document }) => {
        const candidates = [String(document.id)];
        if (document.urlId) candidates.push(document.urlId);
        return candidates.includes(documentId);
      });
      if (!match) {
        throw new Error("the created document is not present in current authorized discovery");
      }
      if (String(match.workspace.id) !== String(workspaceId)) {
        throw new Error(
          `the created document resolved to workspace "${String(match.workspace.id)}" instead of "${String(workspaceId)}"`
        );
      }
    } catch (error) {
      if (error instanceof DocumentBootstrapVerificationError) throw error;
      throw new DocumentBootstrapVerificationError(
        documentId,
        error instanceof Error
          ? error.message
          : "post-create destination membership could not be re-read"
      );
    }
  }

  private async execute<T>(
    operation: string,
    documentIdOrUrl: string,
    itemCount: number | undefined,
    action: (documentId: string) => Promise<T>
  ): Promise<T> {
    const definition = getOperation(operation);
    const capability = getRequiredCapability(operation);
    const requestId = this.audit.nextRequestId();
    const started = Date.now();
    let documentId = documentIdOrUrl;
    try {
      documentId = await this.authorization.assertDocumentAllowed(
        this.principal,
        documentIdOrUrl,
        capability
      );
      const result = await action(documentId);
      this.audit.record({
        requestId,
        principal: this.principal.id,
        transport: this.principal.transport,
        operation: definition.name,
        capability,
        documentId,
        ...(itemCount !== undefined ? { itemCount } : {}),
        status: "success",
        durationMs: Date.now() - started
      });
      return result;
    } catch (error) {
      this.auditFailure(
        requestId,
        started,
        definition.name,
        capability,
        documentId,
        error,
        itemCount
      );
      throw error;
    }
  }

  private auditFailure(
    requestId: string,
    started: number,
    operation: string,
    capability: GristCapability,
    documentId: string | undefined,
    error: unknown,
    itemCount?: number
  ): void {
    this.audit.record({
      requestId,
      principal: this.principal.id,
      transport: this.principal.transport,
      operation,
      capability,
      ...(documentId ? { documentId } : {}),
      ...(itemCount !== undefined ? { itemCount } : {}),
      status: "error",
      durationMs: Date.now() - started,
      errorType: error instanceof Error ? error.name : "UnknownError"
    });
  }
}
