import { isDeepStrictEqual } from "node:util";
import { FormulaInspector } from "./formulaInspector.js";

type Json = Record<string, unknown>;
type Column = { ref: number; fields: Json };
export type ColumnFormulaKind = "calculated" | "trigger";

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
      ["Text", "Choice"].includes(found.fields.type) && found.fields.formula.trim() &&
      found.fields.recalcWhen === 0) {
    const deps = found.fields.recalcDeps;
    // Match the already supported DEFAULT insert/one-dependency trigger subset.
    // The private dependency must resolve to another column on this table.
    if (deps === null || (Array.isArray(deps) && deps.length === 2 &&
        deps[0] === "L" && deps[1] !== found.ref &&
        [...columns.values()].some(column => column.ref === deps[1]))) return found;
  }
  throw new Error("Target formula kind or native trigger metadata is outside the supported subset.");
}

/** A formula is ordinary Grist Python, never an ACL expression or raw UserAction. */
export function planColumnFormulaReplacement(
  raw: unknown, columnId: string, formula: string, limit: number,
  kind: ColumnFormulaKind = "calculated"
): { changed: boolean } {
  if (!columnId || typeof formula !== "string" || !formula.trim() ||
      formula.length > 4096 || /[\u0000]/.test(formula)) {
    throw new Error("Replacement requires an existing column and bounded nonempty formula.");
  }
  const before = snapshot(raw, limit);
  return { changed: target(before, columnId, kind).fields.formula !== formula };
}

/** Confirm the requested formula and preserve every other native column field. */
export function verifyColumnFormulaReplacement(
  beforeRaw: unknown, afterRaw: unknown, columnId: string,
  formula: string, limit: number, kind: ColumnFormulaKind = "calculated"
): void {
  const before = snapshot(beforeRaw, limit), after = snapshot(afterRaw, limit);
  target(before, columnId, kind);
  target(after, columnId, kind);
  if (before.size !== after.size) throw new Error("Native column set changed.");
  for (const [id, previous] of before) {
    const current = after.get(id);
    if (!current || current.ref !== previous.ref ||
        !isDeepStrictEqual(current.fields, id === columnId
          ? { ...previous.fields, formula } : previous.fields)) {
      throw new Error("Native formula replacement did not preserve unrelated schema.");
    }
  }
}

export const PUBLIC_FORMULA_COLUMN_ID = /^(?!_grist_|gristHelper_|manualSort$|id$)[A-Za-z_][A-Za-z0-9_]{0,127}$/;

function inspectRecalculation(column: Column, columns: ReadonlyMap<string, Column>) {
  // Native RecalcWhen values (Grist gristTypes.ts): DEFAULT, NEVER, MANUAL_UPDATES.
  const mode = column.fields.recalcWhen === 0 ? "default" :
    column.fields.recalcWhen === 1 ? "never" :
    column.fields.recalcWhen === 2 ? "manual_updates" : undefined;
  const raw = column.fields.recalcDeps;
  const refs = raw === null ? [] : Array.isArray(raw) && raw[0] === "L" ? raw.slice(1) : undefined;
  if (!mode || !refs || new Set(refs).size !== refs.length || refs.length > 100) {
    return { status: "incomplete" as const, ...(mode ? {mode} : {}) };
  }
  const ids = new Map([...columns].filter(([id]) => PUBLIC_FORMULA_COLUMN_ID.test(id))
    .map(([id, value]) => [value.ref, id] as const));
  const dependencies = refs.map(ref => typeof ref === "number" && ref !== column.ref ? ids.get(ref) : undefined);
  if (dependencies.some(id => id === undefined)) return {status: "incomplete" as const, mode};
  return {status: "observed" as const, mode, dependencyColumnIds: dependencies};
}

/** Observe only an ordinary public column; lexical hints are not a native dependency graph. */
export function inspectColumnFormula(raw: unknown, columnId: string, limit: number, includeDependencies = false) {
  if (!PUBLIC_FORMULA_COLUMN_ID.test(columnId)) throw new Error("Provide a public formula column ID.");
  const columns = snapshot(raw, limit);
  const target = columns.get(columnId);
  if (!target) throw new Error("Target column is not present in the visible native schema.");
  const {isFormula, formula, type} = target.fields;
  if (typeof isFormula !== "boolean" || typeof formula !== "string" ||
      typeof type !== "string" || !type) return {status: "incomplete" as const, formulaKind: "unknown" as const};
  const formulaKind = isFormula ? "calculated" as const : formula.trim() ? "trigger" as const : "data" as const;
  const recalculation = formulaKind === "trigger" ? inspectRecalculation(target, columns) : undefined;
  const context = {formulaKind, ...(recalculation ? {recalculation} : {})};
  if (formula.length > 4096 || formula.includes("\0")) return {...context, status: "protected" as const};
  const visible = [...columns].filter(([id]) => PUBLIC_FORMULA_COLUMN_ID.test(id));
  const schema = visible.flatMap(([id, column]) => typeof column.fields.type === "string" && column.fields.type
    ? [{id, type: column.fields.type}] : []);
  const analysis = includeDependencies && formulaKind !== "data" && formula.trim()
    ? schema.length === visible.length
      ? {dependencyAnalysis: new FormulaInspector().inspect(formula, schema)}
      : {dependencyAnalysisIncomplete: true as const}
    : {};
  return {...context, status: "observed" as const, formula, ...analysis};
}
