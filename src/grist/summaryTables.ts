import { PUBLIC_FORMULA_COLUMN_ID } from "./columnFormulaReplacement.js";
import { classifyNativeReferenceMembership, referencePairRecordIds, type ReferenceRowPair } from "./referenceRelation.js";
import { selectNativeRows } from "./nativeCalculation.js";

type JsonRecord = Record<string, unknown>;

export const MAX_SUMMARY_GROUP_BY_COLUMNS = 20;
const MAX_SUMMARY_METADATA_TABLES = 5000;
const MAX_SUMMARY_METADATA_COLUMNS = 5000;

export interface SummaryCreationPlan {
  sourceTableId: string;
  sourceTableRef: number;
  groupByColumnIds: string[];
  groupByColumnRefs: number[];
}

export interface VerifiedSummaryCreation {
  sourceTableId: string;
  summaryTableId: string;
  groupByColumnIds: string[];
}

function record(value: unknown): JsonRecord | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as JsonRecord)
    : null;
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function positiveInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value > 0
    ? value
    : undefined;
}

function tables(tableResponse: unknown): JsonRecord[] {
  const root = record(tableResponse);
  if (!root || !Array.isArray(root.tables)) {
    throw new Error("Grist table metadata is unavailable; refusing summary construction.");
  }
  if (root.tables.length > MAX_SUMMARY_METADATA_TABLES) {
    throw new Error(
      `Grist exposes more than ${MAX_SUMMARY_METADATA_TABLES} tables; refusing ambiguous summary construction.`
    );
  }
  const result = root.tables.map(record);
  if (result.some((table) => table === null)) {
    throw new Error("Grist table metadata is malformed; refusing summary construction.");
  }
  return result as JsonRecord[];
}

function tableRef(table: JsonRecord): number | undefined {
  return positiveInteger(record(table.fields)?.tableRef);
}

function tableId(table: JsonRecord): string | undefined {
  return text(table.id);
}

function findTableById(source: JsonRecord[], id: string): JsonRecord | undefined {
  return source.find((table) => tableId(table) === id);
}

function findTableByRef(source: JsonRecord[], ref: number): JsonRecord | undefined {
  return source.find((table) => tableRef(table) === ref);
}

function columnMaps(table: JsonRecord): {
  byId: Map<string, number>;
  byRef: Map<number, string>;
} {
  if (!Array.isArray(table.columns)) {
    throw new Error("Expanded Grist column metadata is required for summary construction.");
  }
  if (table.columns.length > MAX_SUMMARY_METADATA_COLUMNS) {
    throw new Error(
      `Grist table exposes more than ${MAX_SUMMARY_METADATA_COLUMNS} columns; refusing ambiguous summary construction.`
    );
  }

  const byId = new Map<string, number>();
  const byRef = new Map<number, string>();
  for (const value of table.columns) {
    const column = record(value);
    const id = text(column?.id);
    const ref = positiveInteger(record(column?.fields)?.colRef);
    if (!id || !ref || byId.has(id) || byRef.has(ref)) {
      throw new Error("Grist column metadata is incomplete or ambiguous; refusing summary construction.");
    }
    byId.set(id, ref);
    byRef.set(ref, id);
  }
  return { byId, byRef };
}

export function resolveSummaryCreationPlan(
  tableResponse: unknown,
  sourceTableId: string,
  requestedGroupByColumnIds: readonly string[]
): SummaryCreationPlan {
  if (requestedGroupByColumnIds.length > MAX_SUMMARY_GROUP_BY_COLUMNS) {
    throw new Error(
      `Native summaries support at most ${MAX_SUMMARY_GROUP_BY_COLUMNS} group-by columns per widget.`
    );
  }

  const sourceTables = tables(tableResponse);
  const source = findTableById(sourceTables, sourceTableId);
  if (!source) {
    throw new Error(`Grist table "${sourceTableId}" does not exist.`);
  }
  const fields = record(source.fields);
  const sourceTableRef = tableRef(source);
  if (!fields || !sourceTableRef) {
    throw new Error(
      `Grist table "${sourceTableId}" lacks a stable internal table reference.`
    );
  }
  if (positiveInteger(fields.summarySourceTable)) {
    throw new Error(
      `Grist table "${sourceTableId}" is already a generated summary table; summarize its source table instead.`
    );
  }

  const { byId } = columnMaps(source);
  const seen = new Set<string>();
  const groupByColumnIds: string[] = [];
  const groupByColumnRefs: number[] = [];
  for (const value of requestedGroupByColumnIds) {
    const columnId = value.trim();
    if (!columnId) throw new Error("Summary group-by column ID must not be empty.");
    if (seen.has(columnId)) {
      throw new Error(`Summary group-by column "${columnId}" is duplicated.`);
    }
    seen.add(columnId);
    const ref = byId.get(columnId);
    if (!ref) {
      throw new Error(
        `Column "${columnId}" does not exist on source table "${sourceTableId}".`
      );
    }
    groupByColumnIds.push(columnId);
    groupByColumnRefs.push(ref);
  }

  return {
    sourceTableId,
    sourceTableRef,
    groupByColumnIds,
    groupByColumnRefs
  };
}

export function verifySummaryCreation(
  tableResponse: unknown,
  plan: SummaryCreationPlan,
  summaryTableRef: number
): VerifiedSummaryCreation {
  const sourceTables = tables(tableResponse);
  const source = findTableByRef(sourceTables, plan.sourceTableRef);
  const summary = findTableByRef(sourceTables, summaryTableRef);
  if (!source || tableId(source) !== plan.sourceTableId) {
    throw new Error("The native summary source table could not be verified after creation.");
  }
  if (!summary || summaryTableRef === plan.sourceTableRef) {
    throw new Error("Grist did not return a distinct generated summary table.");
  }

  const summaryFields = record(summary.fields);
  const summaryTableId = tableId(summary);
  if (
    !summaryFields ||
    !summaryTableId ||
    positiveInteger(summaryFields.summarySourceTable) !== plan.sourceTableRef
  ) {
    throw new Error("The generated Grist table does not point to the requested summary source.");
  }

  const actual = summaryGroupByColumns(summary, columnMaps(source).byRef);
  if (!sameGrouping(actual, plan.groupByColumnIds)) {
    throw new Error("Generated summary grouping does not match the requested columns.");
  }

  return {
    sourceTableId: plan.sourceTableId,
    summaryTableId,
    groupByColumnIds: [...plan.groupByColumnIds]
  };
}

function summaryGroupByColumns(summary: JsonRecord, sourceIds: Map<number, string>): Set<string> {
  if (!Array.isArray(summary.columns)) {
    throw new Error("Expanded generated-summary column metadata is unavailable.");
  }
  if (summary.columns.length > MAX_SUMMARY_METADATA_COLUMNS) {
    throw new Error("Generated summary column metadata exceeds the verification bound.");
  }

  const actual = new Set<string>();
  for (const value of summary.columns) {
    const column = record(value);
    const sourceColRef = positiveInteger(record(column?.fields)?.summarySourceCol);
    if (!sourceColRef) continue;
    const sourceColumnId = sourceIds.get(sourceColRef);
    if (!sourceColumnId || actual.has(sourceColumnId)) {
      throw new Error("Generated summary group-by metadata is incomplete or ambiguous.");
    }
    actual.add(sourceColumnId);
  }

  return actual;
}

function sameGrouping(actual: Set<string>, expected: readonly string[]): boolean {
  return actual.size === expected.length && expected.every(columnId => actual.has(columnId));
}

/** Native expanded tables omit hidden columns, which may still be summary keys. */
export function withNativeSummaryColumns(tableResponse: unknown, columnResponse: unknown, limit: number): unknown {
  const rows = record(columnResponse)?.records;
  if (!Array.isArray(rows) || rows.length >= limit) {
    throw new Error("Complete native summary column metadata is required.");
  }
  const refs = new Set<number>();
  const byTable = new Map<number, JsonRecord[]>();
  for (const value of rows) {
    const row = record(value);
    const fields = record(row?.fields);
    const parentId = positiveInteger(fields?.parentId);
    const colRef = positiveInteger(row?.id);
    const colId = text(fields?.colId);
    const group = fields?.summarySourceCol;
    if (!parentId || !colRef || !colId || refs.has(colRef) ||
        (group !== 0 && !positiveInteger(group))) {
      throw new Error("Native summary column metadata is incomplete or ambiguous.");
    }
    refs.add(colRef);
    const columns = byTable.get(parentId) ?? [];
    columns.push({ id: colId, fields: { colRef, summarySourceCol: group } });
    byTable.set(parentId, columns);
  }
  return { tables: tables(tableResponse).map(table => {
    const ref = tableRef(table);
    const columns = ref === undefined ? undefined : byTable.get(ref);
    if (!columns || [...columnMaps(table).byRef].some(([id, name]) =>
      !columns.some(column => column.id === name && record(column.fields)?.colRef === id))) {
      throw new Error("Native summary metadata disagrees with the visible schema.");
    }
    return { ...table, columns };
  }) };
}

export function findSummaryTableRef(tableResponse: unknown, plan: SummaryCreationPlan): number | undefined {
  const sourceTables = tables(tableResponse);
  const source = findTableByRef(sourceTables, plan.sourceTableRef);
  if (!source || tableId(source) !== plan.sourceTableId) {
    throw new Error("Native summary source table could not be verified.");
  }
  const sourceIds = columnMaps(source).byRef;
  const matching = sourceTables.filter(table =>
    positiveInteger(record(table.fields)?.summarySourceTable) === plan.sourceTableRef &&
    sameGrouping(summaryGroupByColumns(table, sourceIds), plan.groupByColumnIds));
  if (matching.length === 0) return undefined;
  const ref = tableRef(matching[0]!);
  if (!ref || matching.length !== 1 || sourceTables.filter(table => tableRef(table) === ref).length !== 1) {
    throw new Error("Native summary table identity is ambiguous or incomplete.");
  }
  return ref;
}

/** Observe a native summary's identity and complete public grouping independently of membership. */
export function readNativeSummaryGroup(visible:unknown, complete:unknown, summaryTableId:string) {
  const all=tables(visible), full=tables(complete);
  const unsupported={status:"unsupported" as const};
  const incomplete={status:"incomplete" as const};
  if(new Set(all.map(tableId)).size!==all.length||new Set(all.map(tableRef)).size!==all.length||
      all.some(t=>!tableId(t)||!tableRef(t))) return incomplete;
  const summary=findTableById(all,summaryTableId);
  const sourceRef=positiveInteger(record(summary?.fields)?.summarySourceTable);
  if(!summary||!sourceRef||!PUBLIC_FORMULA_COLUMN_ID.test(summaryTableId))return unsupported;
  const source=findTableByRef(all,sourceRef), sourceId=source&&tableId(source);
  if(!source||!sourceId||sourceId===summaryTableId||!PUBLIC_FORMULA_COLUMN_ID.test(sourceId)||
      record(source.fields)?.summarySourceTable!==0)return incomplete;
  const fullSource=findTableById(full,sourceId),fullSummary=findTableById(full,summaryTableId);
  if(!fullSource||!fullSummary||tableRef(fullSource)!==sourceRef||tableRef(fullSummary)!==tableRef(summary))return incomplete;
  const sourceIds=columnMaps(source).byId;
  const grouping=[...summaryGroupByColumns(fullSummary,columnMaps(fullSource).byRef)].sort();
  if(grouping.length>MAX_SUMMARY_GROUP_BY_COLUMNS||
      grouping.some(id=>!PUBLIC_FORMULA_COLUMN_ID.test(id)||!sourceIds.has(id)))return incomplete;
  // The canonical native group formula, not a same-named arbitrary calculation.
  const group=Array.isArray(summary.columns)?summary.columns.map(record).find(c=>c?.id==="group"):undefined;
  const fields=record(group?.fields);
  const fullGroup=Array.isArray(fullSummary.columns)?fullSummary.columns.map(record).find(c=>c?.id==="group"):undefined;
  const fullFields=record(fullGroup?.fields);
  const groupRef=columnMaps(summary).byId.get("group");
  const nativeGroupSupported=!!groupRef&&fullFields?.colRef===groupRef&&fullFields?.summarySourceCol===0&&
    fields?.isFormula===true&&fields.type==="RefList:"+sourceId&&fields.formula==="table.getSummarySourceGroup(rec)";
  return {status:"observed" as const,sourceTableId:sourceId,groupByColumnIds:grouping,nativeGroupSupported};
}

/** Observe only explicit pairs whose source row is returned to the current credential. */
export function classifySummaryMembership(source:unknown,summary:unknown,sourceTableId:string,
    pairs:readonly ReferenceRowPair[],limit:number){
  const {sourceIds,targetIds}=referencePairRecordIds(pairs,limit);
  const a=selectNativeRows(source,sourceIds),b=selectNativeRows(summary,targetIds);
  if(!a||!b)return undefined;
  return pairs.map(({sourceRecordId,targetRecordId})=>({sourceRecordId,targetRecordId,
    membership:!a.has(sourceRecordId)?"not_returned":!a.get(sourceRecordId)?"unknown":
      classifyNativeReferenceMembership(b,targetRecordId,"group","RefList",sourceTableId,sourceRecordId)}));
}

/** Cheap visible candidate probe before requesting complete native provenance. */
export function hasSummaryDrillDownCandidate(visible:unknown,gridTableRefs:readonly number[]):boolean {
  const refs=new Set(gridTableRefs);
  const seen=new Set<number>();
  for(const table of tables(visible)){
    const ref=tableRef(table),source=positiveInteger(record(table.fields)?.summarySourceTable);
    if(ref===undefined||source===undefined||ref===source||!refs.has(ref))continue;
    if(refs.has(source)||seen.has(source))return true;
    seen.add(source);
  }
  return false;
}

/** Verified grouping inventory, linear in the number of summaries, not all possible pairs. */
export type SummaryDrillDownGroups=ReadonlyMap<number,{sourceTableRef:number;groupByColumnIds:readonly string[]}>;

export function canSummaryDrillDown(groups:SummaryDrillDownGroups|undefined,sourceRef:number,targetRef:number):boolean {
  const source=groups?.get(sourceRef);
  if(!source||sourceRef===targetRef)return false;
  if(source.sourceTableRef===targetRef)return true;
  const target=groups?.get(targetRef);
  return !!target&&source.sourceTableRef===target.sourceTableRef&&
    source.groupByColumnIds.length<target.groupByColumnIds.length&&
    source.groupByColumnIds.every(id=>target.groupByColumnIds.includes(id));
}

/** Native main-node link: reuse the proven summary identity, then require
 * exact visible keys on both sides, including native list flattening,
 * with the original native refs.
 * The native client, not Gia, evaluates selection.
 */
export function summaryDrillDownGroups(visible:unknown,complete:unknown):SummaryDrillDownGroups {
  const all=tables(visible);
  if(new Set(all.map(tableId)).size!==all.length||new Set(all.map(tableRef)).size!==all.length||
      all.some(table=>!tableId(table)||!tableRef(table))) throw Error("Native summary identity ambiguous.");
  const groups=new Map<number,{sourceTableRef:number;groupByColumnIds:readonly string[]}>();
  // Grist flattens ChoiceList -> Choice and RefList:T -> Ref:T for group keys.
  // Never infer a referenced table from a matching label or an opaque type.
  const keyType=(type:unknown):string|undefined=>{
    if(typeof type!=="string")return undefined;
    if(/^(?:Text|Choice|Int|Numeric|Bool|Date)$/.test(type)||/^DateTime:[^:]+$/.test(type))return type;
    if(type==="ChoiceList")return "Choice";
    const targetId=/^Ref(?:List)?:(.+)$/.exec(type)?.[1];
    if(!targetId||!PUBLIC_FORMULA_COLUMN_ID.test(targetId))return undefined;
    const target=findTableById(all,targetId);
    return target&&record(target.fields)?.summarySourceTable===0?"Ref:"+targetId:undefined;
  };
  for(const summary of all){
    if(!positiveInteger(record(summary.fields)?.summarySourceTable))continue;
    try{
      const group=readNativeSummaryGroup(visible,complete,tableId(summary)!);
      if(group.status!=="observed"||!group.groupByColumnIds.length)continue;
      const source=findTableById(all,group.sourceTableId)!;
      const sourceRefs=columnMaps(source).byId, summaryRefs=columnMaps(summary).byId;
      const fullSummary=findTableById(tables(complete),tableId(summary)!)!;
      columnMaps(fullSummary);
      const nativeKeys=(fullSummary.columns as JsonRecord[]).filter(col=>positiveInteger(record(col.fields)?.summarySourceCol));
      if(group.groupByColumnIds.every(id=>{
        const a=record((source.columns as JsonRecord[]).find(col=>col.id===id)?.fields);
        const b=record((summary.columns as JsonRecord[]).find(col=>col.id===id)?.fields);
        const expectedType=keyType(a?.type);
        return expectedType!==undefined&&expectedType===b?.type&&b?.summarySourceCol===sourceRefs.get(id)&&
          nativeKeys.some(col=>col.id===id&&record(col.fields)?.colRef===summaryRefs.get(id)&&
            record(col.fields)?.summarySourceCol===sourceRefs.get(id));
      }))groups.set(tableRef(summary)!,{sourceTableRef:tableRef(source)!,groupByColumnIds:group.groupByColumnIds});
    }catch{
      // An unsupported group does not hide independently proven neighbors.
    }
  }
  return groups;
}
