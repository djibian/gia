import { isDeepStrictEqual } from "node:util";
import { PUBLIC_FORMULA_COLUMN_ID } from "./columnFormulaReplacement.js";
import { tableColumnMaps } from "./tableColumnMaps.js";
import { existingWidgetFields, resolveWidgetFieldsUpdate } from "./widgetFields.js";

export const MAX_CHART_SERIES=12;
export interface ChartConfigInput {
  xColumnId:string;
  seriesColumnIds:readonly string[];
  splitColumnId?:string|undefined;
  labelColumnId?:string|undefined;
}
type JsonRecord=Record<string,unknown>;
interface ChartWidgetTarget {
  id:number;
  tableRef:number;
  tableId?:string|undefined;
  type:string;
  chartType?:string|undefined;
  options?:unknown;
}
function record(value:unknown):JsonRecord|undefined {
  return value!==null&&typeof value==="object"&&!Array.isArray(value)?value as JsonRecord:undefined;
}
function chartOptions(widget:ChartWidgetTarget):JsonRecord|undefined {
  if(widget.type!=="chart"||!["bar","line","area","pie","donut","scatter"].includes(widget.chartType??"bar"))return undefined;
  const options=record(widget.options);
  if(!options||(options.errorBars!==undefined&&options.errorBars!=="")||
    ["multiseries","isXAxisUndefined"].some(key=>options[key]!==undefined&&typeof options[key]!=="boolean"))return undefined;
  return options;
}
function roleColumns(config:ChartConfigInput):string[] {
  return [...(config.splitColumnId!==undefined?[config.splitColumnId]:[]),
    ...(config.labelColumnId!==undefined?[config.labelColumnId]:[]),config.xColumnId,...config.seriesColumnIds];
}
function categoryType(type:unknown):boolean {
  return typeof type==="string"&&(["Text","Choice","Numeric","Int","Bool","Date"].includes(type)||
    /^DateTime:[A-Za-z0-9_+/-]+$/.test(type));
}
function validConfig(widget:ChartWidgetTarget,tableResponse:unknown,config:ChartConfigInput):boolean {
  if(!config||!Array.isArray(config.seriesColumnIds)||config.seriesColumnIds.length>MAX_CHART_SERIES)return false;
  const typeName=widget.chartType??"bar";
  const pie=typeName==="pie"||typeName==="donut",scatter=typeName==="scatter";
  if(pie?(config.seriesColumnIds.length>1||config.splitColumnId!==undefined):
    config.seriesColumnIds.length<1)return false;
  if(scatter?(config.labelColumnId===undefined||config.splitColumnId!==undefined):config.labelColumnId!==undefined)return false;
  const maps=tableColumnMaps(widget,tableResponse);
  const ids=roleColumns(config);
  if(!maps||ids.some(id=>typeof id!=="string"||!PUBLIC_FORMULA_COLUMN_ID.test(id)||!maps.byId.has(id))||
    new Set(ids).size!==ids.length)return false;
  const type=(id:string)=>maps.fieldsById.get(id)?.type;
  const numeric=(id:string)=>type(id)==="Numeric"||type(id)==="Int";
  return (scatter?numeric(config.xColumnId):categoryType(type(config.xColumnId)))&&
    (config.labelColumnId===undefined||categoryType(type(config.labelColumnId)))&&
    (config.splitColumnId===undefined||categoryType(type(config.splitColumnId)))&&
    config.seriesColumnIds.every(numeric);
}

/** Native ChartView consumes optional split, scatter labels, X/category, then ordered numeric series. */
export function normalizeChartConfig(widget:ChartWidgetTarget,tableResponse:unknown,sectionFields:unknown):
  {chartConfig:ChartConfigInput}|{chartConfigNormalizationIncomplete:true}|undefined {
  if(widget.type!=="chart")return undefined;
  const options=chartOptions(widget);
  const fields=existingWidgetFields(widget,tableResponse,sectionFields);
  if(!options||options.isXAxisUndefined===true||!fields)return {chartConfigNormalizationIncomplete:true};
  const ids=fields.map(field=>field.columnId);
  const split=options.multiseries===true;
  const scatter=widget.chartType==="scatter";
  const offset=Number(split)+Number(scatter);
  const config={xColumnId:ids[offset]??"",seriesColumnIds:ids.slice(offset+1),
    ...(split?{splitColumnId:ids[0]??""}:{}),
    ...(scatter?{labelColumnId:ids[Number(split)]??""}:{})};
  return validConfig(widget,tableResponse,config)?{chartConfig:config}:{chartConfigNormalizationIncomplete:true};
}

function nativeFieldRows(widget:ChartWidgetTarget,sectionFields:unknown) {
  const rows=record(sectionFields)?.records;
  if(!Array.isArray(rows))throw new Error("Native chart field inventory is unavailable.");
  const result=new Map<number,JsonRecord>();
  for(const raw of rows) {
    const row=record(raw),fields=record(row?.fields);
    if(!row||!fields||typeof row.id!=="number"||!Number.isSafeInteger(row.id)||row.id<1||
      typeof fields.parentId!=="number")throw new Error("Native chart field inventory is incomplete.");
    if(fields.parentId!==widget.id)continue;
    if(result.has(row.id))throw new Error("Native chart field identity is ambiguous.");
    result.set(row.id,fields);
  }
  return result;
}
function withoutPosition(fields:JsonRecord):JsonRecord {
  const {parentPos:_position,...rest}=fields;
  return structuredClone(rest);
}
function removableField(fields:JsonRecord):boolean {
  // A role replacement must not implicitly discard separate field options or native helper ownership.
  return (fields.widgetOptions===""||fields.widgetOptions==="{}"||fields.widgetOptions===null)&&
    (fields.visibleCol===0||fields.visibleCol===null)&&(fields.displayCol===0||fields.displayCol===null)&&
    (fields.rules===null||isDeepStrictEqual(fields.rules,["L"]));
}

export function resolveChartConfigUpdate(widget:ChartWidgetTarget,tableResponse:unknown,sectionFields:unknown,config:ChartConfigInput) {
  const options=chartOptions(widget);
  if(!options||!validConfig(widget,tableResponse,config))throw new Error("Chart configuration requires supported chart roles, distinct stable columns and compatible types, without error bars.");
  const current=existingWidgetFields(widget,tableResponse,sectionFields);
  if(!current)throw new Error("Native chart field inventory is incomplete.");
  const native=nativeFieldRows(widget,sectionFields);
  const ids=roleColumns(config);
  const fields=resolveWidgetFieldsUpdate(widget,tableResponse,sectionFields,ids.map(columnId=>({columnId})));
  if(isDeepStrictEqual(current.map(field=>field.columnId),ids))fields.reposition=[];
  for(const id of fields.removeFieldIds) {
    const row=native.get(id);
    if(!row||!removableField(row))throw new Error("Omitted chart field has protected local presentation or helper dependencies; resolve it explicitly first.");
  }
  const retainedFields=current.filter(field=>ids.includes(field.columnId)).map(field=>{
    const row=native.get(field.fieldId);
    if(!row)throw new Error("Native chart field identity is incomplete.");
    return {id:field.fieldId,fields:withoutPosition(row)};
  });
  const expectedOptions={...options,multiseries:config.splitColumnId!==undefined,isXAxisUndefined:false};
  const optionsJson=JSON.stringify(expectedOptions);
  if(optionsJson.length>16_384)throw new Error("Native chart options exceed the metadata bound.");
  const optionsChanged=!isDeepStrictEqual(options,expectedOptions);
  return {chartConfig:{xColumnId:config.xColumnId,seriesColumnIds:[...config.seriesColumnIds],
    ...(config.splitColumnId!==undefined?{splitColumnId:config.splitColumnId}:{}),
    ...(config.labelColumnId!==undefined?{labelColumnId:config.labelColumnId}:{})},
    fields,retainedFields,options:expectedOptions,optionsJson,optionsChanged,
    changed:optionsChanged||fields.add.length>0||fields.removeFieldIds.length>0||fields.reposition.length>0};
}

export function verifyChartFieldPreservation(widget:ChartWidgetTarget,sectionFields:unknown,
  plan:ReturnType<typeof resolveChartConfigUpdate>):boolean {
  const native=nativeFieldRows(widget,sectionFields);
  return plan.retainedFields.every(row=>{
    const current=native.get(row.id);
    return current!==undefined&&isDeepStrictEqual(withoutPosition(current),row.fields);
  });
}
