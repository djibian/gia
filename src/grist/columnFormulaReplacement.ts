import { isDeepStrictEqual } from "node:util";
import { FormulaInspector } from "./formulaInspector.js";

type Json = Record<string, unknown>;
type Column = { ref: number; fields: Json };
export type ColumnFormulaKind = "calculated" | "trigger";

// Native RecalcWhen enum, Grist app/common/gristTypes.ts.
export const RECALC_MODES = ["default", "never", "manual_updates"] as const;
const TRIGGER_COLUMN_TYPES = ["Any", "Text", "Choice", "ChoiceList", "Numeric", "Int", "Bool", "Date",
  "DateTime:UTC", "DateTime:Europe/Paris"];
export function isTriggerColumnType(type: unknown): boolean {
  return typeof type === "string" && (TRIGGER_COLUMN_TYPES.includes(type) ||
    /^(?:Ref|RefList):[A-Za-z][A-Za-z0-9_]*$/.test(type));
}
export type TriggerRecalculation = {
  mode: typeof RECALC_MODES[number];
  dependencyColumnIds: readonly string[];
};

function recalcMode(value: unknown): TriggerRecalculation["mode"] | undefined {
  return typeof value === "number" && Number.isInteger(value) ? RECALC_MODES[value] : undefined;
}

export function nativeTriggerDependencyRefs(raw: unknown, known: ReadonlySet<number>): number[] | undefined {
  const refs = raw === null ? [] : Array.isArray(raw) && raw[0] === "L" ? raw.slice(1) : undefined;
  if (!refs || refs.length > 100 || new Set(refs).size !== refs.length) return undefined;
  return refs.every(ref => typeof ref === "number" && known.has(ref)) ? refs : undefined;
}

function dependencyRefs(raw: unknown, columns: ReadonlyMap<string, Column>): number[] | undefined {
  return nativeTriggerDependencyRefs(raw, new Set([...columns.values()].map(column => column.ref)));
}

function object(value: unknown): Json | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Json : null;
}

/** Read a complete, unambiguous native column snapshot; never publish metadata. */
function snapshot(raw: unknown, limit: number): Map<string, Column> {
  const rows = object(raw)?.columns;
  if (!Array.isArray(rows) || !Number.isInteger(limit) || limit < 2 ||
      rows.length >= limit || rows.length > 5000) {
    throw new Error("Native formula column snapshot is incomplete.");
  }
  const columns = new Map<string, Column>();
  const refs = new Set<number>();
  for (const row of rows) {
    const entry = object(row), fields = object(entry?.fields);
    const id = entry?.id, ref = fields?.colRef;
    if (typeof id !== "string" || !id || !fields ||
        typeof ref !== "number" || !Number.isSafeInteger(ref) || ref < 1 ||
        columns.has(id) || refs.has(ref)) {
      throw new Error("Native formula column identities are ambiguous.");
    }
    columns.set(id, { ref, fields: { ...fields } });
    refs.add(ref);
  }
  return columns;
}

function target(
  columns: ReadonlyMap<string, Column>, columnId: string, kind: ColumnFormulaKind
): Column {
  const found = columns.get(columnId);
  if (!found || typeof found.fields.formula !== "string" ||
      typeof found.fields.type !== "string" || !found.fields.type) {
    throw new Error("Target must be a verified existing native formula column.");
  }
  if (kind === "calculated" && found.fields.isFormula === true) return found;
  if (kind === "trigger" && found.fields.isFormula === false &&
      isTriggerColumnType(found.fields.type) && found.fields.formula.trim() &&
      recalcMode(found.fields.recalcWhen) !== undefined &&
      dependencyRefs(found.fields.recalcDeps, columns) !== undefined) return found;
  throw new Error("Target formula kind or native trigger metadata is outside the supported subset.");
}

/** The same public policy is used by creation and differential replacement. */
export function isTriggerRecalculation(raw: unknown): raw is TriggerRecalculation {
  const policy = object(raw);
  if (!policy || Object.keys(policy).length !== 2 ||
      typeof policy.mode !== "string" || !(RECALC_MODES as readonly string[]).includes(policy.mode) ||
      !Array.isArray(policy.dependencyColumnIds) || policy.dependencyColumnIds.length > 100 ||
      new Set(policy.dependencyColumnIds).size !== policy.dependencyColumnIds.length ||
      (policy.mode !== "default" && policy.dependencyColumnIds.length !== 0)) return false;
  return policy.dependencyColumnIds.every(id => typeof id === "string" && PUBLIC_FORMULA_COLUMN_ID.test(id));
}

export function resolveTriggerRecalculation(
  policy: TriggerRecalculation, columns: ReadonlyMap<string, {ref:number}>
): {recalcWhen:number; recalcDeps: ("L"|number)[]|null} {
  if (!isTriggerRecalculation(policy)) throw new Error("Provide an explicit supported trigger recalculation policy.");
  const refs = policy.dependencyColumnIds.map(id => {
    const column = columns.get(id);
    if (!column) throw new Error("Trigger dependencies must be stable public same-table column IDs.");
    return column.ref;
  });
  return {recalcWhen:RECALC_MODES.indexOf(policy.mode),recalcDeps:refs.length?["L",...refs]:null};
}

export type FormulaExpectation = {
  formula:string;
  recalculation?:TriggerRecalculation | undefined;
};
export type FormulaReplacement = {
  columnId: string; formula: string;
  formulaKind?: ColumnFormulaKind | undefined;
  recalculation?: TriggerRecalculation | undefined;
  expected?:FormulaExpectation | undefined;
};

/** A policy is one logical guard; never mix the mode and dependencies of
 * expected and desired policies. Normalize only the native empty list. */
function matchesPolicy(column:Column, columns:ReadonlyMap<string,Column>,
  policy:ReturnType<typeof resolveTriggerRecalculation>):boolean {
  return column.fields.recalcWhen===policy.recalcWhen &&
    isDeepStrictEqual(dependencyRefs(column.fields.recalcDeps,columns),policy.recalcDeps?.slice(1)??[]);
}

/** Plan the complete explicit set against one native snapshot. */
export function planColumnFormulaReplacements(raw: unknown, replacements: readonly FormulaReplacement[], limit: number) {
  if (!Array.isArray(replacements) || replacements.length < 1 || replacements.length > 8 ||
      new Set(replacements.map(entry=>entry.columnId)).size !== replacements.length) {
    throw new Error("Provide one to eight distinct formula targets.");
  }
  const before = snapshot(raw, limit);
  return replacements.map(({columnId, formula, formulaKind:kind = "calculated", recalculation, expected}: FormulaReplacement) => {
    if (!columnId || typeof formula !== "string" || !formula.trim() ||
        formula.length > 4096 || formula.includes("\0")) {
      throw new Error("Replacement requires an existing column and bounded nonempty formula.");
    }
    const previous = target(before, columnId, kind);
    const desired: Json = { formula };
    let desiredPolicy:ReturnType<typeof resolveTriggerRecalculation>|undefined;
    if (recalculation !== undefined) {
      if (kind !== "trigger" || !PUBLIC_FORMULA_COLUMN_ID.test(columnId)) {
        throw new Error("Provide an explicit supported trigger recalculation policy.");
      }
      desiredPolicy=resolveTriggerRecalculation(recalculation,before);
      Object.assign(desired, desiredPolicy);
    }
    if(expected!==undefined) {
      const guard=object(expected);
      if(!PUBLIC_FORMULA_COLUMN_ID.test(columnId)||!guard||!Object.hasOwn(guard,"formula")||
          Object.keys(guard).some(key=>key!=="formula"&&key!=="recalculation")||
          typeof guard.formula!=="string"||guard.formula.length>4096||guard.formula.includes("\0")||
          (expected.recalculation!==undefined)!==(desiredPolicy!==undefined))
        throw Error("Guarded replacement requires public IDs and expected formula and policy matching the requested fields.");
      const expectedPolicy=expected.recalculation===undefined?undefined:
        resolveTriggerRecalculation(expected.recalculation,before);
      if(previous.fields.formula!==expected.formula&&previous.fields.formula!==formula||
          expectedPolicy&&desiredPolicy&&!matchesPolicy(previous,before,expectedPolicy)&&
          !matchesPolicy(previous,before,desiredPolicy))
        throw Error("Native formula reconciliation conflict; no update dispatched.");
    }
    const fields = Object.fromEntries(Object.entries(desired)
      .filter(([key, value]) => !isDeepStrictEqual(previous.fields[key], value)));
    return {id:columnId, fields};
  });
}

/** Confirm all selected formula changes and preserve every other native column field. */
export function verifyColumnFormulaReplacements(
  beforeRaw: unknown, afterRaw: unknown, replacements: readonly FormulaReplacement[], limit: number
): void {
  const planned = new Map(planColumnFormulaReplacements(beforeRaw, replacements, limit)
    .map(({id,fields})=>[id,fields] as const));
  const before = snapshot(beforeRaw, limit), after = snapshot(afterRaw, limit);
  for (const {columnId,formulaKind="calculated"} of replacements) target(after,columnId,formulaKind);
  if (before.size !== after.size) throw new Error("Native column set changed.");
  for (const [id, previous] of before) {
    const current = after.get(id);
    if (!current || current.ref !== previous.ref ||
        !isDeepStrictEqual(current.fields, { ...previous.fields, ...planned.get(id) })) {
      throw new Error("Native formula replacement did not preserve unrelated schema.");
    }
  }
}

export const PUBLIC_FORMULA_COLUMN_ID = /^(?!_grist_|gristHelper_|manualSort$|id$)[A-Za-z_][A-Za-z0-9_]{0,127}$/;

function inspectRecalculation(column: Column, columns: ReadonlyMap<string, Column>) {
  const mode = recalcMode(column.fields.recalcWhen);
  const refs = dependencyRefs(column.fields.recalcDeps, columns);
  if (!mode || !refs) {
    return { status: "incomplete" as const, ...(mode ? {mode} : {}) };
  }
  const ids = new Map([...columns].filter(([id]) => PUBLIC_FORMULA_COLUMN_ID.test(id))
    .map(([id, value]) => [value.ref, id] as const));
  const dependencies = refs.map(ref => ids.get(ref));
  if (dependencies.some(id => id === undefined)) return {status: "incomplete" as const, mode};
  return {status: "observed" as const, mode, dependencyColumnIds: dependencies};
}

/** Observe explicit ordinary columns from one complete snapshot; lexical hints are advisory. */
export function inspectColumnFormulas(raw: unknown, columnIds: readonly string[], limit: number, includeDependencies = false) {
  if (!Array.isArray(columnIds) || columnIds.length < 1 || columnIds.length > 8 ||
      new Set(columnIds).size !== columnIds.length ||
      columnIds.some(id => typeof id !== "string" || !PUBLIC_FORMULA_COLUMN_ID.test(id))) {
    throw new Error("Provide one to eight distinct public formula column IDs.");
  }
  const columns = snapshot(raw, limit);
  const visible = [...columns].filter(([id]) => PUBLIC_FORMULA_COLUMN_ID.test(id));
  const schema = visible.flatMap(([id, column]) => typeof column.fields.type === "string" && column.fields.type
    ? [{id, type: column.fields.type}] : []);
  return columnIds.map((columnId: string) => {
    const target = columns.get(columnId);
    if (!target) throw new Error("Target column is not present in the visible native schema.");
    return {columnId, observation: inspectFormulaColumn(target, columns, includeDependencies,
      schema, schema.length === visible.length)};
  });
}

function inspectFormulaColumn(target: Column, columns: ReadonlyMap<string, Column>,
  includeDependencies: boolean, schema: {id:string;type:string}[], completeSchema: boolean) {
  const {isFormula, formula, type} = target.fields;
  if (typeof isFormula !== "boolean" || typeof formula !== "string" ||
      typeof type !== "string" || !type) return {status: "incomplete" as const, formulaKind: "unknown" as const};
  const formulaKind = isFormula ? "calculated" as const : formula.trim() ? "trigger" as const : "data" as const;
  const recalculation = formulaKind === "trigger" ? inspectRecalculation(target, columns) : undefined;
  const context = {formulaKind, ...(recalculation ? {recalculation} : {})};
  if (formula.length > 4096 || formula.includes("\0")) return {...context, status: "protected" as const};
  const analysis = includeDependencies && formulaKind !== "data" && formula.trim()
    ? completeSchema
      ? {dependencyAnalysis: new FormulaInspector().inspect(formula, schema)}
      : {dependencyAnalysisIncomplete: true as const}
    : {};
  return {...context, status: "observed" as const, formula, ...analysis};
}
