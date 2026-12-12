import { isDeepStrictEqual } from "node:util";
import { tableColumnMaps } from "./tableColumnMaps.js";
import { PUBLIC_FORMULA_COLUMN_ID } from "./columnFormulaReplacement.js";

type JsonRecord = Record<string, unknown>;

export const MAX_WIDGET_FILTERS = 200;
export const MAX_WIDGET_FILTER_VALUES = 200;

export type WidgetFilterValue = string | number | boolean | null;
export const RELATIVE_DATE_UNITS=["day","week","month","year"] as const;
export const MAX_RELATIVE_DATE_QUANTITY=3660;
export type RelativeDatePeriod={quantity:number;unit:typeof RELATIVE_DATE_UNITS[number];endOf?:boolean|undefined};
export type WidgetFilterBound=number|readonly RelativeDatePeriod[];

export type NormalizedWidgetFilter =
  | {
      columnId: string;
      mode: "include" | "exclude";
      values: WidgetFilterValue[];
      pinned: boolean;
    }
  | {
      columnId: string;
      mode: "range";
      min?: WidgetFilterBound | undefined;
      max?: WidgetFilterBound | undefined;
      pinned: boolean;
    };

export type WidgetFilterUpdateInput =
  | {
      columnId: string;
      mode: "include" | "exclude";
      values: readonly WidgetFilterValue[];
      pinned?: boolean;
    }
  | {
      columnId: string;
      mode: "range";
      min?: WidgetFilterBound | undefined;
      max?: WidgetFilterBound | undefined;
      pinned?: boolean;
    }
  | {
      columnId: string;
      mode: "remove";
    };

export interface WidgetFilterMutationPlan {
  expected: NormalizedWidgetFilter[];
  /** Internal exact snapshots of protected neighbors, never projected. */
  protectedNeighbors?: ExistingWidgetFilter[];
  removeFilterIds: number[];
  update: Array<{
    filterId: number;
    filterJson?: string;
    pinned?: boolean;
  }>;
  add: Array<{
    columnRef: number;
    filterJson: string;
    pinned: boolean;
  }>;
}

/** Guarded patches state an entire selected filter set, including pinning and absence. */
export function validGuardedFilterTargets(
  desired:readonly {columnId:string;mode:string;pinned?:boolean|undefined}[],
  expected:readonly {columnId:string;mode:string;pinned?:boolean|undefined}[]
):boolean {
  const valid=(items:typeof desired)=>items.length>0&&items.length<=MAX_WIDGET_FILTERS&&
    items.every(item=>PUBLIC_FORMULA_COLUMN_ID.test(item.columnId)&&
      (item.mode==="remove"||typeof item.pinned==="boolean"))&&
    new Set(items.map(item=>item.columnId)).size===items.length;
  const ids=new Set(desired.map(item=>item.columnId));
  return valid(desired)&&valid(expected)&&expected.length===desired.length&&
    expected.every(item=>ids.has(item.columnId));
}

export function hasWidgetFilterChanges(plan:WidgetFilterMutationPlan):boolean {
  return plan.removeFilterIds.length>0||plan.update.length>0||plan.add.length>0;
}

interface WidgetIdentity {
  id: number;
  tableRef: number;
}

interface ExistingWidgetFilter {
  filterId: number;
  columnId: string;
  columnRef: number;
  normalized: NormalizedWidgetFilter | null;
  fields: JsonRecord;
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

function booleanValue(value: unknown): boolean | undefined {
  if (typeof value === "boolean") return value;
  if (value === 0) return false;
  if (value === 1) return true;
  return undefined;
}

function isFilterValue(value: unknown): value is WidgetFilterValue {
  return (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value))
  );
}

function valueKey(value: WidgetFilterValue): string {
  if (value === null) return "null";
  return `${typeof value}:${JSON.stringify(value)}`;
}

function assertUniqueValues(values: readonly WidgetFilterValue[]): void {
  const keys = new Set<string>();
  for (const value of values) {
    const key = valueKey(value);
    if (keys.has(key)) {
      throw new Error("Widget filter values must not contain duplicates.");
    }
    keys.add(key);
  }
}


/** Validate the native relative period sequence, without resolving a date or evaluating a filter. */
function normalizeBound(value:unknown, columnType:unknown):WidgetFilterBound|undefined {
  if(typeof value==="number"&&Number.isFinite(value))return value;
  if(typeof columnType!=="string"||!(columnType==="Date"||/^DateTime:[A-Za-z0-9_+/-]+$/.test(columnType)))return undefined;
  if(!Array.isArray(value)||value.length<1||value.length>2)return undefined;
  const periods:RelativeDatePeriod[]=[];
  for(const [index,raw] of value.entries()) {
    const period=record(raw);
    if(!period||Object.keys(period).some(key=>!["quantity","unit","endOf"].includes(key))||
      typeof period.quantity!=="number"||!Number.isInteger(period.quantity)||Math.abs(period.quantity)>MAX_RELATIVE_DATE_QUANTITY||
      !RELATIVE_DATE_UNITS.some(unit=>unit===period.unit)||(index===1&&period.unit!=="day")||
      (Object.hasOwn(period,"endOf")&&typeof period.endOf!=="boolean"))return undefined;
    periods.push({quantity:period.quantity,unit:period.unit as RelativeDatePeriod["unit"],
      ...(period.endOf!==undefined?{endOf:period.endOf as boolean}:{})});
  }
  return periods;
}
function orderedBounds(min:WidgetFilterBound|undefined,max:WidgetFilterBound|undefined):boolean {
  // Relative or mixed bounds depend on Grist's current date and timezone.
  return typeof min!=="number"||typeof max!=="number"||min<=max;
}
function parseNativeFilter(
  columnId: string,
  filterJson: string,
  pinned: boolean,
  columnType:unknown
): NormalizedWidgetFilter | null {
  let parsed: unknown;
  try {
    parsed = filterJson ? JSON.parse(filterJson) : {};
  } catch {
    return null;
  }
  const spec = record(parsed);
  if (!spec) return null;
  if (Object.keys(spec).some((key) => !["included", "excluded", "min", "max"].includes(key))) {
    return null;
  }

  const hasMin = spec.min !== undefined;
  const hasMax = spec.max !== undefined;
  const hasIncluded = spec.included !== undefined;
  const hasExcluded = spec.excluded !== undefined;

  if (hasMin || hasMax) {
    if (hasIncluded || hasExcluded) return null;
    const min=hasMin?normalizeBound(spec.min,columnType):undefined;
    const max=hasMax?normalizeBound(spec.max,columnType):undefined;
    if ((hasMin && min === undefined) || (hasMax && max === undefined)) return null;
    if(!orderedBounds(min,max))return null;
    return {
      columnId,
      mode: "range",
      ...(min !== undefined ? { min } : {}),
      ...(max !== undefined ? { max } : {}),
      pinned
    };
  }

  if (hasIncluded && hasExcluded) return null;
  const mode: "include" | "exclude" = hasIncluded ? "include" : "exclude";
  const rawValues = hasIncluded ? spec.included : hasExcluded ? spec.excluded : [];
  if (!Array.isArray(rawValues) || rawValues.length > MAX_WIDGET_FILTER_VALUES) return null;
  if (!rawValues.every(isFilterValue)) return null;
  const values = rawValues as WidgetFilterValue[];
  if (new Set(values.map(valueKey)).size !== values.length) return null;
  return { columnId, mode, values: [...values], pinned };
}

function existingWidgetFilters(
  widget: WidgetIdentity,
  tableResponse: unknown,
  filtersResponse: unknown
): ExistingWidgetFilter[] | null {
  const maps = tableColumnMaps(widget, tableResponse);
  if (!maps) return null;
  const root = record(filtersResponse);
  if (!root || !Array.isArray(root.records)) return null;

  const result: ExistingWidgetFilter[] = [];
  const seenIds = new Set<number>();
  const seenColumns = new Set<string>();
  for (const value of root.records) {
    const item = record(value);
    const fields = record(item?.fields);
    const sectionRef=positiveInteger(fields?.viewSectionRef);
    if(!sectionRef||!fields)return null;
    if(sectionRef!==widget.id)continue;

    const filterId = positiveInteger(item?.id);
    const columnRef = positiveInteger(fields?.colRef);
    const columnId = columnRef ? maps.byRef.get(columnRef) : undefined;
    const filterJson = typeof fields?.filter === "string" ? fields.filter : undefined;
    const pinned = booleanValue(fields?.pinned);
    if (!filterId || !columnRef || !columnId || filterJson === undefined || pinned === undefined ||
        seenIds.has(filterId) || seenColumns.has(columnId)) {
      return null;
    }
    const normalized = parseNativeFilter(columnId, filterJson, pinned,maps.fieldsById.get(columnId)?.type);
    // Do not change the existing supported stable-ID contract. The new
    // protected projection must not disclose a private helper identity.
    if(!normalized&&!PUBLIC_FORMULA_COLUMN_ID.test(columnId))return null;
    seenIds.add(filterId);
    seenColumns.add(columnId);
    result.push({ filterId, columnId, columnRef, normalized,fields:structuredClone(fields) });
  }
  if (result.length > MAX_WIDGET_FILTERS) return null;
  result.sort((a, b) => a.columnId.localeCompare(b.columnId));
  return result;
}

function sameFilterState(actual: NormalizedWidgetFilter, expected: NormalizedWidgetFilter): boolean {
  if (actual.columnId !== expected.columnId || actual.mode !== expected.mode ||
      actual.pinned !== expected.pinned) return false;
  if (actual.mode === "range" && expected.mode === "range") {
    return isDeepStrictEqual(actual.min,expected.min)&&isDeepStrictEqual(actual.max,expected.max);
  }
  if (actual.mode !== "range" && expected.mode !== "range") {
    return actual.values.length === expected.values.length &&
      actual.values.every((value, index) => valueKey(value) === valueKey(expected.values[index]!));
  }
  return false;
}

function requestedState(
  input: Exclude<WidgetFilterUpdateInput, { mode: "remove" }>,
  pinned: boolean,
  columnType:unknown
): { normalized: NormalizedWidgetFilter; filterJson: string } {
  if (input.mode === "range") {
    if (input.min === undefined && input.max === undefined) {
      throw new Error("Range filters require at least one bound.");
    }
    const min=input.min===undefined?undefined:normalizeBound(input.min,columnType);
    const max=input.max===undefined?undefined:normalizeBound(input.max,columnType);
    if((input.min!==undefined&&min===undefined)||(input.max!==undefined&&max===undefined)) {
      throw new Error("Relative filter bounds require a Date/DateTime column and a bounded native period sequence.");
    }
    if(!orderedBounds(min,max))throw new Error("Widget filter range min must not exceed max.");
    const spec={...(min!==undefined?{min}:{}),...(max!==undefined?{max}:{})};
    return {
      normalized: { columnId: input.columnId, mode: "range", ...spec, pinned },
      filterJson: JSON.stringify(spec)
    };
  }

  if (input.values.length > MAX_WIDGET_FILTER_VALUES) {
    throw new Error(`Widget filters support at most ${MAX_WIDGET_FILTER_VALUES} values per column.`);
  }
  if (!input.values.every(isFilterValue)) {
    throw new Error("Widget filter values must be JSON scalar values.");
  }
  assertUniqueValues(input.values);
  const values = [...input.values];
  return {
    normalized: { columnId: input.columnId, mode: input.mode, values, pinned },
    filterJson: JSON.stringify({
      [input.mode === "include" ? "included" : "excluded"]: values
    })
  };
}

export function normalizeWidgetFilters(
  widget: WidgetIdentity,
  tableResponse: unknown,
  filtersResponse: unknown
): { filters: NormalizedWidgetFilter[]; protectedFilterColumnIds?: string[]; filtersNormalizationIncomplete?: true } |
   { filtersNormalizationIncomplete: true } {
  const current = existingWidgetFilters(widget, tableResponse, filtersResponse);
  if (!current) return { filtersNormalizationIncomplete: true };
  const filters=current.flatMap(filter=>filter.normalized?[filter.normalized]:[]);
  const protectedFilterColumnIds=current.filter(filter=>!filter.normalized).map(filter=>filter.columnId);
  return {filters,...(protectedFilterColumnIds.length?{protectedFilterColumnIds,filtersNormalizationIncomplete:true as const}:{})};
}

/** Compare the supported projection and exact protected native records after a differential write. */
export function verifyWidgetFiltersUpdate(widget:WidgetIdentity,tableResponse:unknown,filtersResponse:unknown,
  plan:WidgetFilterMutationPlan):boolean {
  const current=existingWidgetFilters(widget,tableResponse,filtersResponse);
  if(!current)return false;
  const supported=current.flatMap(filter=>filter.normalized?[filter.normalized]:[]);
  const protectedNeighbors=current.filter(filter=>!filter.normalized);
  return isDeepStrictEqual(supported,plan.expected)&&isDeepStrictEqual(protectedNeighbors,plan.protectedNeighbors??[]);
}

export function resolveWidgetFiltersUpdate(
  widget: WidgetIdentity,
  tableResponse: unknown,
  filtersResponse: unknown,
  requested: readonly WidgetFilterUpdateInput[]
): WidgetFilterMutationPlan {
  if (requested.length < 1) {
    throw new Error("Widget filter update must target at least one column.");
  }
  if (requested.length > MAX_WIDGET_FILTERS) {
    throw new Error(`Widget filter update may target at most ${MAX_WIDGET_FILTERS} columns.`);
  }

  const maps = tableColumnMaps(widget, tableResponse);
  const current = existingWidgetFilters(widget, tableResponse, filtersResponse);
  if (!maps || !current) {
    throw new Error(
      `Grist widget ${widget.id} has incomplete or unsupported persistent-filter metadata; refusing to overwrite it.`
    );
  }

  const requestedColumns = new Set<string>();
  const currentByColumn = new Map(current.map((filter) => [filter.columnId, filter]));
  const protectedNeighbors=current.filter(filter=>!filter.normalized);
  const expectedByColumn = new Map(current.flatMap(filter=>filter.normalized?[[filter.columnId,filter.normalized] as const]:[]));
  const removeFilterIds: number[] = [];
  const update: WidgetFilterMutationPlan["update"] = [];
  const add: WidgetFilterMutationPlan["add"] = [];

  for (const input of requested) {
    const columnId = input.columnId.trim();
    if (!columnId) throw new Error("Widget filter column ID must not be empty.");
    if (requestedColumns.has(columnId)) {
      throw new Error(`Widget filter column "${columnId}" is targeted more than once.`);
    }
    requestedColumns.add(columnId);

    const columnRef = maps.byId.get(columnId);
    if (!columnRef) {
      throw new Error(`Widget filter column "${columnId}" does not exist in the widget table.`);
    }
    const existing = currentByColumn.get(columnId);
    if(existing&&!existing.normalized)throw new Error("Targeted native filter is protected; refusing to replace or remove it.");

    if (input.mode === "remove") {
      if (existing) {
        removeFilterIds.push(existing.filterId);
        expectedByColumn.delete(columnId);
      }
      continue;
    }

    const pinned = input.pinned ?? existing?.normalized?.pinned ?? true;
    const requestedForColumn = { ...input, columnId } as Exclude<
      WidgetFilterUpdateInput,
      { mode: "remove" }
    >;
    const next = requestedState(requestedForColumn, pinned,maps.fieldsById.get(columnId)?.type);
    expectedByColumn.set(columnId, next.normalized);

    if (!existing) {
      add.push({ columnRef, filterJson: next.filterJson, pinned });
      continue;
    }

    const change: WidgetFilterMutationPlan["update"][number] = { filterId: existing.filterId };
    const existingAtRequestedPin = { ...existing.normalized!, pinned } as NormalizedWidgetFilter;
    if (!sameFilterState(existingAtRequestedPin, next.normalized)) change.filterJson = next.filterJson;
    if (input.pinned !== undefined && existing.normalized!.pinned !== pinned) change.pinned = pinned;
    if (change.filterJson !== undefined || change.pinned !== undefined) update.push(change);
  }

  if (expectedByColumn.size + protectedNeighbors.length > MAX_WIDGET_FILTERS) {
    throw new Error(
      `Widget persistent-filter state may contain at most ${MAX_WIDGET_FILTERS} columns after the update.`
    );
  }

  return {
    expected: [...expectedByColumn.values()].sort((a, b) => a.columnId.localeCompare(b.columnId)),
    ...(protectedNeighbors.length?{protectedNeighbors}:{}),
    removeFilterIds,
    update,
    add
  };
}
