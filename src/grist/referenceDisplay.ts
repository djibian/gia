import type { GristColumnUpdate } from "./client.js";
import { readVisibleSchema } from "./referenceRelation.js";

type JsonRecord = Record<string, unknown>;

export interface ReferenceDisplayPlan {
  sourceColumnId: string;
  sourceColumnRef: number;
  sourceType: unknown;
  effectiveType: string;
  sourceTableRef: number;
  targetTableId: string;
  targetTableRef: number;
  visibleColumnId: string;
  visibleColumnRef: number;
  displayFormula: string;
}

export interface ResolvedReferenceDisplayMutation {
  actions: unknown[][];
  targetColumnRefs: number[];
  sourceTableRef: number;
  plans: ReferenceDisplayPlan[];
}

interface ParsedColumn {
  tableId: string;
  id: string;
  ref: number;
  fields: JsonRecord;
}

function record(value: unknown): JsonRecord | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as JsonRecord)
    : null;
}

function positiveInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0
    ? value
    : undefined;
}

function exactId(value: unknown, label: string): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.trim() !== value
  ) {
    throw new Error(`${label} must be an exact non-empty stable ID without surrounding whitespace.`);
  }
  return value;
}

function parsedColumns(tableResponse: unknown) {
  const byTableAndId = new Map<string, Map<string, ParsedColumn>>();
  const byRef = new Map<number, ParsedColumn>();
  const tableRefs = new Map<string, number>();
  for (const table of readVisibleSchema(tableResponse)) {
    const columns = new Map<string, ParsedColumn>();
    tableRefs.set(table.id, table.fields.tableRef as number);
    for (const column of table.columns) {
      const parsed = { tableId: table.id, id: column.id,
        ref: column.fields.colRef as number, fields: column.fields };
      columns.set(column.id, parsed);
      byRef.set(parsed.ref, parsed);
    }
    byTableAndId.set(table.id, columns);
  }
  return { byTableAndId, byRef, tableRefs };
}

function referenceTarget(type: unknown): string | undefined {
  if (typeof type !== "string") return undefined;
  const match = /^(?:Ref|RefList):(.+)$/.exec(type);
  return match?.[1];
}

function hiddenColumnsByRef(
  columnsResponse: unknown,
  tableId: string
): Map<number, ParsedColumn> {
  const root = record(columnsResponse);
  const columns = Array.isArray(root?.columns) ? root.columns : undefined;
  if (!columns || columns.length > 5000) {
    throw new Error("Hidden Grist column metadata is unavailable or excessive.");
  }
  const ids = new Set<string>();
  const byRef = new Map<number, ParsedColumn>();
  for (const rawColumn of columns) {
    const column = record(rawColumn);
    const id =
      typeof column?.id === "string" && column.id.trim()
        ? column.id
        : undefined;
    const fields = record(column?.fields);
    const ref = positiveInteger(fields?.colRef);
    if (!id || !fields || !ref || byRef.has(ref) || ids.has(id)) {
      throw new Error("Hidden Grist column metadata is incomplete or ambiguous.");
    }
    ids.add(id);
    byRef.set(ref, { tableId, id, ref, fields });
  }
  return byRef;
}

export function hasReferenceDisplayUpdates(
  updates: readonly GristColumnUpdate[]
): boolean {
  return updates.some((update) => update.fields.visibleColumnId !== undefined);
}

/**
 * Resolve semantic stable-ID relation-display requests to one native /apply
 * action bundle. This mirrors Grist's own UI behavior: visibleCol alone is not
 * enough; SetDisplayFormula must update/create the helper display column too.
 */
export function resolveReferenceDisplayMutation(
  tableResponse: unknown,
  tableId: string,
  updates: readonly GristColumnUpdate[]
): ResolvedReferenceDisplayMutation {
  const { byTableAndId, tableRefs } = parsedColumns(tableResponse);
  const sourceColumns = byTableAndId.get(tableId);
  if (!sourceColumns) {
    throw new Error(`Grist table "${tableId}" does not exist.`);
  }

  const sourceTableRef = tableRefs.get(tableId)!;
  const actions: unknown[][] = [];
  const targetColumnRefs: number[] = [];
  const plans: ReferenceDisplayPlan[] = [];
  const relabelledColumnIds = new Set(
    updates
      .filter((update) => update.fields.label !== undefined)
      .map((update) => update.id)
  );

  for (const update of updates) {
    const source = sourceColumns.get(update.id);
    if (!source) {
      throw new Error(`Grist column "${tableId}.${update.id}" does not exist.`);
    }
    targetColumnRefs.push(source.ref);

    const nativeFields = { ...update.fields };
    const rawVisibleColumnId = nativeFields.visibleColumnId;
    delete nativeFields.visibleColumnId;

    if (rawVisibleColumnId === undefined) {
      actions.push([
        "UpdateRecord",
        "_grist_Tables_column",
        source.ref,
        nativeFields
      ]);
      continue;
    }

    if (nativeFields.label !== undefined) {
      throw new Error(
        `Column "${tableId}.${update.id}" cannot change label and visibleColumnId in the same bounded update because Grist may rename the stable column ID; update the label first, then the relation display column.`
      );
    }

    const visibleColumnId = exactId(
      rawVisibleColumnId,
      `Visible column ID for "${tableId}.${update.id}"`
    );
    const effectiveType =
      nativeFields.type !== undefined ? nativeFields.type : source.fields.type;
    const targetTableId = referenceTarget(effectiveType);
    if (!targetTableId) {
      throw new Error(
        `Column "${tableId}.${update.id}" must be a Ref or RefList column before visibleColumnId can be set.`
      );
    }
    const targetColumns = byTableAndId.get(targetTableId);
    const visible = targetColumns?.get(visibleColumnId);
    if (!visible) {
      throw new Error(
        `Visible column "${targetTableId}.${visibleColumnId}" does not exist.`
      );
    }
    if (targetTableId === tableId && relabelledColumnIds.has(visible.id)) {
      throw new Error(
        `Relation display for "${tableId}.${update.id}" cannot target "${visible.id}" while that target column is relabelled in the same bounded update because Grist may rename its stable column ID; update the target label first, then set visibleColumnId.`
      );
    }

    nativeFields.visibleCol = visible.ref;
    const displayFormula = `$${source.id}.${visible.id}`;
    actions.push([
      "UpdateRecord",
      "_grist_Tables_column",
      source.ref,
      nativeFields
    ]);
    actions.push([
      "SetDisplayFormula",
      tableId,
      null,
      source.ref,
      displayFormula
    ]);
    plans.push({
      sourceColumnId: source.id,
      sourceColumnRef: source.ref,
      sourceType: source.fields.type,
      effectiveType: effectiveType as string,
      sourceTableRef,
      targetTableId,
      targetTableRef: tableRefs.get(targetTableId)!,
      visibleColumnId: visible.id,
      visibleColumnRef: visible.ref,
      displayFormula
    });
  }

  return { actions, targetColumnRefs, sourceTableRef, plans };
}

export function verifyReferenceDisplayMutation(
  tableResponse: unknown,
  sourceColumnsResponse: unknown,
  sourceTableId: string,
  plans: readonly ReferenceDisplayPlan[],
  targetColumnRefs: readonly number[] = plans.map(plan => plan.sourceColumnRef)
): void {
  if (plans.length === 0) return;
  const { byRef: expandedByRef, byTableAndId, tableRefs } = parsedColumns(tableResponse);
  const hiddenByRef = hiddenColumnsByRef(sourceColumnsResponse, sourceTableId);

  // The expanded and hidden projections must agree on every updated public
  // identity, including ordinary PATCH targets canonicalized in the bundle.
  for (const ref of targetColumnRefs) {
    const expanded = expandedByRef.get(ref);
    const hidden = hiddenByRef.get(ref);
    if (!expanded || expanded.tableId !== sourceTableId || !hidden || expanded.id !== hidden.id)
      throw new Error("Updated column identity observations disagree.");
  }

  for (const plan of plans) {
    const source = hiddenByRef.get(plan.sourceColumnRef);
    const expandedSource = expandedByRef.get(plan.sourceColumnRef);
    const visible = expandedByRef.get(plan.visibleColumnRef);
    if (tableRefs.get(sourceTableId) !== plan.sourceTableRef ||
        tableRefs.get(plan.targetTableId) !== plan.targetTableRef ||
        expandedSource?.tableId !== sourceTableId || expandedSource.id !== plan.sourceColumnId ||
        !source || source.id !== plan.sourceColumnId ||
        visible?.tableId !== plan.targetTableId || visible.id !== plan.visibleColumnId) {
      throw new Error(
        `Updated relation column "${plan.sourceColumnId}" is unavailable on re-read.`
      );
    }
    const currentTarget = referenceTarget(source.fields.type);
    if (currentTarget !== plan.targetTableId || source.fields.type !== plan.effectiveType ||
        expandedSource.fields.type !== plan.effectiveType) {
      throw new Error(
        `Updated relation column "${source.id}" no longer targets "${plan.targetTableId}".`
      );
    }
    if (positiveInteger(source.fields.visibleCol) !== plan.visibleColumnRef ||
        (Object.hasOwn(expandedSource.fields, "visibleCol") &&
          expandedSource.fields.visibleCol !== source.fields.visibleCol)) {
      throw new Error(
        `Updated relation column "${source.id}" did not persist visibleColumnId "${plan.visibleColumnId}".`
      );
    }

    const displayRef = positiveInteger(source.fields.displayCol);
    const displayColumn = displayRef
      ? hiddenByRef.get(displayRef)
      : undefined;
    const expandedHelper = displayRef ? expandedByRef.get(displayRef) : undefined;
    const namedHelper = displayColumn ? byTableAndId.get(sourceTableId)?.get(displayColumn.id) : undefined;
    if (!displayColumn || !displayColumn.id.startsWith("gristHelper_Display") ||
        displayColumn.fields.isFormula !== true || displayColumn.fields.formula !== plan.displayFormula ||
        (Object.hasOwn(expandedSource.fields, "displayCol") &&
          expandedSource.fields.displayCol !== displayRef) ||
        (namedHelper && namedHelper.ref !== displayRef) ||
        (expandedHelper && (expandedHelper.tableId !== sourceTableId || expandedHelper.id !== displayColumn.id ||
          ["formula", "isFormula"].some(key => Object.hasOwn(expandedHelper.fields, key) &&
            expandedHelper.fields[key] !== displayColumn.fields[key])))) {
      throw new Error(
        `Updated relation column "${source.id}" did not persist the expected display formula.`
      );
    }
  }
}

export function stableVisibleColumnId(
  column: { fields: JsonRecord },
  byRef: Map<number, { tableId: string; id: string }>
): string | undefined {
  const targetTableId = referenceTarget(column.fields.type);
  const visibleRef = positiveInteger(column.fields.visibleCol);
  if (!targetTableId || !visibleRef) return undefined;
  const visible = byRef.get(visibleRef);
  return visible?.tableId === targetTableId ? visible.id : undefined;
}
