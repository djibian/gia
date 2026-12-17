import { existingWidgetFields } from "./widgetFields.js";
import { PUBLIC_FORMULA_COLUMN_ID } from "./columnFormulaReplacement.js";

export const GRID_ROW_NUMBER_MODES = ["number", "rowId", "hidden"] as const;
export type GridRowNumbersMode = (typeof GRID_ROW_NUMBER_MODES)[number];

export interface NormalizedGridOptions {
  verticalGridlines?: boolean;
  horizontalGridlines?: boolean;
  zebraStripes?: boolean;
  rowNumbers?: GridRowNumbersMode;
}

export const MAX_GRID_ROW_HEIGHT_LINES=100;
export type GridRowHeight = {mode:"auto"} | {mode:"limited"|"uniform";lines:number};

export interface GridOptionsUpdateInput {
  rowHeight?: GridRowHeight | undefined;
  expectedRowHeight?: GridRowHeight | undefined;
  verticalGridlines?: boolean | undefined;
  horizontalGridlines?: boolean | undefined;
  zebraStripes?: boolean | undefined;
  rowNumbers?: GridRowNumbersMode | undefined;
  frozenColumnIds?: readonly string[] | undefined;
  expectedFrozenColumnIds?: readonly string[] | undefined;
}

export interface ResolvedGridOptionsUpdate {
  options: Record<string, unknown>;
  optionsJson: string;
}

type JsonRecord = Record<string, unknown>;

interface GridWidgetTarget {
  id: number;
  type: string;
  options?: unknown;
  tableRef?: number;
  tableId?: string | undefined;
}

const DEFAULT_GRID_OPTIONS: Required<NormalizedGridOptions> = {
  verticalGridlines: true,
  horizontalGridlines: true,
  zebraStripes: false,
  rowNumbers: "number"
};

function record(value: unknown): JsonRecord | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as JsonRecord)
    : null;
}

function cloneJsonRecord(value: JsonRecord): JsonRecord {
  return JSON.parse(JSON.stringify(value)) as JsonRecord;
}

function isRowNumbersMode(value: unknown): value is GridRowNumbersMode {
  return (
    typeof value === "string" &&
    (GRID_ROW_NUMBER_MODES as readonly string[]).includes(value)
  );
}

/**
 * Normalize only the four display settings exposed by Grist's Grid Options panel.
 * Missing keys use Grist's documented ViewSectionRec defaults. Malformed present
 * values are omitted and marked incomplete instead of guessed.
 */
export function normalizeGridOptions(
  widget: GridWidgetTarget
):
  | {
      gridOptions: NormalizedGridOptions;
      gridOptionsNormalizationIncomplete?: true;
    }
  | undefined {
  if (widget.type !== "record") return undefined;

  if (widget.options === undefined || widget.options === null) {
    return { gridOptions: { ...DEFAULT_GRID_OPTIONS } };
  }

  const options = record(widget.options);
  if (!options) {
    return {
      gridOptions: {},
      gridOptionsNormalizationIncomplete: true
    };
  }

  const normalized: NormalizedGridOptions = {};
  let incomplete = false;

  for (const key of [
    "verticalGridlines",
    "horizontalGridlines",
    "zebraStripes"
  ] as const) {
    const value = options[key];
    if (value === undefined) {
      normalized[key] = DEFAULT_GRID_OPTIONS[key];
    } else if (typeof value === "boolean") {
      normalized[key] = value;
    } else {
      incomplete = true;
    }
  }

  const rowNumbers = options.rowNumbers;
  if (rowNumbers === undefined) {
    normalized.rowNumbers = DEFAULT_GRID_OPTIONS.rowNumbers;
  } else if (isRowNumbersMode(rowNumbers)) {
    normalized.rowNumbers = rowNumbers;
  } else {
    incomplete = true;
  }

  return {
    gridOptions: normalized,
    ...(incomplete ? { gridOptionsNormalizationIncomplete: true as const } : {})
  };
}

/** Native RowHeightConfig bounds, and ViewSectionRec effective uniform mode. */
export function inspectGridRowHeight(widget:GridWidgetTarget):
    {status:"incomplete"} | ({status:"observed"} & GridRowHeight) {
  const options=widget.options===undefined||widget.options===null?{}:record(widget.options);
  if(widget.type!=="record"||!options)return {status:"incomplete"};
  const lines=options.rowHeight===undefined?0:options.rowHeight;
  const uniform=options.rowHeightUniform===undefined?false:options.rowHeightUniform;
  if(typeof lines!=="number"||!Number.isSafeInteger(lines)||lines<0||
      lines>MAX_GRID_ROW_HEIGHT_LINES||typeof uniform!=="boolean")return {status:"incomplete"};
  return lines===0?{status:"observed",mode:"auto"}:
    {status:"observed",mode:uniform?"uniform":"limited",lines};
}

function validGridRowHeight(value:GridRowHeight):boolean {
  return !!record(value)&&(value.mode==="auto"?Object.keys(value).length===1:
    (value.mode==="limited"||value.mode==="uniform")&&Object.keys(value).length===2&&
    Number.isSafeInteger(value.lines)&&value.lines>=1&&value.lines<=MAX_GRID_ROW_HEIGHT_LINES);
}

type GridFieldMetadata = {tables:unknown;fields:unknown};

/** Native ViewSectionRec.numFrozen clamps the persisted count to leave one field unfrozen. */
function frozenGridState(widget:GridWidgetTarget,metadata:GridFieldMetadata|undefined) {
  if(widget.type!=="record"||!widget.tableRef||!metadata)return undefined;
  const options=record(widget.options);
  if(!options)return undefined;
  const count=options.numFrozen===undefined?0:options.numFrozen;
  if(typeof count!=="number"||!Number.isSafeInteger(count)||count<0)return undefined;
  const fields=existingWidgetFields({...widget,tableRef:widget.tableRef},metadata.tables,metadata.fields);
  if(!fields||new Set(fields.map(f=>f.parentPos)).size!==fields.length||
      fields.some(f=>!PUBLIC_FORMULA_COLUMN_ID.test(f.columnId)))return undefined;
  return {count,columnIds:fields.map(f=>f.columnId)};
}

export function inspectFrozenColumns(widget:GridWidgetTarget,metadata?:GridFieldMetadata) {
  const state=frozenGridState(widget,metadata);
  if(!state)return {status:"incomplete" as const};
  const effective=Math.min(state.count,Math.max(0,state.columnIds.length-1));
  return {status:"observed" as const,columnIds:state.columnIds.slice(0,effective),clamped:effective!==state.count};
}

/**
 * Read-modify-write resolver for grid display settings. It never
 * accepts or rewrites arbitrary widget options: every untargeted existing key is
 * preserved byte-semantically after JSON parse/stringify normalization.
 */
export function resolveGridOptionsUpdate(
  widget: GridWidgetTarget,
  update: GridOptionsUpdateInput,
  metadata?: GridFieldMetadata
): ResolvedGridOptionsUpdate {
  if (widget.type !== "record") {
    throw new Error(`Grist widget ${widget.id} is not a table widget.`);
  }
  if (
    update.verticalGridlines === undefined &&
    update.horizontalGridlines === undefined &&
    update.zebraStripes === undefined &&
    update.rowNumbers === undefined &&
    update.frozenColumnIds === undefined && update.rowHeight === undefined
  ) {
    throw new Error("At least one grid display option must be supplied.");
  }

  if(update.expectedFrozenColumnIds!==undefined&&(!update.frozenColumnIds||
      Object.entries(update).some(([key,value])=>key!=="frozenColumnIds"&&key!=="expectedFrozenColumnIds"&&value!==undefined)))
    throw Error("Expected frozen prefix requires a standalone desired frozen prefix.");
  if(update.expectedRowHeight!==undefined&&(!update.rowHeight||
      Object.entries(update).some(([key,value])=>key!=="rowHeight"&&key!=="expectedRowHeight"&&value!==undefined)))
    throw Error("Expected row height requires a standalone desired row height.");

  const currentOptions =
    widget.options === undefined || widget.options === null
      ? {}
      : record(widget.options);
  if (!currentOptions) {
    throw new Error(
      `Table widget ${widget.id} has malformed current options; refusing to overwrite them.`
    );
  }

  const options = cloneJsonRecord(currentOptions);
  if (update.verticalGridlines !== undefined) {
    options.verticalGridlines = update.verticalGridlines;
  }
  if (update.horizontalGridlines !== undefined) {
    options.horizontalGridlines = update.horizontalGridlines;
  }
  if (update.zebraStripes !== undefined) {
    options.zebraStripes = update.zebraStripes;
  }
  if (update.rowNumbers !== undefined) {
    if (!isRowNumbersMode(update.rowNumbers)) {
      throw new Error(`Unsupported row-number mode "${update.rowNumbers}".`);
    }
    options.rowNumbers = update.rowNumbers;
  }

  if(update.rowHeight!==undefined){
    const previous=inspectGridRowHeight(widget),desired=update.rowHeight;
    if(previous.status!=="observed"||!validGridRowHeight(desired))
      throw Error("Row height requires a supported mode and bounded native line count; malformed current options refused.");
    const expected=update.expectedRowHeight;
    if(expected!==undefined){
      if(!widget.tableId||!PUBLIC_FORMULA_COLUMN_ID.test(widget.tableId)||!widget.tableRef||
          !record(widget.options)||!validGridRowHeight(expected))
        throw Error("Expected row height requires a public table, native options object and valid prior mode.");
      const matches=(value:GridRowHeight)=>previous.mode===value.mode&&
        (value.mode==="auto"||(previous.mode!=="auto"&&previous.lines===value.lines));
      if(!matches(expected)&&!matches(desired))
        throw Error("Native row height conflicts with expected and desired state; reconcile first.");
    }
    if(desired.mode==="auto"){
      // Native auto removes the limit, retaining the dormant expansion preference.
      if(previous.mode!=="auto")delete options.rowHeight;
    }else{
      if(previous.mode==="auto"||previous.lines!==desired.lines)options.rowHeight=desired.lines;
      if((options.rowHeightUniform===true)!==(desired.mode==="uniform"))
        options.rowHeightUniform=desired.mode==="uniform";
    }
  }

  if(update.frozenColumnIds!==undefined){
    const state=frozenGridState(widget,metadata),requested=update.frozenColumnIds;
    const validPrefix=(ids:readonly string[])=>state&&Array.isArray(ids)&&
      ids.length<=Math.max(0,state.columnIds.length-1)&&
      ids.every((id,index)=>id===state.columnIds[index]);
    if(!state||!validPrefix(requested))
      throw Error("Frozen columns must be the exact leading visible column IDs, leaving at least one unfrozen field when present; complete native field metadata required.");
    const expected=update.expectedFrozenColumnIds;
    if(expected!==undefined){
      if(!widget.tableId||!PUBLIC_FORMULA_COLUMN_ID.test(widget.tableId)||!validPrefix(expected))
        throw Error("Expected frozen columns require a public table and valid complete leading visible column IDs.");
      if(state.count!==expected.length&&state.count!==requested.length)
        throw Error("Native frozen prefix conflicts with expected and desired state; reconcile first.");
    }
    if(state.count!==requested.length)options.numFrozen=requested.length;
  }

  return { options, optionsJson: JSON.stringify(options) };
}
