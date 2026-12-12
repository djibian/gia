import { isDeepStrictEqual } from "node:util";
import { tableColumnMaps } from "./tableColumnMaps.js";
import { PUBLIC_FORMULA_COLUMN_ID } from "./columnFormulaReplacement.js";

type JsonRecord = Record<string, unknown>;

export const MAX_WIDGET_VISIBLE_FIELDS = 200;
export const MAX_WIDGET_FIELD_WIDTH = 2000;

export interface NormalizedWidgetField {
  columnId: string;
  width?: number;
}

export interface WidgetFieldUpdateInput {
  columnId: string;
  width?: number;
}

export interface WidgetFieldMutationPlan {
  expected: NormalizedWidgetField[];
  removeFieldIds: number[];
  reposition: Array<{ fieldId: number; parentPos: number }>;
  resize: Array<{ fieldId: number; width: number }>;
  add: Array<{ columnRef: number; parentPos: number; width: number }>;
}

interface WidgetIdentity {
  id: number;
  tableRef: number;
}

export interface ExistingWidgetField {
  fieldId: number;
  columnId: string;
  columnRef: number;
  parentPos: number;
  width: number;
}

function record(value: unknown): JsonRecord | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as JsonRecord)
    : null;
}

function positiveInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value > 0
    ? value
    : undefined;
}

function nonNegativeInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= 0
    ? value
    : undefined;
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}


export function nativeFieldRows(widget:WidgetIdentity,sectionFields:unknown) {
  const rows=record(sectionFields)?.records;
  if(!Array.isArray(rows))throw new Error("Native widget field inventory is unavailable.");
  const result=new Map<number,JsonRecord>();
  for(const raw of rows) {
    const row=record(raw),fields=record(row?.fields);
    if(!row||!fields||typeof row.id!=="number"||!Number.isSafeInteger(row.id)||row.id<1||
      typeof fields.parentId!=="number")throw new Error("Native widget field inventory is incomplete.");
    if(fields.parentId!==widget.id)continue;
    if(result.has(row.id))throw new Error("Native widget field identity is ambiguous.");
    result.set(row.id,fields);
  }
  return result;
}
export function withoutPosition(fields:JsonRecord):JsonRecord {
  const {parentPos:_position,...rest}=fields;
  return structuredClone(rest);
}
/** Guarded grid order is a permutation of all existing public field IDs. */
export function validGuardedFieldOrder(desired:readonly {columnId:string;width?:number|undefined}[],expected:readonly string[]):boolean {
  const ids=new Set(desired.map(field=>field.columnId));
  return desired.length<=MAX_WIDGET_VISIBLE_FIELDS&&ids.size===desired.length&&
    expected.length===desired.length&&new Set(expected).size===expected.length&&
    desired.every(field=>field.width===undefined&&PUBLIC_FORMULA_COLUMN_ID.test(field.columnId))&&
    expected.every(id=>ids.has(id));
}

export function nativeFieldStateWithoutPosition(widget:WidgetIdentity,sectionFields:unknown) {
  return new Map([...nativeFieldRows(widget,sectionFields)].map(([id,fields])=>[id,withoutPosition(fields)]));
}

export function guardWidgetFieldOrder(widget:WidgetIdentity,tableResponse:unknown,sectionFields:unknown,
  desired:readonly WidgetFieldUpdateInput[],expected:readonly string[],plan:WidgetFieldMutationPlan):void {
  const current=existingWidgetFields(widget,tableResponse,sectionFields);
  if(!current||new Set(current.map(field=>field.parentPos)).size!==current.length||
    !validGuardedFieldOrder(desired,expected)||plan.removeFieldIds.length||plan.add.length||plan.resize.length)
    throw Error("Guarded grid order requires complete distinct existing public fields without width or membership changes.");
  const order=current.map(field=>field.columnId),target=desired.map(field=>field.columnId);
  if(isDeepStrictEqual(order,target))plan.reposition=[];
  else if(!isDeepStrictEqual(order,expected))
    throw Error("Native grid field order conflicts with expected and desired state; reconcile first.");
}

export function existingWidgetFields(
  widget: WidgetIdentity,
  tableResponse: unknown,
  sectionFieldsResponse: unknown
): ExistingWidgetField[] | null {
  const maps = tableColumnMaps(widget, tableResponse);
  if (!maps) return null;

  const root = record(sectionFieldsResponse);
  if (!root || !Array.isArray(root.records)) return null;

  const fields: ExistingWidgetField[] = [];
  const seenColumnIds = new Set<string>();
  const seenFieldIds = new Set<number>();

  for (const value of root.records) {
    const item = record(value);
    const itemFields = record(item?.fields);
    if (positiveInteger(itemFields?.parentId) !== widget.id) continue;

    const fieldId = positiveInteger(item?.id);
    const columnRef = positiveInteger(itemFields?.colRef);
    const parentPos = finiteNumber(itemFields?.parentPos);
    const rawWidth = itemFields?.width;
    const width = rawWidth === undefined ? 0 : nonNegativeInteger(rawWidth);
    const columnId = columnRef ? maps.byRef.get(columnRef) : undefined;
    if (
      !fieldId ||
      !columnRef ||
      parentPos === undefined ||
      width === undefined ||
      !columnId ||
      seenColumnIds.has(columnId) ||
      seenFieldIds.has(fieldId)
    ) {
      return null;
    }

    seenColumnIds.add(columnId);
    seenFieldIds.add(fieldId);
    fields.push({ fieldId, columnId, columnRef, parentPos, width });
  }

  if (fields.length > MAX_WIDGET_VISIBLE_FIELDS) return null;
  fields.sort((a, b) => a.parentPos - b.parentPos || a.fieldId - b.fieldId);
  return fields;
}

export function normalizeWidgetFields(
  widget: WidgetIdentity,
  tableResponse: unknown,
  sectionFieldsResponse: unknown
):
  | { visibleFields: NormalizedWidgetField[] }
  | { visibleFieldsNormalizationIncomplete: true } {
  const current = existingWidgetFields(widget, tableResponse, sectionFieldsResponse);
  if (!current) return { visibleFieldsNormalizationIncomplete: true };

  return {
    visibleFields: current.map((field) => ({
      columnId: field.columnId,
      ...(field.width > 0 ? { width: field.width } : {})
    }))
  };
}

export function resolveWidgetFieldsUpdate(
  widget: WidgetIdentity,
  tableResponse: unknown,
  sectionFieldsResponse: unknown,
  requested: readonly WidgetFieldUpdateInput[]
): WidgetFieldMutationPlan {
  if (requested.length > MAX_WIDGET_VISIBLE_FIELDS) {
    throw new Error(
      `Widget visible fields must contain at most ${MAX_WIDGET_VISIBLE_FIELDS} columns.`
    );
  }

  const maps = tableColumnMaps(widget, tableResponse);
  const current = existingWidgetFields(widget, tableResponse, sectionFieldsResponse);
  if (!maps || !current) {
    throw new Error(
      `Grist widget ${widget.id} has incomplete or unsupported visible-field metadata; refusing to overwrite it.`
    );
  }

  const requestedIds = new Set<string>();
  for (const field of requested) {
    if (!field.columnId.trim()) {
      throw new Error("Widget field column ID must not be empty.");
    }
    if (requestedIds.has(field.columnId)) {
      throw new Error(`Widget field column "${field.columnId}" is duplicated.`);
    }
    requestedIds.add(field.columnId);
    if (!maps.byId.has(field.columnId)) {
      throw new Error(
        `Widget field column "${field.columnId}" does not exist in the widget table.`
      );
    }
    if (
      field.width !== undefined &&
      (!Number.isInteger(field.width) ||
        field.width < 1 ||
        field.width > MAX_WIDGET_FIELD_WIDTH)
    ) {
      throw new Error(
        `Widget field width must be an integer between 1 and ${MAX_WIDGET_FIELD_WIDTH} pixels.`
      );
    }
  }

  const currentByColumnId = new Map(current.map((field) => [field.columnId, field]));
  const expected: NormalizedWidgetField[] = [];
  const reposition: WidgetFieldMutationPlan["reposition"] = [];
  const resize: WidgetFieldMutationPlan["resize"] = [];
  const add: WidgetFieldMutationPlan["add"] = [];

  requested.forEach((field, index) => {
    const parentPos = index + 1;
    const existing = currentByColumnId.get(field.columnId);
    if (existing) {
      if (existing.parentPos !== parentPos) {
        reposition.push({ fieldId: existing.fieldId, parentPos });
      }
      if (field.width !== undefined && existing.width !== field.width) {
        resize.push({ fieldId: existing.fieldId, width: field.width });
      }
      const expectedWidth = field.width ?? (existing.width > 0 ? existing.width : undefined);
      expected.push({
        columnId: field.columnId,
        ...(expectedWidth !== undefined ? { width: expectedWidth } : {})
      });
      return;
    }

    const columnRef = maps.byId.get(field.columnId)!;
    const width = field.width ?? 0;
    add.push({ columnRef, parentPos, width });
    expected.push({
      columnId: field.columnId,
      ...(field.width !== undefined ? { width: field.width } : {})
    });
  });

  return {
    expected,
    removeFieldIds: current
      .filter((field) => !requestedIds.has(field.columnId))
      .map((field) => field.fieldId),
    reposition,
    resize,
    add
  };
}
