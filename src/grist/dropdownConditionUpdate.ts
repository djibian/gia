import { isDeepStrictEqual } from "node:util";
import { nativeDropdownConditionState } from "./formInspection.js";
import { resolveExistingDropdownCondition, type DropdownConditionInput } from "./configuredColumns.js";
import { readFormColumnOptions } from "./formOptions.js";

type JsonRecord = Record<string, unknown>;
export type NativeDropdownCondition = { text: string; parsed: string };

type ExpandedColumn = { id: string; fields: JsonRecord };
type ExpandedTable = { id: string; fields: JsonRecord; columns: ExpandedColumn[] };

/** Compile and read options from the same native expanded schema. Keep the
 * visible native metadata, except for the one option field we intend to write,
 * internal for stale-state detection and preservation checks. */
export function readDropdownConditionSnapshot(
  metadata: unknown, tableId: string, columnId: string,
  condition: DropdownConditionInput | null, limit: number, expected?:DropdownConditionInput|null
): { options: JsonRecord; condition: NativeDropdownCondition | null; schema: ExpandedTable[];
  expected?:NativeDropdownCondition|null } {
  // The compiler verifies the bounded expanded table/column identities,
  // the source and target reference type, and all requested operands.
  const resolved = resolveExistingDropdownCondition(metadata, tableId, columnId, condition);
  const tables = (metadata as { tables: ExpandedTable[] }).tables;
  const source = tables.find(table => table.id === tableId)!;
  const options = readFormColumnOptions(source, columnId, limit);
  const schema = tables.map(table => table.id !== tableId ? table : {
    ...table,
    columns: table.columns.map(column => {
      if (column.id !== columnId) return column;
      const { widgetOptions: _targetedOptions, ...fields } = column.fields;
      return { ...column, fields };
    })
  });
  return { options, condition: resolved, schema,
    ...(expected===undefined?{}:{expected:resolveExistingDropdownCondition(metadata,tableId,columnId,expected)}) };
}

/** One-column read-modify-write plan; unknown option keys remain untouched. */
export function planDropdownConditionUpdate(
  before: JsonRecord, condition: NativeDropdownCondition | null
): { options: JsonRecord; widgetOptions: string; changed: boolean } {
  if (Object.hasOwn(before, "dropdownCondition") &&
      nativeDropdownConditionState(before.dropdownCondition) !== "protected") {
    throw new Error("Existing native dropdown condition is malformed; refusing overwrite.");
  }
  const options = { ...before };
  if (condition === null) delete options.dropdownCondition;
  else options.dropdownCondition = condition;
  const widgetOptions = JSON.stringify(options);
  if (widgetOptions.length > 16_384) {
    throw new Error("Updated dropdown options exceed the native read bound.");
  }
  return { options, widgetOptions, changed: !isDeepStrictEqual(before, options) };
}

/** Exact expected-or-desired comparison using the existing native option plan. */
export function planGuardedDropdownCondition(before:JsonRecord,condition:NativeDropdownCondition|null,
  expected?:NativeDropdownCondition|null){
  const desired=planDropdownConditionUpdate(before,condition);
  if(expected!==undefined){
    const observed=planDropdownConditionUpdate(before,expected);
    if(desired.changed&&observed.changed)
      throw new Error("Native dropdown differs from expected and desired conditions; reconcile first.");
  }
  return desired;
}
