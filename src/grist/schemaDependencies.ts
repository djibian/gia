import { PUBLIC_FORMULA_COLUMN_ID as publicId, RECALC_MODES, nativeTriggerDependencyRefs } from "./columnFormulaReplacement.js";
import { readVisibleSchema, readReferenceRelation } from "./referenceRelation.js";
import { extractReferences } from "./formulaInspector.js";
import { readNativeSummaryGroup, withNativeSummaryColumns } from "./summaryTables.js";
import { columnWidgetOptions, projectColumnDropdownCondition, resolveDropdownFieldIdentity } from "./publicMetadata.js";

const MAX_RESULTS = 100;
type ColumnIdentity = { tableId: string; columnId: string };
type Domain<T> = { references: T[]; incomplete: boolean; truncated: boolean };
export function domain<T>(): Domain<T> { return { references: [], incomplete: false, truncated: false }; }
export function append<T>(result: Domain<T>, value: T): void {
  if (result.references.length === MAX_RESULTS) result.truncated = true;
  else result.references.push(value);
}
function nativeRef(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

// Literal redaction is intentional; any other unknown/redacted node prevents
// a complete negative operand observation.
function incompletePredicate(node: unknown): boolean {
  if (!Array.isArray(node)) return true;
  if (node[0] === "Const" || node[0] === "Name") return false;
  if (node[0] === "Unknown" || node[0] === "Redacted") return true;
  if (node[0] === "Attr") return incompletePredicate(node[1]) || typeof node[2] !== "string";
  return node.slice(1).some(incompletePredicate);
}

export type DropdownOperandEvidence = {
  role: "rec" | "choice";
  textAstAgreement: "canonical_match" | "canonical_mismatch" | "opaque" | "malformed";
};

export function dropdownOperandDomain<T extends ColumnIdentity>() {
  return {...domain<T & DropdownOperandEvidence>(),basis:"persisted_ast" as const};
}

export function publicSchemaColumnIds(tables: ReturnType<typeof readVisibleSchema>) {
  return new Map(tables.filter(table=>publicId.test(table.id)).map(table=>
    [table.id,new Set(table.columns.filter(column=>publicId.test(column.id)).map(column=>column.id))]));
}

/** Shared reverse projection for common and independent field-local options. */
export function appendDropdownOperands<T extends ColumnIdentity>(
  result: Domain<T & DropdownOperandEvidence>, ids: ReadonlyMap<string,ReadonlySet<string>>,
  owner: T, type: unknown, widgetOptions: unknown, tableId: string, columnId: string
) {
  if (typeof type !== "string" || !type) { result.incomplete = true; return; }
  if (!/^(?:Ref|RefList):/.test(type)) return;
  if (widgetOptions === undefined) { result.incomplete = true; return; }
  const observed = projectColumnDropdownCondition(columnWidgetOptions(widgetOptions),type,
    (base,field)=>resolveDropdownFieldIdentity(ids,owner.tableId,type,base,field));
  if (!observed) return;
  if (!publicId.test(owner.tableId) || !publicId.test(owner.columnId)) {
    result.incomplete = true; return;
  }
  const agreement = observed.textAstAgreement;
  if (observed.status === "incomplete" || agreement !== "canonical_match" ||
      incompletePredicate(observed.nativePredicate)) result.incomplete = true;
  if (!agreement) return;
  for (const ref of observed.nativeDependencies?.references ?? []) {
    if (ref.tableId === tableId && ref.columnId === columnId)
      append(result,{...owner,role:ref.role,textAstAgreement:agreement});
  }
}

function incomingDropdownOperands(tables: ReturnType<typeof readVisibleSchema>,
  tableId: string, columnId: string) {
  const result = dropdownOperandDomain<ColumnIdentity>();
  const ids = publicSchemaColumnIds(tables);
  for (const table of tables) for (const column of [...table.columns].sort((a,b)=>a.id.localeCompare(b.id))) {
    appendDropdownOperands(result,ids,{tableId:table.id,columnId:column.id},
      column.fields.type,column.fields.widgetOptions,tableId,columnId);
  }
  return result;
}

type FormulaUsage = ColumnIdentity & {
  formulaKind: "calculated" | "trigger";
} & ({role:"same_table"} | {role:"one_hop";viaColumnId:string});

/** Lexical hints only. Reuse the forward tokenizer without typo suggestions or
 * evaluating arbitrary Python. Budget counts UTF-16 code units, not bytes. */
function incomingFormulaReferences(tables: ReturnType<typeof readVisibleSchema>,
  tableId: string, columnId: string) {
  const result = {...domain<FormulaUsage>(),basis:"advisory_lexical" as const,
    completeNativeDependencies:false as const};
  const ordinary = tables.filter(table=>table.fields.summarySourceTable === 0);
  if (tables.some(table=>table.fields.summarySourceTable !== 0 &&
      !nativeRef(table.fields.summarySourceTable))) result.incomplete = true;
  const ids = new Map(ordinary.filter(table=>publicId.test(table.id)).map(table=>[
    table.id,new Map(table.columns.filter(column=>publicId.test(column.id)).map(column=>[column.id,column.fields]))
  ]));
  let remaining = 1_000_000;
  for (const table of ordinary) for (const column of [...table.columns].sort((a,b)=>a.id.localeCompare(b.id))) {
    const {formula,isFormula} = column.fields;
    if (typeof formula !== "string" || typeof isFormula !== "boolean") {
      result.incomplete = true; continue;
    }
    if (formula.length === 0) continue;
    if (formula.length > 4096) {
      result.incomplete = true; result.truncated = true; continue;
    }
    if (formula.includes("\0") || !publicId.test(table.id) || !publicId.test(column.id)) {
      result.incomplete = true; continue;
    }
    if (!formula.trim()) continue;
    if (formula.length > remaining) {
      result.incomplete = true; result.truncated = true; return result;
    }
    remaining -= formula.length;
    const extracted = extractReferences(formula);
    if (extracted.truncated || extracted.dereferencesTruncated) {
      result.incomplete = true; result.truncated = true;
    }
    const ownerColumns = ids.get(table.id);
    const owner = {tableId:table.id,columnId:column.id,
      formulaKind:isFormula ? "calculated" as const : "trigger" as const};
    for (const reference of extracted.references) {
      if (!ownerColumns?.has(reference)) { result.incomplete = true; continue; }
      if (table.id === tableId && reference === columnId)
        append(result,{...owner,role:"same_table"});
    }
    for (const {sourceReference,member} of extracted.dereferences) {
      const type = ownerColumns?.get(sourceReference)?.type;
      if (typeof type !== "string" || !type) { result.incomplete = true; continue; }
      const target = /^(?:Ref|RefList):(.+)$/.exec(type)?.[1];
      if (!target || member === "id") continue;
      if (!ids.get(target)?.has(member)) { result.incomplete = true; continue; }
      if (target === tableId && member === columnId)
        append(result,{...owner,role:"one_hop",viaColumnId:sourceReference});
    }
  }
  return result;
}

/** Incoming persisted references and advisory hints, not a dependency engine or deletion prediction.
 * The visible schema is validated once; private summary metadata is only used
 * through the existing native grouping projector. No raw fields or refs escape. */
export function inspectColumnDependencies(
  visible: unknown, nativeColumns: unknown, limit: number, tableId: string, columnId: string
) {
  if (!publicId.test(tableId) || !publicId.test(columnId)) throw Error("Public stable IDs required.");
  const tables = readVisibleSchema(visible);
  const target = tables.find(t => t.id === tableId);
  const column = target?.columns.find(c => c.id === columnId);
  if (!target || target.fields.summarySourceTable !== 0 || !column)
    throw Error("Dependency target must be an existing visible ordinary column.");
  const targetRef = column.fields.colRef;
  const display = domain<ColumnIdentity>();
  const reciprocal = domain<ColumnIdentity>();
  const recalculation = domain<ColumnIdentity>();
  const grouping = domain<{ tableId: string }>();
  const sorted = [...tables].sort((a,b) => a.id.localeCompare(b.id));
  const known = new Set(target.columns.map(c => c.fields.colRef as number));
  let incomingReciprocalCount = 0;
  for (const table of sorted) {
    for (const candidate of [...table.columns].sort((a,b) => a.id.localeCompare(b.id))) {
      const fields = candidate.fields;
      const referenceToTarget = fields.type === "Ref:" + tableId || fields.type === "RefList:" + tableId;
      if (fields.reverseCol === targetRef) incomingReciprocalCount++;
      else if (referenceToTarget && fields.reverseCol !== 0 && !nativeRef(fields.reverseCol))
        reciprocal.incomplete = true;
      if (fields.visibleCol === targetRef) {
        if (referenceToTarget && publicId.test(table.id) && publicId.test(candidate.id))
          append(display, {tableId:table.id,columnId:candidate.id});
        else display.incomplete = true;
      } else if (referenceToTarget && fields.visibleCol !== 0 && !known.has(fields.visibleCol as number))
        display.incomplete = true;
      else if (typeof fields.type !== "string" || !fields.type) display.incomplete = true;
    }
  }
  if (column.fields.reverseCol !== 0 &&
      (typeof column.fields.type === "string" && /^(?:Ref|RefList):/.test(column.fields.type))) {
    const relation = readReferenceRelation(visible, tableId, columnId);
    if (relation.status === "paired") append(reciprocal, {tableId:relation.targetTableId,columnId:relation.reverseColumnId});
    else reciprocal.incomplete = true;
  } else if (column.fields.reverseCol !== 0 && column.fields.reverseCol !== undefined) {
    reciprocal.incomplete = true;
  }
  // One supported mutual pair has exactly one observed incoming reverseCol.
  // An extra or one-sided pointer is not a second proven reciprocal relation.
  if (incomingReciprocalCount !== reciprocal.references.length) reciprocal.incomplete = true;
  const publicRefs = new Set(target.columns.filter(c => publicId.test(c.id)).map(c => c.fields.colRef as number));
  for (const candidate of [...target.columns].sort((a,b) => a.id.localeCompare(b.id))) {
    const fields = candidate.fields;
    if (typeof fields.isFormula !== "boolean" || typeof fields.formula !== "string") {
      recalculation.incomplete = true; continue;
    }
    if (fields.isFormula || !fields.formula.trim()) continue;
    const refs = nativeTriggerDependencyRefs(fields.recalcDeps, publicRefs);
    const mode = typeof fields.recalcWhen === "number" && Number.isInteger(fields.recalcWhen)
      ? RECALC_MODES[fields.recalcWhen] : undefined;
    if (!refs || !mode || (mode !== "default" && refs.length > 0)) {
      recalculation.incomplete = true; continue;
    }
    if (refs.includes(targetRef as number)) {
      if (publicId.test(candidate.id)) append(recalculation, {tableId,columnId:candidate.id});
      else recalculation.incomplete = true;
    }
  }
  // Summary grouping requires native hidden-column provenance, never guessed
  // from summary table names or a formula. Preserve independent domains if unavailable.
  const summaries = sorted.filter(t => t.fields.summarySourceTable === target.fields.tableRef);
  if (sorted.some(t => t.fields.summarySourceTable !== 0 && !nativeRef(t.fields.summarySourceTable)))
    grouping.incomplete = true;
  if (summaries.length) {
    let complete: unknown;
    try { complete = withNativeSummaryColumns(visible,nativeColumns,limit); }
    catch { grouping.incomplete = true; }
    if (complete !== undefined) for (const summary of summaries) {
      try {
        const observed = readNativeSummaryGroup(visible,complete,summary.id);
        if (observed.status !== "observed") grouping.incomplete = true;
        else if (observed.groupByColumnIds.includes(columnId)) append(grouping,{tableId:summary.id});
      } catch { grouping.incomplete = true; }
    }
  }
  return {
    scope:"observed_native_direct_references" as const, atomicSnapshot:false,
    completeDependencyGraph:false, mutationImpactQualified:false,
    referenceDisplay:display, reciprocalReference:reciprocal,
    triggerRecalculation:recalculation, summaryGrouping:grouping,
    dropdownPredicate:incomingDropdownOperands(sorted,tableId,columnId),
    formulaLexical:incomingFormulaReferences(sorted,tableId,columnId)
  };
}
