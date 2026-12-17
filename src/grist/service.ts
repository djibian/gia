import { isDeepStrictEqual } from "node:util";
import { readVisibleSchema } from "./visibleSchema.js";
import { createOnlyRecordsSupported, nativeLookupValue, type SeedKey } from "./recordEnsure.js";
import { nativeMatchSupported, MAX_RECONCILIATION_COLUMNS } from "./recordReconcile.js";
import { isTriggerColumnType, isTriggerRecalculation, resolveTriggerRecalculation, PUBLIC_FORMULA_COLUMN_ID } from "./columnFormulaReplacement.js";
import { columnCreationFieldsSchema } from "../operations/schemaMutationContract.js";
import { planConfiguredColumns } from "./configuredColumns.js";
import { bootstrapPolicyUnrestricted, emptyNativeRows, readReferenceRelation, verifyCreatedReferenceRelation } from "./referenceRelation.js";
import { AccessPolicy } from "./accessPolicy.js";
import {
  GristApiError,
  GristClient,
  GristTransportError,
  isUncertainGristEffect,
  type GristColumnSpec,
  type GristColumnUpdate,
  type GristDocumentSummary,
  type GristDocumentUpdate,
  type GristTableSpec,
  type GristTableUpdate,
  type NewGristRecord,
  type UpdateGristRecord
} from "./client.js";
import {
  hasReferenceDisplayUpdates,
  resolveReferenceDisplayMutation,
  verifyReferenceDisplayMutation
} from "./referenceDisplay.js";

export type PublicDocumentType = "normal" | "template" | "tutorial";

export const DOCUMENT_TIMEZONE_CHOICES = ["UTC", "Europe/Paris"] as const;
import { planDocumentLocaleUpdate, readNativeDocumentSettings } from "./documentLocale.js";

export interface DocumentMetadataUpdateInput {
  name?: string;
  type?: PublicDocumentType;
  timezone?: string;
  locale?: string;
}

export interface PublicDocumentMetadata {
  id: string;
  name: string;
  type: PublicDocumentType;
}

interface PublicDocumentSettings {
  status: "supported" | "protected" | "incomplete";
  locale?: string;
  timezone?: string;
}

export interface GristServiceOptions {
  nativeLookupQualified?: boolean;
  maxReadRecords: number;
  maxWriteRecords: number;
  writeBatchRecords: number;
  maxSchemaItems: number;
}

export interface QueryRecordsOptions {
  /** Optional model-facing projection, never a native authorization or query predicate. */
  columnIds?: string[];
  filter?: Record<string, unknown[]>;
  sort?: string;
  limit?: number;
  hidden?: boolean;
  cellFormat?: "normal" | "typed";
}

export class PartialBatchError extends Error {
  constructor(
    public readonly operation: string,
    public readonly completedBatches: number,
    public readonly completedItems: number,
    public readonly failedBatch: number,
    public readonly cause: unknown,
    public readonly confirmedResults: unknown[] = [],
    public readonly failedItems: number = 0,
    public readonly remainingBatches: number = 0,
    public readonly remainingItems: number = 0
  ) {
    super(
      `${operation} partially completed: ${completedItems} item(s) were already applied in ${completedBatches} batch(es) before batch ${failedBatch} failed. Do not retry the whole operation blindly.`
    );
    this.name = "PartialBatchError";
  }
}

export class SchemaWriteVerificationError extends Error {
  public readonly status: number | undefined;

  constructor(
    public readonly operation: string,
    public readonly effectState: "APPLIED" | "UNCERTAIN",
    message: string,
    nativeFailure?: unknown,
    public readonly confirmedResults?: readonly {columns: readonly {id:string}[]}[],
    public readonly batchProgress?: {
      completedBatches: number; completedItems: number; confirmedEffects: unknown[];
      acknowledgedBatch: number; acknowledgedItems: number;
      remainingBatches: number; remainingItems: number;
    }
  ) {
    super(
      `${message} The schema write may already have succeeded; do not retry the whole operation blindly.`
    );
    this.name = "SchemaWriteVerificationError";
    // Preserve only HTTP failure status from an unacknowledged native write,
    // never a private response body or a subsequent readback failure.
    this.status = effectState === "UNCERTAIN" &&
      nativeFailure instanceof GristApiError && isUncertainGristEffect(nativeFailure) &&
      Number.isInteger(nativeFailure.status) && nativeFailure.status >= 400 && nativeFailure.status <= 599
      ? nativeFailure.status : undefined;
  }
}

export class UncertainWriteError extends Error {
  constructor(
    public readonly operation: string,
    public readonly completedBatches: number,
    public readonly completedItems: number,
    public readonly uncertainBatch: number,
    public readonly uncertainItems: number,
    public readonly remainingBatches: number,
    public readonly remainingItems: number,
    public readonly confirmedResults: unknown[],
    public readonly cause: unknown,
    public readonly keyedRecovery?: {
      recoveryObservations: readonly {requestIndex:number;recordId:number}[];
      notAppliedItems: number;
    },
    public readonly attemptedRecordIds?: readonly number[]
  ) {
    super(
      `${operation} has an uncertain write outcome for batch ${uncertainBatch}. Do not retry the whole operation until the uncertain effect is reconciled.`
    );
    this.name = "UncertainWriteError";
  }
}

function chunk<T>(items: readonly T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    chunks.push(items.slice(index, index + size));
  }
  return chunks;
}

function batchedResult(results: unknown[]): unknown {
  if (results.length === 1) return results[0];
  return {
    batches: results.length,
    results
  };
}

function countRemainingItems<T>(batches: readonly T[][], index: number): number {
  return batches
    .slice(index + 1)
    .reduce((count, batch) => count + batch.length, 0);
}

type JsonRecord = Record<string, unknown>;
type CreatedIdKind = "string" | "positiveInteger";

function jsonRecord(value: unknown): JsonRecord | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as JsonRecord)
    : null;
}

function validCreatedId(value: unknown, kind: CreatedIdKind): value is string | number {
  if (kind === "string") return typeof value === "string" && value.length > 0;
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

function normalizeDocumentType(value: unknown): PublicDocumentType {
  if (value === undefined || value === null) return "normal";
  if (value === "template" || value === "tutorial") return value;
  throw new Error("Grist returned an unsupported document type.");
}

function projectDocumentMetadata(
  documentId: string,
  document: GristDocumentSummary
): PublicDocumentMetadata {
  if (typeof document.name !== "string" || !document.name.trim()) {
    throw new Error("Grist document name metadata is unavailable.");
  }
  return {
    id: documentId,
    name: document.name,
    type: normalizeDocumentType(document.type)
  };
}

function nativeTimezone(value: unknown): string | undefined {
  if (typeof value !== "string" || !/^[A-Za-z][A-Za-z0-9_+/-]{0,63}$/.test(value)) return undefined;
  try {
    const resolved = new Intl.DateTimeFormat("en", { timeZone: value }).resolvedOptions().timeZone;
    if (value.toLowerCase() === resolved.toLowerCase() && value !== resolved) return undefined;
    return value;
  } catch {
    return undefined;
  }
}

function projectDocumentSettings(response: unknown): PublicDocumentSettings {
  const records = jsonRecord(response)?.records;
  const row = Array.isArray(records) && records.length === 1 ? jsonRecord(records[0]) : null;
  const fields = row?.id === 1 ? jsonRecord(row.fields) : null;
  if (!fields) return { status: "incomplete" };

  let locale: string | undefined;
  const stored = fields.documentSettings;
  if (typeof stored === "string" && stored.length <= 16_384) {
    try {
      const candidate = jsonRecord(JSON.parse(stored))?.locale;
      if (typeof candidate === "string" && /^[a-z]{2,3}(?:-[A-Z][a-z]{3})?(?:-(?:[A-Z]{2}|\d{3}))?$/.test(candidate) &&
          Intl.getCanonicalLocales(candidate)[0] === candidate) locale = candidate;
    } catch {
      // Native settings may be malformed; report only independently identified fields.
    }
  }

  const timezone = nativeTimezone(fields.timezone);
  return {
    status: locale && timezone ? "supported" : "incomplete",
    ...(locale ? { locale } : {}),
    ...(timezone ? { timezone } : {})
  };
}

function projectCreatedItems(
  response: unknown,
  collection: "tables" | "columns" | "records",
  expectedCount: number,
  idKind: CreatedIdKind
): unknown {
  const root = jsonRecord(response);
  const rawItems = root && Array.isArray(root[collection]) ? root[collection] : [];
  let incomplete = root === null || !Array.isArray(root?.[collection]);
  const items: Array<{ id: string | number }> = [];

  for (const value of rawItems) {
    const item = jsonRecord(value);
    const id = item?.id;
    if (!validCreatedId(id, idKind)) {
      incomplete = true;
      continue;
    }
    items.push({ id });
  }

  if (rawItems.length !== expectedCount || items.length !== expectedCount) {
    incomplete = true;
  }

  return {
    [collection]: items,
    ...(incomplete ? { resultNormalizationIncomplete: true } : {})
  };
}

function schemaIdentities(
  response: unknown,
  collection: "tables" | "columns"
): { byId: Map<string, number>; byRef: Map<number, string> } {
  const values = jsonRecord(response)?.[collection];
  if (!Array.isArray(values) || values.length > 5000)
    throw new Error("Schema identity metadata is unavailable or exceeds the verification bound.");
  const byId = new Map<string, number>();
  const byRef = new Map<number, string>();
  for (const value of values) {
    const item = jsonRecord(value);
    const id = item?.id;
    const ref = jsonRecord(item?.fields)?.[collection === "tables" ? "tableRef" : "colRef"];
    if (
      typeof id !== "string" || !id.trim() ||
      typeof ref !== "number" || !Number.isSafeInteger(ref) || ref <= 0 ||
      byId.has(id) || byRef.has(ref)
    ) {
      throw new Error("Schema identity metadata is incomplete or ambiguous; refusing to guess IDs.");
    }
    byId.set(id, ref);
    byRef.set(ref, id);
  }
  return { byId, byRef };
}


/** Bounded visible schema identities used by table and configured-column reconciliation. */
function tableSeedSnapshot(raw: unknown): Map<string, {
  ref:number; columns:Map<string,{ref:number;type:string;isFormula?:boolean}>
}> {
  const result=new Map<string,{ref:number;columns:Map<string,{ref:number;type:string;isFormula?:boolean}>}>();
  for(const table of readVisibleSchema(raw,512)){
    const columns=new Map<string,{ref:number;type:string;isFormula?:boolean}>();
    for(const {id,fields} of table.columns){
      const {colRef,type,isFormula}=fields;
      if(typeof type!=="string"||!type)throw Error("Native column identity or type is ambiguous.");
      columns.set(id,{ref:colRef,type,
        ...(typeof isFormula==="boolean"?{isFormula}:{})});
    }
    result.set(table.id,{ref:table.fields.tableRef,columns});
  }
  return result;
}
function missingTableSeeds(
  current:ReturnType<typeof tableSeedSnapshot>, tables:readonly GristTableSpec[]
):GristTableSpec[] {
  return tables.filter(table=>{
    const saved=current.get(table.id);
    if(!saved)return true;
    for(const column of table.columns??[]) {
      const existing=saved.columns.get(column.id);
      if(existing?.type!==column.fields?.type ||
         (column.fields?.isFormula===false && existing?.isFormula!==false))
        throw new Error("Existing table seed is missing or has a conflicting requested type or writable intent.");
    }
    return false;
  });
}
function unchangedTableSeeds(
  before:ReturnType<typeof tableSeedSnapshot>,after:ReturnType<typeof tableSeedSnapshot>,
  addedColumns?: {tableId:string;count:number}
):void{
  for(const [id,old] of before) {
    const now=after.get(id);
    const added=addedColumns?.tableId===id ? addedColumns.count : 0;
    if(!now||now.ref!==old.ref||now.columns.size!==old.columns.size+added)
      throw new Error("Existing native table changed during seed creation.");
    for(const [colId,col] of old.columns){
      const current=now.columns.get(colId);
      if(!current||current.ref!==col.ref||current.type!==col.type||
         current.isFormula!==col.isFormula)
        throw new Error("Existing native column changed during seed creation.");
    }
  }
}


/** Complete native per-table column snapshot, including generated hidden columns. */
type ColumnSeedState = {
  ref: number; type: string; isFormula?: boolean; formula?: string;
  recalcWhen?: unknown; recalcDeps?: unknown;
};

/** Complete native column identities and, when present, formula ownership/text. */
function typedColumnSeedSnapshot(raw: unknown): Map<string,ColumnSeedState> {
  const values=jsonRecord(raw)?.columns;
  if (!Array.isArray(values) || values.length > 5000) {
    throw new Error("Native expanded column metadata is unavailable or exceeds the limit.");
  }
  const result=new Map<string,ColumnSeedState>();
  const refs=new Set<number>();
  for(const entry of values){
    const item=jsonRecord(entry), fields=jsonRecord(item?.fields);
    const id=item?.id,ref=fields?.colRef,type=fields?.type;
    if(typeof id!=="string"||!id||result.has(id)||
       typeof ref!=="number"||!Number.isSafeInteger(ref)||ref<1||refs.has(ref)||
       typeof type!=="string"||!type||
       (fields?.isFormula!==undefined&&typeof fields.isFormula!=="boolean")||
       (fields?.formula!==undefined&&typeof fields.formula!=="string")) {
      throw new Error("Native column identity/type/formula is incomplete or ambiguous.");
    }
    result.set(id,{
      ref,type,
      ...(typeof fields?.isFormula==="boolean"?{isFormula:fields.isFormula}:{}),
      ...(typeof fields?.formula==="string"?{formula:fields.formula}:{}),
      recalcWhen: fields?.recalcWhen,
      recalcDeps: fields?.recalcDeps
    });refs.add(ref);
  }
  return result;
}

function columnMatchesSeed(
  stored: ColumnSeedState|undefined, fields: Record<string,unknown>
): boolean {
  if (!stored || stored.type!==fields.type) return false;
  // Preserve existing v2 type-only seed semantics: Grist itself decides
  // whether newly inserted native columns default to formula or data.
  if (fields.isFormula === undefined) return true;
  if (stored.isFormula !== fields.isFormula) return false;
  if (fields.formula === undefined) return true;
  return stored.formula === fields.formula &&
    (fields.isFormula === true ||
      (stored.recalcWhen === fields.recalcWhen &&
        isDeepStrictEqual(stored.recalcDeps, fields.recalcDeps ?? null)));
}

function targetSchemaRefs(byId: Map<string, number>, ids: string[]): number[] {
  return ids.map((id) => {
    const ref = byId.get(id);
    if (ref === undefined) throw new Error(`Schema target "${id}" is unavailable.`);
    return ref;
  });
}

/** Resolve once, then compare the bounded identity projection immediately before dispatch.
 * This is a freshness check, not a native compare-and-swap. */
async function freshSchemaTargets(
  collection: "tables" | "columns", ids: string[], read: () => Promise<unknown>
) {
  const before = schemaIdentities(await read(), collection);
  const refs = targetSchemaRefs(before.byId, ids);
  if (!isDeepStrictEqual(before, schemaIdentities(await read(), collection)))
    throw new Error("Native schema identities changed before mutation; reconcile first.");
  return { before, refs };
}

async function resultingSchemaIds(
  operation: string,
  collection: "tables" | "columns",
  refs: number[],
  read: () => Promise<unknown>
): Promise<string[]> {
  try {
    const { byRef } = schemaIdentities(await read(), collection);
    return refs.map((ref) => {
      const id = byRef.get(ref);
      if (id === undefined) throw new Error("Updated schema identity is unavailable.");
      return id;
    });
  } catch {
    throw new SchemaWriteVerificationError(operation, "APPLIED", "The resulting stable schema IDs could not be verified.");
  }
}

export class GristService {
  private assertCreationColumnFields(column: GristColumnSpec): void {
    if (column.fields !== undefined && !columnCreationFieldsSchema.safeParse(column.fields).success) {
      throw new Error("Unsupported column creation fields. Apply description or visibleColumnId through update_columns after creation.");
    }
  }

  constructor(
    private readonly client: GristClient,
    private readonly accessPolicy: AccessPolicy,
    private readonly options: GristServiceOptions
  ) {}

  get nativeLookupQualified():boolean {
    return this.options.nativeLookupQualified===true;
  }

  get maxReadRecords(): number {
    return this.options.maxReadRecords;
  }

  get maxWriteRecords(): number {
    return this.options.maxWriteRecords;
  }

  get writeBatchRecords(): number {
    return this.options.writeBatchRecords;
  }

  get maxSchemaItems(): number {
    return this.options.maxSchemaItems;
  }

  async createDocument(
    workspaceId: number,
    name: string
  ): Promise<string> {
    this.assertWorkspaceId(workspaceId);
    await this.accessPolicy.assertWorkspaceAllowed(workspaceId);
    const documentName = this.normalizeDocumentName(name);
    try {
      return await this.client.createDocument(workspaceId, documentName);
    } finally {
      this.accessPolicy.invalidate();
    }
  }

  async copyDocument(
    sourceDocumentIdOrUrl: string,
    workspaceId: number,
    name: string
  ): Promise<string> {
    return this.copyDocumentToWorkspace(sourceDocumentIdOrUrl, workspaceId, name, false);
  }

  async copyDocumentAsTemplate(
    sourceDocumentIdOrUrl: string,
    workspaceId: number,
    name: string
  ): Promise<string> {
    return this.copyDocumentToWorkspace(sourceDocumentIdOrUrl, workspaceId, name, true);
  }

  private async copyDocumentToWorkspace(
    sourceDocumentIdOrUrl: string,
    workspaceId: number,
    name: string,
    asTemplate: boolean
  ): Promise<string> {
    this.assertWorkspaceId(workspaceId);
    const sourceDocumentId = await this.accessPolicy.assertDocumentAllowed(
      sourceDocumentIdOrUrl
    );
    await this.accessPolicy.assertWorkspaceAllowed(workspaceId);
    const documentName = this.normalizeDocumentName(name);
    try {
      return await (asTemplate
        ? this.client.copyDocumentAsTemplate(sourceDocumentId, workspaceId, documentName)
        : this.client.copyDocument(sourceDocumentId, workspaceId, documentName));
    } finally {
      this.accessPolicy.invalidate();
    }
  }

  async listDocumentAccess(documentIdOrUrl: string): Promise<unknown> {
    const id = await this.accessPolicy.assertDocumentAllowed(documentIdOrUrl);
    return this.client.listDocumentAccess(id);
  }

  async grantDocumentUser(
    documentIdOrUrl: string, email: string, role: "viewers" | "editors"
  ): Promise<unknown> {
    const id = await this.accessPolicy.assertDocumentAllowed(documentIdOrUrl);
    return this.client.grantDocumentUser(id, email, role);
  }

  async revokeDocumentUser(
    documentIdOrUrl: string, email: string
  ): Promise<unknown> {
    const id = await this.accessPolicy.assertDocumentAllowed(documentIdOrUrl);
    return this.client.revokeDocumentUser(id, email);
  }

  async resolvePublicFormPath(documentIdOrUrl: string, linkId: string, widgetId: number, absolute = false): Promise<string> {
    const id = await this.accessPolicy.assertDocumentAllowed(documentIdOrUrl);
    return this.client.resolvePublicFormPath(id, linkId, widgetId, absolute);
  }

  async assertDocumentOwner(documentIdOrUrl: string): Promise<void> {
    const documentId = await this.accessPolicy.assertDocumentAllowed(documentIdOrUrl);
    const document = await this.client.getDocument(documentId);
    if (document.access !== "owners") {
      throw new Error(
        "Grist document owner access is required for this operation."
      );
    }
  }

  async getDocumentMetadata(
    documentIdOrUrl: string
  ): Promise<PublicDocumentMetadata & { settings: PublicDocumentSettings }> {
    const documentId = await this.accessPolicy.assertDocumentAllowed(documentIdOrUrl);
    const [document, settings] = await Promise.all([
      this.client.getDocument(documentId),
      this.readDocumentSettings(documentId)
    ]);
    return { ...projectDocumentMetadata(documentId, document), settings };
  }

  private async readDocumentSettings(documentId: string): Promise<PublicDocumentSettings> {
    try {
      const response = await this.client.queryRecords(documentId, "_grist_DocInfo", {
        limit: 2,
        hidden: true
      });
      return projectDocumentSettings(response);
    } catch (error) {
      if (error instanceof GristApiError && error.status === 403) return { status: "protected" };
      if (error instanceof GristApiError && error.status === 404) return { status: "incomplete" };
      throw error;
    }
  }

  async updateDocument(
    documentIdOrUrl: string,
    update: DocumentMetadataUpdateInput,
    options:{preview?:boolean}={}
  ): Promise<unknown> {
    const documentId = await this.accessPolicy.assertDocumentAllowed(documentIdOrUrl);
    const preview=options.preview===true;
    if (update.locale !== undefined) {
      if (update.name !== undefined || update.type !== undefined || update.timezone !== undefined)
        throw Error("Send locale separately from other metadata.");
      return this.updateDocumentLocale(documentId, update.locale, preview);
    }
    if (update.timezone !== undefined) {
      if (update.name !== undefined || update.type !== undefined) {
        throw new Error("Send a timezone update separately from a name or type update.");
      }
      return this.updateDocumentTimezone(documentId, update.timezone, preview);
    }
    if (update.name === undefined && update.type === undefined) {
      throw new Error("At least one document metadata field must be updated.");
    }

    const requestedName =
      update.name !== undefined ? this.normalizeDocumentName(update.name) : undefined;
    if (
      update.type !== undefined &&
      !(["normal", "template", "tutorial"] as const).includes(update.type)
    ) {
      throw new Error(`Unsupported document type "${String(update.type)}".`);
    }

    const before = projectDocumentMetadata(
      documentId,
      await this.client.getDocument(documentId)
    );
    const expected: PublicDocumentMetadata = {
      id: documentId,
      name: requestedName ?? before.name,
      type: update.type ?? before.type
    };
    const changed=before.name!==expected.name||before.type!==expected.type;
    if(preview)return {documentId,preview:true,pendingNativeDispatch:changed};
    if (!changed) {
      return { document: before, changed: false };
    }

    const nativeUpdate: GristDocumentUpdate = {};
    if (requestedName !== undefined) nativeUpdate.name = requestedName;
    if (update.type !== undefined) {
      nativeUpdate.type = update.type === "normal" ? null : update.type;
    }

    await this.client.updateDocument(documentId, nativeUpdate);
    try {
      const after = projectDocumentMetadata(
        documentId,
        await this.client.getDocument(documentId)
      );
      if (
        after.id !== expected.id ||
        after.name !== expected.name ||
        after.type !== expected.type
      ) {
        throw new Error("Document metadata did not match the requested state.");
      }
      return { document: after, changed: true };
    } catch (error) {
      throw new SchemaWriteVerificationError(
        "update_document", "APPLIED",
        error instanceof Error
          ? error.message
          : "Updated document metadata could not be verified."
      );
    }
  }

  private async updateDocumentLocale(documentId: string, locale: string, preview:boolean): Promise<unknown> {
    const read = () => this.client.queryRecords(documentId, "_grist_DocInfo", {
      limit: 2, hidden: true
    });
    const before = await read();
    const plan = planDocumentLocaleUpdate(before, locale);
    if(preview)return {documentId,preview:true,pendingNativeDispatch:plan.changed};
    if (!plan.changed) return { documentId,
      settings: projectDocumentSettings(before), changed: false };
    await this.client.applyUserActions(documentId, [
      ["UpdateRecord", "_grist_DocInfo", 1, { documentSettings: plan.documentSettings }]
    ]);
    try {
      const afterNative = await read();
      if (!isDeepStrictEqual(readNativeDocumentSettings(afterNative), plan.expected))
        throw Error("Native settings preservation failed.");
      const settings = projectDocumentSettings(afterNative);
      if (settings.locale !== locale) throw Error("Locale postcondition failed.");
      return { documentId, settings, changed: true };
    } catch {
      throw new SchemaWriteVerificationError("update_document", "APPLIED",
        "Native locale post-state uncertain; do not blindly replay.");
    }
  }

  private async updateDocumentTimezone(documentId: string, value: string, preview:boolean): Promise<unknown> {
    const timezone = DOCUMENT_TIMEZONE_CHOICES.find(choice => choice === value);
    if (!timezone) throw new Error("Timezone must be UTC or Europe/Paris for the qualified native settings update.");
    const before = await this.readDocumentSettings(documentId);
    if (!before.timezone) throw new Error("Current Grist timezone metadata is unavailable.");
    if(preview)return {documentId,preview:true,pendingNativeDispatch:before.timezone!==timezone};
    if (before.timezone === timezone) return { documentId, settings: before, changed: false };

    await this.client.applyUserActions(documentId, [
      ["UpdateRecord", "_grist_DocInfo", 1, { timezone }]
    ]);
    try {
      const after = await this.readDocumentSettings(documentId);
      if (after.timezone !== timezone) throw new Error("Timezone postcondition not met.");
      return { documentId, settings: after, changed: true };
    } catch {
      throw new SchemaWriteVerificationError("update_document", "APPLIED", "The Grist timezone could not be verified.");
    }
  }

  async listTables(
    documentIdOrUrl: string,
    options: { expandColumns?: boolean } = {}
  ): Promise<unknown> {
    const documentId = await this.accessPolicy.assertDocumentAllowed(documentIdOrUrl);
    return this.client.listTables(documentId, options);
  }

  async createTables(
    documentIdOrUrl: string,
    tables: GristTableSpec[]
  ): Promise<unknown> {
    const documentId = await this.accessPolicy.assertDocumentAllowed(documentIdOrUrl);
    const schemaItems = tables.reduce(
      (count, table) => count + 1 + (table.columns?.length ?? 0),
      0
    );
    this.assertSchemaCount(schemaItems);
    this.assertUniqueStrings(tables.map((table) => table.id), "Table IDs");
    for (const table of tables) {
      this.assertIdentifier(table.id, "Table ID");
      if (!Array.isArray(table.columns) || table.columns.length === 0) {
        throw new Error("Each new table requires at least one column.");
      }
      this.assertUniqueStrings(table.columns.map((column) => column.id), "Column IDs");
      for (const column of table.columns) {
        this.assertIdentifier(column.id, "Column ID");
        this.assertCreationColumnFields(column);
      }
    }
    const result = await this.client.createTables(documentId, tables);
    return projectCreatedItems(result, "tables", tables.length, "string");
  }


  /** Only absent tables are created; already-created seeds are verified, not overwritten. */
  async ensureTables(documentIdOrUrl:string,tables:GristTableSpec[],{preview=false}:{preview?:boolean}={}):Promise<unknown>{
    const documentId=await this.accessPolicy.assertDocumentAllowed(documentIdOrUrl);
    this.assertSchemaCount(tables.reduce((n,t)=>n+1+(t.columns?.length??0),0));
    this.assertUniqueStrings(tables.map(t=>t.id),"Table IDs");
    const typeAllowed=/^(?:Any|Text|Numeric|Int|Bool|Date|DateTime:(?:UTC|Europe\/Paris)|Attachments|Choice|ChoiceList|Ref:[A-Za-z][A-Za-z0-9_]*|RefList:[A-Za-z][A-Za-z0-9_]*)$/;
    for(const table of tables){
      this.assertIdentifier(table.id,"Table ID");
      if(!table.columns?.length)throw new Error("Each table seed needs a column.");
      this.assertUniqueStrings(table.columns.map(col=>col.id),"Column IDs");
      for(const col of table.columns){
        this.assertIdentifier(col.id,"Column ID");
        const keys=col.fields?Object.keys(col.fields):[];
        if(!col.fields||typeof col.fields.type!=="string"||
           !typeAllowed.test(col.fields.type)||
           !(keys.length===1&&keys[0]==="type"||
             keys.length===2&&keys.includes("type")&&col.fields.isFormula===false))
          throw new Error("Table seeds require a supported type and optional isFormula:false.");
      }
    }
    const read=()=>this.client.listTables(documentId,{expandColumns:true});
    const before=tableSeedSnapshot(await read());
    const missing=missingTableSeeds(before,tables);
    if(missing.length&&!isDeepStrictEqual(before,tableSeedSnapshot(await read()))) {
      throw new Error("Native table metadata changed before creation; reconcile first.");
    }
    if(preview)return {documentId,preview:true,
      existingTableIds:tables.filter(t=>!missing.includes(t)).map(t=>t.id),
      pendingTableIds:missing.map(t=>t.id)};
    if(!missing.length)return {tables:tables.map(t=>({id:t.id,created:false})),
      changed:false,persistedSchemaVerified:true};
    let acknowledged = false;
    try {
      const result=projectCreatedItems(
        await this.client.createTables(documentId,missing),"tables",missing.length,"string"
      ) as {tables:{id:string}[];resultNormalizationIncomplete?:boolean};
      if(result.resultNormalizationIncomplete||
         result.tables.some((table,i)=>table.id!==missing[i]?.id))
        throw new Error("Native Grist returned incomplete or changed table IDs.");
      acknowledged = true;
      const after=tableSeedSnapshot(await read());
      unchangedTableSeeds(before,after);
      if(missingTableSeeds(after,tables).length)
        throw new Error("New table seeds could not be confirmed on native readback.");
      const ids=new Set(missing.map(t=>t.id));
      return {tables:tables.map(t=>({id:t.id,created:ids.has(t.id)})),
        changed:true,persistedSchemaVerified:true};
    }catch(error){
      throw new SchemaWriteVerificationError("ensure_tables", acknowledged ? "APPLIED" : "UNCERTAIN",
        "Native table creation could not be verified.", error);
    }
  }

  async updateTables(
    documentIdOrUrl: string,
    tables: GristTableUpdate[], options:{preview?:boolean}={}
  ): Promise<unknown> {
    const documentId = await this.accessPolicy.assertDocumentAllowed(documentIdOrUrl);
    this.assertSchemaCount(tables.length);
    this.assertUniqueStrings(tables.map((table) => table.id), "Table IDs");
    for (const table of tables) this.assertIdentifier(table.id, "Table ID");
    const targetTableIds = tables.map((table) => table.id);
    if(options.preview===true&&targetTableIds.some(id=>!PUBLIC_FORMULA_COLUMN_ID.test(id)))
      throw new Error("Schema preview requires public table IDs.");
    const read = () => this.client.listTables(documentId);
    const { refs } = await freshSchemaTargets("tables", targetTableIds, read);
    if(options.preview===true)return {documentId,preview:true,targetTableIds,pendingNativeDispatch:true};
    await this.client.updateTables(documentId, tables);
    const tableIds = await resultingSchemaIds("update_tables", "tables", refs, read);
    return {
      targetTableIds,
      updatedTables: targetTableIds.map((targetTableId, index) => ({ targetTableId, tableId: tableIds[index]! })),
      updated: true
    };
  }

  /** Native censored rows retain their private record IDs even when public names
   * and column parent IDs are blanked. A saturated read cannot prove absence. */
  private async readDeletionIdentities(documentId: string, kind: "tables" | "columns") {
    const limit = Math.min(this.options.maxReadRecords || 5001, 5001);
    const records = jsonRecord(await this.client.queryRecords(
      documentId, kind === "tables" ? "_grist_Tables" : "_grist_Tables_column",
      { limit, hidden: true }
    ))?.records;
    if (!Array.isArray(records) || records.length >= limit)
      throw new Error("Native schema identity metadata is unavailable or exceeds the verification bound.");
    const byRef = new Map<number, {name: string; parentRef: number}>();
    const names = new Set<string>();
    for (const raw of records) {
      const row = jsonRecord(raw);
      const ref = row?.id;
      const fields = jsonRecord(row?.fields);
      const name = fields?.[kind === "tables" ? "tableId" : "colId"];
      const parentRef = kind === "tables" ? 0 : fields?.parentId;
      if (typeof ref !== "number" || !Number.isSafeInteger(ref) || ref < 1 ||
          byRef.has(ref) || typeof name !== "string" ||
          typeof parentRef !== "number" || !Number.isSafeInteger(parentRef) || parentRef < 0 ||
          (kind === "columns" && (name === "") !== (parentRef === 0)) ||
          (name !== "" && (!name.trim() || names.has(`${parentRef}:${name}`)))) {
        throw new Error("Native schema identity metadata is incomplete or ambiguous.");
      }
      byRef.set(ref, {name, parentRef});
      if (name !== "") names.add(`${parentRef}:${name}`);
    }
    return byRef;
  }

  async deleteTable(documentIdOrUrl: string, tableId: string, options:{preview?:boolean}={}): Promise<unknown> {
    const documentId = await this.accessPolicy.assertDocumentAllowed(documentIdOrUrl);
    this.assertIdentifier(tableId, "Table ID");
    const read = () => this.readDeletionIdentities(documentId, "tables");
    const before = await read();
    const target = [...before].find(([, identity]) => identity.name === tableId);
    if (!target || !isDeepStrictEqual(before, await read()))
      throw new Error("Native table identity is unavailable or changed before deletion; reconcile first.");
    if(options.preview===true)return {documentId,tableId,preview:true,pendingDeletionTableId:tableId};
    await this.client.applyUserActions(documentId, [["RemoveTable", tableId]]);
    try {
      const after = await read();
      if (after.has(target[0]) || [...after.values()].some(identity => identity.name === tableId))
        throw new Error("Native table identity still present.");
    } catch {
      throw new SchemaWriteVerificationError("delete_table", "APPLIED",
        "The acknowledged native table deletion identity could not be verified.");
    }
    return { tableId, deleted: true, persistedIdentityVerified: true };
  }

  async listColumns(
    documentIdOrUrl: string,
    tableId: string,
    options: { hidden?: boolean } = {}
  ): Promise<unknown> {
    const documentId = await this.accessPolicy.assertDocumentAllowed(documentIdOrUrl);
    this.assertIdentifier(tableId, "Table ID");
    return this.client.listColumns(documentId, tableId, options);
  }

  /** Native visible reciprocal column, restricted to an empty ordinary table pair. */
  async ensureReverseReference(documentIdOrUrl:string,tableId:string,columnId:string,targetTableId:string):Promise<unknown>{
    const documentId=await this.accessPolicy.assertDocumentAllowed(documentIdOrUrl);
    await this.assertDocumentOwner(documentId);
    this.assertSchemaCount(1);
    for(const id of [tableId,columnId,targetTableId]){
      if(!PUBLIC_FORMULA_COLUMN_ID.test(id))throw Error("Public stable table and column IDs required.");
    }
    const read=()=>this.client.listTables(documentId,{expandColumns:true});
    const before=await read();
    const state=readReferenceRelation(before,tableId,columnId);
    if((state.status!=="unbound"&&state.status!=="paired")||state.targetTableId!==targetTableId)
      throw Error("Native stored reference or target identity is unsupported, incomplete or changed.");
    const result={documentId,tableId,columnId};
    if(state.status==="paired")return {...result,...state,changed:false,persistedRelationVerified:true};
    const readPolicy=()=>Promise.all(["_grist_ACLResources","_grist_ACLRules","_grist_Shares"].map(
      table=>this.queryRecords(documentId,table,{limit:2,hidden:true})));
    const policy=await readPolicy();
    if(!bootstrapPolicyUnrestricted(policy[0],policy[1],policy[2]))
      throw Error("Reciprocal reference creation requires an unrestricted bootstrap document without custom ACL or shares.");
    const empty=async()=>emptyNativeRows(await this.queryRecords(documentId,tableId,{limit:1}))&&
      emptyNativeRows(await this.queryRecords(documentId,targetTableId,{limit:1}));
    if(!await empty()||!isDeepStrictEqual(before,await read())||!await empty()||
        !isDeepStrictEqual(policy,await readPolicy()))
      throw Error("Reciprocal reference creation requires two verified empty ordinary tables and unchanged schema/policy.");
    let acknowledged = false;
    try {
      await this.client.applyUserActions(documentId,[["AddReverseColumn",tableId,columnId]]);
      acknowledged = true;
      const pair=verifyCreatedReferenceRelation(before,await read(),tableId,columnId,targetTableId);
      if(!await empty()||!isDeepStrictEqual(policy,await readPolicy()))throw Error("Native table emptiness or policy changed during creation.");
      return {...result,...pair,changed:true,persistedRelationVerified:true};
    } catch (error) {
      throw new SchemaWriteVerificationError("ensure_reverse_reference", acknowledged ? "APPLIED" : "UNCERTAIN",
        "Native reciprocal reference creation could not be verified.", error);
    }
  }

  async createColumns(
    documentIdOrUrl: string,
    tableId: string,
    columns: GristColumnSpec[]
  ): Promise<unknown> {
    const documentId = await this.accessPolicy.assertDocumentAllowed(documentIdOrUrl);
    this.assertIdentifier(tableId, "Table ID");
    this.assertSchemaCount(columns.length);
    this.assertUniqueStrings(columns.map((column) => column.id), "Column IDs");
    if (columns.some(column => "configuration" in column)) {
      const read = () => this.client.listTables(documentId, { expandColumns: true });
      const initial = await read();
      const before = tableSeedSnapshot(initial);
      const missing = planConfiguredColumns(initial, tableId, columns);
      if (missing.length > 0) {
        const fresh = await read();
        if (!isDeepStrictEqual(before, tableSeedSnapshot(fresh)) ||
            !isDeepStrictEqual(missing, planConfiguredColumns(fresh, tableId, columns))) {
          throw new Error("Native configured column metadata changed before creation; reconcile first.");
        }
        const response = await this.client.createColumns(documentId, tableId, missing);
        const created = projectCreatedItems(response, "columns", missing.length, "string");
        const result = jsonRecord(created);
        const actualIds = (result?.columns as { id: string }[]).map(column => column.id);
        if (result?.resultNormalizationIncomplete ||
            actualIds.some((id, index) => id !== missing[index]?.id)) {
          throw new UncertainWriteError("create_columns", 0, 0, 1, missing.length, 0, 0,
            [created], new Error("Native configured column acknowledgement is incomplete or changed."));
        }
        try {
          const current = await read();
          const after = tableSeedSnapshot(current);
          unchangedTableSeeds(before, after, {tableId, count:missing.length});
          if (after.size !== before.size ||
              planConfiguredColumns(current, tableId, columns).length !== 0) {
            throw new Error("Native configured column identity or options did not match.");
          }
        } catch {
          // The exact normalized creation IDs are known; a later readback error
          // is not evidence about the native write response.
          throw new SchemaWriteVerificationError("create_columns", "APPLIED",
            "Native configured column creation could not be verified.", undefined,
            [{columns:actualIds.map(id=>({id}))}]);
        }
      }
      return { columns: columns.map(({ id }) => ({ id })), changed: missing.length > 0,
        persistedOptionsVerified: true };
    }
    for (const column of columns) {
      this.assertIdentifier(column.id, "Column ID");
      this.assertCreationColumnFields(column);
    }
    const result = await this.client.createColumns(documentId, tableId, columns);
    return projectCreatedItems(result, "columns", columns.length, "string");
  }


  /** Reconcile typed columns after their owning table exists; preserve all prior IDs. */
  async ensureColumns(
    documentIdOrUrl:string, tableId:string, columns:GristColumnSpec[],
    {preview=false}:{preview?:boolean}={}
  ):Promise<unknown>{
    const documentId=await this.accessPolicy.assertDocumentAllowed(documentIdOrUrl);
    this.assertIdentifier(tableId,"Table ID");
    this.assertSchemaCount(columns.length);
    this.assertUniqueStrings(columns.map(c=>c.id),"Column IDs");
    const allowed=/^(?:Any|Text|Numeric|Int|Bool|Date|DateTime:(?:UTC|Europe\/Paris)|Attachments|Choice|ChoiceList|(?:Ref|RefList):[A-Za-z][A-Za-z0-9_]*)$/;
    for(const column of columns) {
      this.assertIdentifier(column.id,"Column ID");
      const fields=column.fields;
      const formula = typeof fields?.formula === "string" &&
        fields.formula.length <= 4096 && fields.formula.trim().length > 0 &&
        !fields.formula.includes("\0");
      const trigger = fields?.isFormula === false && isTriggerColumnType(fields.type);
      const formulaMode = fields?.isFormula === true || trigger;
      const dependency = fields?.recalculateOnColumnId;
      const explicitPolicy = fields?.recalculation;
      const triggerWithDependency = trigger && typeof dependency === "string" &&
        /^[A-Za-z][A-Za-z0-9_]{0,99}$/.test(dependency) && dependency !== column.id;
      const triggerWithPolicy = trigger && PUBLIC_FORMULA_COLUMN_ID.test(column.id) &&
        isTriggerRecalculation(explicitPolicy) && !explicitPolicy.dependencyColumnIds.includes(column.id);
      const formulaKeys = triggerWithDependency
        ? ["type", "isFormula", "formula", "recalculateOnColumnId"] : triggerWithPolicy
          ? ["type", "isFormula", "formula", "recalculation"] : ["type", "isFormula", "formula"];
      const keys=fields?Object.keys(fields):[];
      if(!fields||typeof fields.type!=="string"||!allowed.test(fields.type)||
        !(keys.length===1&&keys[0]==="type"||
          (keys.length===2&&keys.includes("type")&&fields.isFormula===false)||
          (keys.length === formulaKeys.length && formula && formulaMode &&
            keys.every(key => formulaKeys.includes(key))))) {
        throw new Error("Column seeds require a supported type and explicit formula intent with a valid trigger policy.");
      }
    }
    const read=()=>this.client.listColumns(documentId,tableId,{hidden:true});
    const before=typedColumnSeedSnapshot(await read());
    const nativeColumns = columns.map(column => {
      const fields = column.fields!;
      if (fields.isFormula !== false || fields.formula === undefined) return column;
      const { recalculateOnColumnId, recalculation, ...nativeFields } = fields;
      if (isTriggerRecalculation(recalculation)) {
        return {...column,fields:{...nativeFields,...resolveTriggerRecalculation(recalculation,before)}};
      }
      // Preserve the established singular alias, including its legacy ID syntax.
      const dependency = typeof recalculateOnColumnId === "string"
        ? before.get(recalculateOnColumnId) : undefined;
      if (recalculateOnColumnId !== undefined && !dependency) {
        throw new Error("Trigger dependency must be an existing column on the same table.");
      }
      return {...column,fields:{...nativeFields,recalcWhen:0,
        recalcDeps:dependency?["L",dependency.ref]:null}};
    });
    const missing=nativeColumns.filter(column=>{
      const stored=before.get(column.id);
      if(stored&&!columnMatchesSeed(stored,column.fields!))
        throw new Error("Existing column seed conflicts with the requested type or formula.");
      return !stored;
    });
    if(missing.length&&!isDeepStrictEqual(before,typedColumnSeedSnapshot(await read()))) {
      throw new Error("Native column metadata changed before creation; reconcile first.");
    }
    if(preview)return {documentId,tableId,preview:true,
      existingColumnIds:nativeColumns.filter(c=>!missing.includes(c)).map(c=>c.id),
      pendingColumnIds:missing.map(c=>c.id)};
    if(!missing.length)return {tableId,columns:columns.map(c=>({id:c.id,created:false})),
      changed:false,persistedSchemaVerified:true};
    let acknowledged = false;
    try {
      const created=projectCreatedItems(
        await this.client.createColumns(documentId, tableId, missing.map(column => {
          const fields = column.fields!;
          if (fields.isFormula !== false || fields.formula === undefined) return column;
          const {recalcDeps,...rest} = fields;
          // Native AddVisibleColumn passes lists to docmodel.insert as row batches.
          // A scalar JSON array of positive IDs is decoded by Grist's RefList converter.
          return {...column,fields:{...rest,...(Array.isArray(recalcDeps)
            ? {recalcDeps:JSON.stringify(recalcDeps.slice(1))} : {})}};
        })),
        "columns",missing.length,"string"
      ) as {columns:{id:string}[];resultNormalizationIncomplete?:boolean};
      if(created.resultNormalizationIncomplete||
         created.columns.some((c,i)=>c.id!==missing[i]?.id)) {
        throw new Error("Native column creation returned incomplete or changed stable IDs.");
      }
      acknowledged = true;
      const after=typedColumnSeedSnapshot(await read());
      for(const [id,saved] of before){
        if(!isDeepStrictEqual(after.get(id),saved))
          throw new Error("Prior native column identity or type changed.");
      }
      for(const column of nativeColumns){
        if(!columnMatchesSeed(after.get(column.id),column.fields!)) {
          throw new Error("New native column type/formula seed could not be verified.");
        }
      }
      const ids=new Set(missing.map(c=>c.id));
      return {tableId,columns:columns.map(c=>({id:c.id,created:ids.has(c.id)})),
        changed:true,persistedSchemaVerified:true};
    }catch(error){
      throw new SchemaWriteVerificationError("ensure_columns", acknowledged ? "APPLIED" : "UNCERTAIN",
        "Native column creation could not be verified.", error);
    }
  }

  async updateColumns(
    documentIdOrUrl: string,
    tableId: string,
    columns: GristColumnUpdate[], options:{preview?:boolean}={}
  ): Promise<unknown> {
    const documentId = await this.accessPolicy.assertDocumentAllowed(documentIdOrUrl);
    this.assertIdentifier(tableId, "Table ID");
    this.assertSchemaCount(columns.length);
    this.assertUniqueStrings(columns.map((column) => column.id), "Column IDs");
    for (const column of columns) this.assertIdentifier(column.id, "Column ID");
    const targetColumnIds = columns.map((column) => column.id);
    if(options.preview===true&&[tableId,...targetColumnIds].some(id=>!PUBLIC_FORMULA_COLUMN_ID.test(id)))
      throw new Error("Schema preview requires public table and column IDs.");
    const read = () => this.client.listColumns(documentId, tableId, { hidden: true });

    if (hasReferenceDisplayUpdates(columns)) {
      const readPlan = async () => resolveReferenceDisplayMutation(
        await this.client.listTables(documentId, { expandColumns: true }), tableId, columns
      );
      const plan = await readPlan();
      if (!isDeepStrictEqual(plan, await readPlan()))
        throw new Error("Native relation display identities changed before mutation; reconcile first.");
      if(options.preview===true)return {documentId,tableId,preview:true,targetColumnIds,pendingNativeDispatch:true};
      await this.client.applyUserActions(documentId, plan.actions);
      try {
        const [afterTables, afterColumns] = await Promise.all([
          this.client.listTables(documentId, { expandColumns: true }),
          this.client.listColumns(documentId, tableId, { hidden: true })
        ]);
        verifyReferenceDisplayMutation(
          afterTables,
          afterColumns,
          tableId,
          plan.plans,
          plan.targetColumnRefs
        );
        const columnIds = await resultingSchemaIds(
          "update_columns",
          "columns",
          plan.targetColumnRefs,
          async () => afterColumns
        );
        return {
          tableId,
          targetColumnIds,
          updatedColumns: targetColumnIds.map((targetColumnId, index) => ({
            targetColumnId,
            columnId: columnIds[index]!,
            ...(typeof columns[index]!.fields.visibleColumnId === "string"
              ? { visibleColumnId: columns[index]!.fields.visibleColumnId }
              : {})
          })),
          updated: true
        };
      } catch (error) {
        if (error instanceof SchemaWriteVerificationError) throw error;
        throw new SchemaWriteVerificationError(
          "update_columns", "APPLIED",
          "Updated relation display metadata could not be verified."
        );
      }
    }

    const { refs } = await freshSchemaTargets("columns", targetColumnIds, read);
    if(options.preview===true)return {documentId,tableId,preview:true,targetColumnIds,pendingNativeDispatch:true};
    await this.client.updateColumns(documentId, tableId, columns);
    const columnIds = await resultingSchemaIds("update_columns", "columns", refs, read);
    return {
      tableId,
      targetColumnIds,
      updatedColumns: targetColumnIds.map((targetColumnId, index) => ({ targetColumnId, columnId: columnIds[index]! })),
      updated: true
    };
  }

  async renameColumn(
    documentIdOrUrl: string,
    tableId: string,
    oldColumnId: string,
    newColumnId: string,
    options:{preview?:boolean}={}
  ): Promise<unknown> {
    const documentId = await this.accessPolicy.assertDocumentAllowed(documentIdOrUrl);
    this.assertIdentifier(tableId, "Table ID");
    this.assertIdentifier(oldColumnId, "Old column ID");
    this.assertIdentifier(newColumnId, "New column ID");
    if (oldColumnId === newColumnId) {
      throw new Error("New column ID must differ from the current column ID.");
    }
    if(options.preview===true&&!PUBLIC_FORMULA_COLUMN_ID.test(oldColumnId))
      throw new Error("Schema preview requires a public source column ID.");
    const read=()=>this.client.listColumns(documentId,tableId,{hidden:true});
    const {before,refs:[targetRef]}=await freshSchemaTargets("columns",[oldColumnId],read);
    if(options.preview===true)return {documentId,tableId,preview:true,oldColumnId,
      requestedNewColumnId:newColumnId,pendingRename:true};
    const response = await this.client.applyUserActions(documentId, [
      ["RenameColumn", tableId, oldColumnId, newColumnId]
    ]);
    const root = jsonRecord(response);
    const retValues = root && Array.isArray(root.retValues) ? root.retValues : undefined;
    const actualColumnId =
      retValues?.length === 1 &&
      typeof retValues[0] === "string" &&
      retValues[0].length > 0
        ? retValues[0]
        : undefined;
    if (!actualColumnId) {
      throw new SchemaWriteVerificationError(
        "rename_column", "APPLIED",
        "Grist RenameColumn did not return the resulting stable column ID."
      );
    }
    try {
      const after=schemaIdentities(await read(),"columns");
      if(actualColumnId===oldColumnId||after.byRef.get(targetRef!)!==actualColumnId||
          after.byId.has(oldColumnId)||
          [...before.byRef].some(([ref,id])=>ref!==targetRef&&after.byRef.get(ref)!==id)) {
        throw new Error("Native rename identity mismatch.");
      }
    } catch {
      throw new SchemaWriteVerificationError("rename_column","APPLIED",
        "The acknowledged native column rename identity could not be verified.");
    }
    return {
      tableId,
      oldColumnId,
      newColumnId: actualColumnId,
      renamed: true,
      persistedIdentityVerified: true
    };
  }

  async deleteColumns(
    documentIdOrUrl: string,
    tableId: string,
    columnIds: string[],
    options:{preview?:boolean}={}
  ): Promise<unknown> {
    const documentId = await this.accessPolicy.assertDocumentAllowed(documentIdOrUrl);
    this.assertIdentifier(tableId, "Table ID");
    this.assertSchemaCount(columnIds.length);
    this.assertUniqueStrings(columnIds, "Column IDs");
    for (const columnId of columnIds) this.assertIdentifier(columnId, "Column ID");
    if(options.preview===true&&columnIds.some(id=>!PUBLIC_FORMULA_COLUMN_ID.test(id)))
      throw new Error("Schema preview requires public source column IDs.");

    const read = async () => ({
      tables: await this.readDeletionIdentities(documentId, "tables"),
      columns: await this.readDeletionIdentities(documentId, "columns")
    });
    let before = await read();
    const tableRef = [...before.tables].find(([, value]) => value.name === tableId)?.[0];
    if (tableRef === undefined) throw new Error("Native table identity is unavailable.");
    const targetRefs = new Map<string, number>();
    for (const id of columnIds) {
      const ref = [...before.columns].find(([, value]) =>
        value.parentRef === tableRef && value.name === id)?.[0];
      if (ref === undefined) throw new Error("Native column identity is unavailable.");
      targetRefs.set(id, ref);
    }
    const assertFresh=async()=>{
      if(!isDeepStrictEqual(before,await read()))
        throw new Error("Native schema identities changed before column deletion; reconcile first.");
    };
    if(options.preview===true){
      await assertFresh();
      return {documentId,tableId,preview:true,pendingDeletionColumnIds:[...columnIds]};
    }
    const verified: string[] = [];
    await this.executeBatches(
      "deleteColumns",
      columnIds.map((columnId) => [columnId]),
      async (batch) => {
        const id = batch[0]!;
        const ref = targetRefs.get(id)!;
        const identity = before.columns.get(ref);
        if (before.tables.get(tableRef)?.name !== tableId ||
            identity?.parentRef !== tableRef || identity.name !== id) {
          throw new Error("Native schema identities changed before column deletion; reconcile first.");
        }
        await assertFresh();
        await this.client.deleteColumn(documentId, tableId, id);
        try {
          const after = await read();
          if (after.tables.get(tableRef)?.name !== tableId ||
              [...verified, id].some(columnId => after.columns.has(targetRefs.get(columnId)!) ||
                [...after.columns.values()].some(value => value.parentRef === tableRef &&
                  value.name === columnId))) {
            throw new Error("Native column deletion identity mismatch.");
          }
          before = after;
          verified.push(id);
        } catch {
          throw new SchemaWriteVerificationError("deleteColumns", "APPLIED",
            "The acknowledged native column deletion identity could not be verified.");
        }
        return { columnIds: [id] };
      }
    );
    return { tableId, columnIds, deleted: true, persistedIdentityVerified: true };
  }

  async queryRecords(
    documentIdOrUrl: string,
    tableId: string,
    options: QueryRecordsOptions = {}
  ): Promise<unknown> {
    const documentId = await this.accessPolicy.assertDocumentAllowed(documentIdOrUrl);
    const requestedLimit = options.limit ?? this.defaultReadLimit();
    this.assertReadLimit(requestedLimit);

    const columns=options.columnIds;
    if(columns!==undefined&&(!Array.isArray(columns)||columns.length>32||
      Array.from(columns).some(id=>typeof id!=="string"||!PUBLIC_FORMULA_COLUMN_ID.test(id))||
      new Set(columns).size!==columns.length||options.hidden===true))
      throw Error("Record projection requires 0–32 distinct public column IDs and no hidden columns.");
    const response=await this.client.queryRecords(documentId, tableId, {
      ...(options.filter ? { filter: options.filter } : {}),
      ...(options.sort ? { sort: options.sort } : {}),
      limit: requestedLimit,
      ...(columns!==undefined ? {hidden:false} : options.hidden !== undefined ? { hidden: options.hidden } : {}),
      ...(options.cellFormat ? { cellFormat: options.cellFormat } : {})
    });
    if(columns===undefined)return response;
    const records=jsonRecord(response)?.records;
    if(!Array.isArray(records)||records.length>requestedLimit)
      throw Error("Native record projection response is incomplete or malformed.");
    const seen=new Set<number>();
    const projected=Array.from(records,raw=>{
      const row=jsonRecord(raw),id=row?.id,fields=jsonRecord(row?.fields);
      if(typeof id!=="number"||!Number.isSafeInteger(id)||id<1||seen.has(id)||!fields)
        throw Error("Native record projection response is incomplete or malformed.");
      seen.add(id);
      // Preserve exact native cell values and absence; never fill missing cells.
      return {id,fields:Object.fromEntries(columns.filter(key=>Object.hasOwn(fields,key))
        .map(key=>[key,fields[key]]))};
    });
    return {records:projected,projection:{columnIds:columns,limit:requestedLimit,
      limitReached:projected.length===requestedLimit}};
  }

  async createRecords(
    documentIdOrUrl: string,
    tableId: string,
    records: NewGristRecord[]
  ): Promise<unknown> {
    const documentId = await this.accessPolicy.assertDocumentAllowed(documentIdOrUrl);
    this.assertWriteCount(records.length);
    return this.executeBatches(
      "createRecords",
      chunk(records, this.options.writeBatchRecords),
      async (batch) => {
        const result = await this.client.createRecords(documentId, tableId, batch);
        return projectCreatedItems(result, "records", batch.length, "positiveInteger");
      }
    );
  }

  /** Internal bounded policy observation. Native Owner alone does not establish
   * complete row visibility under custom ACLs or shares. No metadata leaves Gia. */
  async hasUnrestrictedBootstrapPolicy(documentIdOrUrl:string):Promise<boolean> {
    try {
      const policy=await Promise.all(["_grist_ACLResources","_grist_ACLRules","_grist_Shares"].map(
        table=>this.queryRecords(documentIdOrUrl,table,{limit:2,hidden:true})));
      return bootstrapPolicyUnrestricted(policy[0],policy[1],policy[2]);
    } catch { return false; }
  }

  /** Fixed create-only route, called after Owner and stable schema preflight.
   * Do not change the legacy POST batch semantics for nonqualified plans. */
  async createMissingKeyedRecords(
    documentIdOrUrl:string,tableId:string,keyColumnId:SeedKey,records:NewGristRecord[]
  ):Promise<unknown> {
    if(!this.nativeLookupQualified)throw Error("Native lookup is not qualified for this deployment.");
    const documentId=await this.accessPolicy.assertDocumentAllowed(documentIdOrUrl);
    this.assertWriteCount(records.length);
    if(!PUBLIC_FORMULA_COLUMN_ID.test(tableId)||records.length>this.options.writeBatchRecords||
      !createOnlyRecordsSupported(keyColumnId,records))
      throw Error("Invalid or oversized native create-only plan.");
    return this.client.createMissingKeyedRecords(documentId,tableId,keyColumnId,records);
  }

  /** Closed native data-only bundle for validated differential record plans.
   * Group identical changed-field sets so ordinary homogeneous plans retain
   * the native BulkUpdateRecord semantics of REST PATCH. */
  async updateReconciledRecords(
    documentIdOrUrl: string, tableId: string, records: UpdateGristRecord[]
  ): Promise<unknown> {
    const documentId = await this.accessPolicy.assertDocumentAllowed(documentIdOrUrl);
    this.assertWriteCount(records.length);
    this.assertRecordIds(records.map(row=>row.id));
    if(!PUBLIC_FORMULA_COLUMN_ID.test(tableId)||records.length>16||
      records.length>this.options.writeBatchRecords)
      throw Error("Invalid or oversized native reconciliation bundle.");
    const groups = new Map<string,{keys:string[];rows:UpdateGristRecord[]}>();
    for(const row of records){
      const keys=Object.keys(row.fields).sort();
      if(!Number.isSafeInteger(row.id)||keys.length<1||keys.length>32||
        keys.some(key=>!PUBLIC_FORMULA_COLUMN_ID.test(key)))
        throw Error("Invalid native reconciliation target.");
      const key=JSON.stringify(keys);
      const group=groups.get(key)??{keys,rows:[]};
      group.rows.push(row);
      groups.set(key,group);
    }
    const actions=[...groups.values()].map(({keys,rows})=>[
      "BulkUpdateRecord",tableId,rows.map(row=>row.id),
      Object.fromEntries(keys.map(key=>[key,rows.map(row=>row.fields[key])]))
    ]);
    return this.executeBatches("updateRecords",[records],async()=>{
      const response=jsonRecord(await this.client.applyUserActions(documentId,actions));
      if(!Array.isArray(response?.retValues)||response.retValues.length!==actions.length||
        response.retValues.some(value=>value!==null))
        throw new GristTransportError("Native reconciliation bundle acknowledgement is incomplete.","UNCERTAIN");
      return {recordIds:records.map(row=>row.id)};
    });
  }

  async updateRecords(
    documentIdOrUrl: string,
    tableId: string,
    records: UpdateGristRecord[]
  ): Promise<unknown> {
    const documentId = await this.accessPolicy.assertDocumentAllowed(documentIdOrUrl);
    this.assertWriteCount(records.length);
    await this.executeBatches(
      "updateRecords",
      chunk(records, this.options.writeBatchRecords),
      async (batch) => {
        await this.client.updateRecords(documentId, tableId, batch);
        return { recordIds: batch.map((record) => record.id) };
      }
    );
    return {
      tableId,
      recordIds: records.map((record) => record.id),
      updated: true
    };
  }

  /** One bounded no-add native bundle. Group only identical guard and patch
   * shapes, then correlate each native slot to its original requested row. */
  async updateConditionallyReconciledRecords(documentIdOrUrl:string,tableId:string,
    records:{id:number;expected:Record<string,unknown>;fields:Record<string,unknown>}[]):Promise<number[]> {
    if(!this.nativeLookupQualified)throw Error("Native lookup is not qualified for this deployment.");
    const documentId=await this.accessPolicy.assertDocumentAllowed(documentIdOrUrl);
    this.assertWriteCount(records.length);
    if(!PUBLIC_FORMULA_COLUMN_ID.test(tableId)||records.length<1||records.length>16||
      records.length>this.options.writeBatchRecords||
      new Set(records.map(row=>row.id)).size!==records.length||
      new Set(records.flatMap(row=>Object.keys(row.expected))).size>MAX_RECONCILIATION_COLUMNS)
      throw Error("Invalid or oversized native conditional record update.");
    const groups=new Map<string,typeof records>();
    for(const {id,expected,fields} of records){
      if(!Number.isSafeInteger(id)||id<1||!nativeMatchSupported(expected,{...expected,...fields})||
        Object.keys(fields).length===0||Object.entries(fields).some(([key,value])=>
          !Object.hasOwn(expected,key)||isDeepStrictEqual(expected[key],value)))
        throw Error("Invalid native conditional record update.");
      const key=JSON.stringify([Object.keys(expected).sort(),Object.keys(fields).sort()]);
      const group=groups.get(key)??[];
      group.push({id,expected,fields});
      groups.set(key,group);
    }
    const batches=[...groups.values()];
    const actions=batches.map(rows=>[
      "BulkAddOrUpdateRecord",tableId,
      {id:rows.map(row=>row.id),...Object.fromEntries(Object.keys(rows[0]!.expected).map(key=>
        [key,rows.map(row=>nativeLookupValue(row.expected[key]))]))},
      Object.fromEntries(Object.keys(rows[0]!.fields).map(key=>[key,rows.map(row=>nativeLookupValue(row.fields[key]))])),
      {add:false,update:true,on_many:"none"}
    ]);
    const response=jsonRecord(await this.client.applyUserActions(documentId,actions));
    const values=response?.retValues;
    const invalid=()=>new GristTransportError("Native conditional update acknowledgement is incomplete.","UNCERTAIN");
    if(!Array.isArray(values)||values.length!==batches.length)throw invalid();
    const matched=new Set<number>();
    for(const [index,rows] of batches.entries()){
      const ack=jsonRecord(values[index]),slots=ack?.recordIds;
      if(!Array.isArray(slots)||slots.length!==rows.length||!isDeepStrictEqual(ack?.addRecordIds,[])||
        !rows.every((row,i)=>isDeepStrictEqual(slots[i],[row.id])||isDeepStrictEqual(slots[i],[]))||
        !isDeepStrictEqual(ack?.updateRecordIds,slots.filter(slot=>slot.length===1)))throw invalid();
      rows.forEach((row,i)=>{if(slots[i].length===1)matched.add(row.id);});
    }
    return records.filter(row=>matched.has(row.id)).map(row=>row.id);
  }

  /** One fixed native delete request; null is the native acknowledgement,
   * not proof that any row existed or is now absent. */
  async deleteReconciledRecords(documentIdOrUrl:string,tableId:string,recordIds:number[]):Promise<void> {
    const documentId=await this.accessPolicy.assertDocumentAllowed(documentIdOrUrl);
    this.assertWriteCount(recordIds.length);
    if(!PUBLIC_FORMULA_COLUMN_ID.test(tableId)||recordIds.length>16||
      recordIds.length>this.options.writeBatchRecords||
      recordIds.some(id=>!Number.isSafeInteger(id)||id<1)||new Set(recordIds).size!==recordIds.length)
      throw Error("Invalid or oversized native record deletion.");
    await this.executeBatches("deleteRecords",[recordIds],async()=>{
      if(await this.client.deleteRecords(documentId,tableId,recordIds,true)!==null)
        throw new GristTransportError("Native deletion acknowledgement is incomplete.","UNCERTAIN");
      return {recordIds:[...recordIds]};
    });
  }

  async deleteRecords(
    documentIdOrUrl: string,
    tableId: string,
    recordIds: number[]
  ): Promise<unknown> {
    const documentId = await this.accessPolicy.assertDocumentAllowed(documentIdOrUrl);
    this.assertRecordIds(recordIds);
    this.assertWriteCount(recordIds.length);
    await this.executeBatches(
      "deleteRecords",
      chunk(recordIds, this.options.writeBatchRecords),
      async (batch) => {
        await this.client.deleteRecords(documentId, tableId, batch);
        return { recordIds: [...batch] };
      }
    );
    return { tableId, recordIds, deleted: true };
  }

  private async executeBatches<T>(
    operation: string,
    batches: T[][],
    execute: (batch: T[]) => Promise<unknown>
  ): Promise<unknown> {
    const results: unknown[] = [];
    let completedItems = 0;

    for (let index = 0; index < batches.length; index += 1) {
      const batch = batches[index]!;
      try {
        results.push(await execute(batch));
        completedItems += batch.length;
      } catch (error) {
        const remainingBatches = batches.length - index - 1;
        const remainingItems = countRemainingItems(batches, index);
        if (error instanceof SchemaWriteVerificationError && error.effectState === "APPLIED") {
          // A native acknowledgement followed by failed verification is neither
          // an uncertain dispatch nor an unattempted/failed native batch.
          throw new SchemaWriteVerificationError(operation, "APPLIED",
            "The acknowledged native batch could not be verified.", undefined, undefined, {
              completedBatches: index, completedItems, confirmedEffects: [...results],
              acknowledgedBatch: index + 1, acknowledgedItems: batch.length,
              remainingBatches, remainingItems
            });
        }
        if (isUncertainGristEffect(error)) {
          throw new UncertainWriteError(
            operation,
            index,
            completedItems,
            index + 1,
            batch.length,
            remainingBatches,
            remainingItems,
            [...results],
            error
          );
        }
        if (index === 0) throw error;
        throw new PartialBatchError(
          operation,
          index,
          completedItems,
          index + 1,
          error,
          [...results],
          batch.length,
          remainingBatches,
          remainingItems
        );
      }
    }

    return batchedResult(results);
  }

  private defaultReadLimit(): number {
    if (this.options.maxReadRecords === 0) return 50;
    return Math.min(50, this.options.maxReadRecords);
  }

  private assertReadLimit(limit: number): void {
    if (!Number.isInteger(limit) || limit < 1) {
      throw new Error("Read limit must be a positive integer.");
    }
    if (this.options.maxReadRecords > 0 && limit > this.options.maxReadRecords) {
      throw new Error(
        `Read limit ${limit} exceeds configured maximum ${this.options.maxReadRecords}.`
      );
    }
  }

  private assertWriteCount(count: number): void {
    if (count < 1) {
      throw new Error("At least one record is required.");
    }
    if (this.options.maxWriteRecords > 0 && count > this.options.maxWriteRecords) {
      throw new Error(
        `Write count ${count} exceeds configured maximum ${this.options.maxWriteRecords}.`
      );
    }
  }

  private assertSchemaCount(count: number): void {
    if (count < 1) {
      throw new Error("At least one schema item is required.");
    }
    if (this.options.maxSchemaItems > 0 && count > this.options.maxSchemaItems) {
      throw new Error(
        `Schema item count ${count} exceeds configured maximum ${this.options.maxSchemaItems}.`
      );
    }
  }

  private assertWorkspaceId(workspaceId: number): void {
    if (!Number.isInteger(workspaceId) || workspaceId < 1) {
      throw new Error("Workspace ID must be a positive integer.");
    }
  }

  private normalizeDocumentName(value: string): string {
    const name = value.trim();
    if (!name) throw new Error("Document name must not be empty.");
    if (name.length > 200) {
      throw new Error("Document name must not exceed 200 characters.");
    }
    return name;
  }

  private assertIdentifier(value: string, label: string): void {
    if (!value.trim()) throw new Error(`${label} must not be empty.`);
  }

  private assertUniqueStrings(values: string[], label: string): void {
    if (new Set(values).size !== values.length) {
      throw new Error(`${label} must be unique.`);
    }
  }

  private assertRecordIds(recordIds: number[]): void {
    if (recordIds.some((id) => !Number.isInteger(id) || id < 1)) {
      throw new Error("Record IDs must be positive integers.");
    }
    if (new Set(recordIds).size !== recordIds.length) {
      throw new Error("Record IDs must be unique.");
    }
  }
}
