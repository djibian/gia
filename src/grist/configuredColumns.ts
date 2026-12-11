import * as z from "zod/v4";
import type { GristColumnSpec } from "./client.js";
import { sameJsonValue } from "./customWidgetSettingsUpdate.js";
import { safeNativeFormText } from "./formInspection.js";
import { tableColumnMaps } from "./tableColumnMaps.js";

const identifier = z.string().max(100).regex(/^[A-Za-z][A-Za-z0-9_]*$/);
const plainText = (max: number) => z.string().min(1).max(max).refine(
  value => !/[\p{Cc}\p{Cs}]/u.test(value) && safeNativeFormText(value, max) === value,
  "Use bounded plain text without links or control characters."
);
const dropdownLeaves = [
  z.object({ kind: z.literal("choice_field_equals_literal"),
    choiceColumnId: identifier, value: plainText(120) }).strict(),
  z.object({ kind: z.literal("choice_field_equals_record_ref"),
    choiceColumnId: identifier, recordColumnId: identifier }).strict(),
  z.object({ kind: z.literal("choice_field_equals_record"),
    choiceColumnId: identifier, recordColumnId: identifier }).strict(),
  z.object({ kind: z.literal("choice_id_in_record_reflist"), recordColumnId: identifier }).strict()
] as const;
const dropdownLeafSchema = z.discriminatedUnion("kind", dropdownLeaves);
const dropdownNot = z.object({ kind: z.literal("not"), condition: dropdownLeafSchema }).strict();
const dropdownTermSchema = z.discriminatedUnion("kind", [...dropdownLeaves, dropdownNot]);
export const dropdownConditionSchema = z.discriminatedUnion("kind", [
  ...dropdownLeaves, dropdownNot,
  z.object({ kind: z.literal("all"), conditions: z.array(dropdownTermSchema).min(2).max(8) }).strict(),
  z.object({ kind: z.literal("any"), conditions: z.array(dropdownTermSchema).min(2).max(8) }).strict()
]).meta({id:"GiaDropdownCondition"});

export const configuredColumnSchema = z.object({
  id: identifier,
  fields: z.object({ type: z.string().min(1).max(104), label: z.string().optional() }).strict(),
  configuration: z.object({
    form: z.object({ question: plainText(300).optional(), required: z.boolean().optional(),
      acceptFromUrl: z.boolean().optional() }).strict().refine(value => Object.keys(value).length > 0).optional(),
    dropdownCondition: dropdownConditionSchema.optional()
  }).strict().refine(value => Object.keys(value).length > 0)
}).strict();

export type DropdownConditionInput = z.infer<typeof dropdownConditionSchema>;
type ConfiguredColumn = z.infer<typeof configuredColumnSchema>;
type Fields = Record<string, unknown>;
type Table = NonNullable<ReturnType<typeof tableColumnMaps>>;
type ReadTable = (id: string) => Table;

function attr(name: "choice" | "rec", columnId: string): unknown[] {
  return ["Attr", ["Name", name], columnId];
}

function resolveCondition(
  condition: DropdownConditionInput, type: string, table: Table, readTable: ReadTable
): { text: string; parsed: string } {
  const target = /^(?:Ref|RefList):([A-Za-z][A-Za-z0-9_]*)$/.exec(type)?.[1];
  if (!target) throw new Error("A dropdown condition requires a Ref or RefList column.");
  const choice = readTable(target);
  if (condition.kind === "not") {
    const child = resolveCondition(condition.condition, type, table, readTable);
    return { text: `not (${child.text})`, parsed: JSON.stringify(["Not", JSON.parse(child.parsed)]) };
  }
  if (condition.kind === "all" || condition.kind === "any") {
    const children = condition.conditions.map(child => resolveCondition(child, type, table, readTable));
    const all = condition.kind === "all";
    const text = children.map(child => `(${child.text})`).join(all ? " and " : " or ");
    if (text.length > 2048) throw new Error("Dropdown predicate exceeds the native text bound.");
    return { text, parsed: JSON.stringify([all ? "And" : "Or",
      ...children.map(child => JSON.parse(child.parsed))]) };
  }
  if (condition.kind === "choice_id_in_record_reflist") {
    const id = condition.recordColumnId;
    if (table.fieldsById.get(id)?.type !== `RefList:${target}`) {
      throw new Error("The record column must be a RefList targeting the dropdown table.");
    }
    return { text: `choice.id in $${id}`, parsed: JSON.stringify(["In", attr("choice", "id"), attr("rec", id)]) };
  }
  const id = condition.choiceColumnId;
  const choiceType = choice.fieldsById.get(id)?.type;
  if (condition.kind === "choice_field_equals_literal") {
    if (choiceType !== "Text" && choiceType !== "Choice") {
      throw new Error("A literal comparison requires a Text or Choice column on the dropdown table.");
    }
    const literal = JSON.stringify(condition.value);
    return { text: `choice.${id} == ${literal}`,
      parsed: JSON.stringify(["Eq", attr("choice", id), ["Const", condition.value]]) };
  }
  const recordId = condition.recordColumnId;
  const recordType = table.fieldsById.get(recordId)?.type;
  const sameRef = typeof choiceType === "string" &&
    /^Ref:[A-Za-z][A-Za-z0-9_]*$/.test(choiceType) && recordType === choiceType;
  if (sameRef) {
    readTable(choiceType.slice(4));
  } else {
    if (condition.kind === "choice_field_equals_record_ref") {
      throw new Error("A reference comparison requires both columns to reference the same table.");
    }
    const compatible = [["Text", "Choice"], ["Int", "Numeric"], ["Bool"], ["Date"]]
      .some(types => typeof choiceType === "string" && typeof recordType === "string" &&
        types.includes(choiceType) && types.includes(recordType));
    if (!compatible) throw new Error("A record comparison requires compatible scalar or same-target Ref columns.");
  }
  return { text: `choice.${id} == $${recordId}`,
    parsed: JSON.stringify(["Eq", attr("choice", id), attr("rec", recordId)]) };
}

function nativeColumn(column: ConfiguredColumn, table: Table, readTable: ReadTable): GristColumnSpec {
  const { type, label = column.id } = column.fields;
  const { form, dropdownCondition } = column.configuration;
  const relation = /^(?:Ref|RefList):([A-Za-z][A-Za-z0-9_]*)$/.exec(type)?.[1];
  if (relation) readTable(relation);
  else if (!["Text", "Numeric", "Int", "Bool", "Date", "Choice", "ChoiceList"].includes(type)) {
    throw new Error("Unsupported type for configured column creation.");
  }
  const widgetOptions = {
    ...(form?.question !== undefined ? { question: form.question } : {}),
    ...(form?.required !== undefined ? { formRequired: form.required } : {}),
    ...(form?.acceptFromUrl !== undefined ? { formAcceptFromUrl: form.acceptFromUrl } : {}),
    ...(dropdownCondition ? { dropdownCondition: resolveCondition(dropdownCondition, type, table, readTable) } : {})
  };
  return { id: column.id, fields: { type, label, isFormula: false, formula: "",
    widgetOptions: JSON.stringify(widgetOptions) } };
}

function matchesColumn(current: Fields, planned: Fields): boolean {
  if (current.type !== planned.type || current.label !== planned.label ||
      current.isFormula !== false || current.formula !== "" ||
      typeof current.widgetOptions !== "string" || current.widgetOptions.length > 16_384) return false;
  try {
    return sameJsonValue(JSON.parse(current.widgetOptions), JSON.parse(String(planned.widgetOptions)));
  } catch {
    return false;
  }
}

/** Fail closed if expanded Grist metadata cannot resolve stable IDs and reference types. */
function tableReader(metadata: unknown): ReadTable {
  const tables = (metadata as { tables?: unknown } | null)?.tables;
  if (!Array.isArray(tables)) throw new Error("Expanded Grist schema metadata is unavailable.");
  const verified = new Map<string, Table>();
  return id => {
    const prior = verified.get(id);
    if (prior) return prior;
    const tableRef = tables.find(table => table?.id === id)?.fields?.tableRef;
    const columns = tableColumnMaps({ tableRef, tableId: id }, metadata);
    if (!columns) throw new Error("Expanded Grist schema metadata is incomplete or ambiguous.");
    verified.set(id, columns);
    return columns;
  };
}

/** Resolve the same closed native predicate compiler for an existing Ref/RefList column. */
export function resolveExistingDropdownCondition(
  metadata: unknown, tableId: string, columnId: string,
  condition: DropdownConditionInput | null
): { text: string; parsed: string } | null {
  const readTable = tableReader(metadata);
  const table = readTable(tableId);
  const type = table.fieldsById.get(columnId)?.type;
  const target = typeof type === "string" &&
    /^(?:Ref|RefList):([A-Za-z][A-Za-z0-9_]*)$/.exec(type)?.[1];
  if (!target) throw new Error("Dropdown configuration requires an existing Ref or RefList column.");
  readTable(target);
  return condition === null ? null :
    resolveCondition(dropdownConditionSchema.parse(condition), type as string, table, readTable);
}

/** Preflight creation and reconcile known stable IDs against fresh Grist columns. */
export function planConfiguredColumns(
  metadata: unknown, tableId: string, requested: readonly GristColumnSpec[]
): GristColumnSpec[] {
  const readTable = tableReader(metadata);
  const table = readTable(tableId);
  const missing: GristColumnSpec[] = [];
  for (const input of requested) {
    const parsed = configuredColumnSchema.safeParse(input);
    if (!parsed.success) throw new Error("Configured column creation requires a homogeneous batch with typed options.");
    const column = nativeColumn(parsed.data, table, readTable);
    const current = table.fieldsById.get(column.id);
    if (!current) missing.push(column);
    else if (!matchesColumn(current, column.fields!)) {
      throw new Error("A requested stable column ID already exists with a different configuration.");
    }
  }
  return missing;
}
