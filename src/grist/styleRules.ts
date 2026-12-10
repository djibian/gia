import { isDeepStrictEqual } from "node:util";
import { FormulaInspector } from "./formulaInspector.js";
import { PUBLIC_FORMULA_COLUMN_ID } from "./columnFormulaReplacement.js";

type JsonRecord = Record<string, unknown>;
const MAX_OPTIONS = 16_384;
const MAX_FORMULA = 4096;
const COLOR = /^#[0-9A-Fa-f]{6}$/;
const IDENTIFIER = /^[A-Za-z][A-Za-z0-9_]*$/;

export interface ColumnStyleInput {
  conditionFormula: string;
  style: { fillColor?: string | undefined; textColor?: string | undefined; fontBold?: boolean | undefined };
}
export interface NativeStyleState {
  ownerRef: number;
  helperRef?: number;
  formula?: string;
  options: JsonRecord;
  existingStyle: JsonRecord;
}
function object(value: unknown): JsonRecord | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as JsonRecord : undefined;
}
function hasSupportedStyleAttributes(style: JsonRecord): boolean {
  return Object.entries(style).every(([key, value]) => key === "fontBold"
    ? typeof value === "boolean"
    : (key === "fillColor" || key === "textColor") && typeof value === "string" && COLOR.test(value));
}
function nativeRows(value: unknown, label: string, limit: number) {
  const records = object(value)?.records;
  if (!Number.isInteger(limit) || limit < 2 || !Array.isArray(records) || records.length >= limit) {
    throw new Error(label + " metadata unavailable or truncated.");
  }
  const seen = new Set<number>();
  return records.map(value => {
    const record = object(value);
    const id = record?.id;
    const fields = object(record?.fields);
    if (typeof id !== "number" || !Number.isInteger(id) || id < 1 || !fields || seen.has(id)) {
      throw new Error(label + " metadata malformed or censored.");
    }
    seen.add(id);
    return { id, fields };
  });
}
function parseOptions(value: unknown): JsonRecord {
  if (value === undefined || value === null || value === "") return {};
  if (typeof value !== "string" || value.length > MAX_OPTIONS) {
    throw new Error("Native style options unreadable or oversized.");
  }
  let parsed: unknown;
  try { parsed = JSON.parse(value) as unknown; }
  catch { throw new Error("Native style options malformed."); }
  const result = object(parsed);
  if (!result) throw new Error("Native style options not an object.");
  return result;
}

export const MAX_CONDITIONAL_STYLE_RULES = 8;
export interface NativeStyleSequence {
  ownerRef: number;
  options: JsonRecord;
  rules: Array<{ helperRef: number; formula: string; style: JsonRecord }>;
}

/** Shared verified native rule sequence, on either a column or a raw table section. */
function readVerifiedStyleSequence(
  ownerRef: number, rawRules: unknown, rawOptions: unknown,
  columns: ReturnType<typeof nativeRows>, tableRef: number, helperName: RegExp,
  preserveOpaque = false
): NativeStyleSequence {
  const refs = rawRules === null || rawRules === undefined
    ? [] : Array.isArray(rawRules) && rawRules[0] === "L" ? rawRules.slice(1) : undefined;
  if (!refs || refs.length > MAX_CONDITIONAL_STYLE_RULES || new Set(refs).size !== refs.length ||
      refs.some(ref => typeof ref !== "number" || !Number.isInteger(ref) || ref < 1)) {
    throw new Error("Native conditional style rule state is protected.");
  }
  const options = parseOptions(rawOptions);
  const rawStyles = options.rulesOptions;
  if (rawStyles !== undefined && (!Array.isArray(rawStyles) ||
      rawStyles.length > refs.length || rawStyles.some(item => !object(item)))) {
    throw new Error("Native conditional style options are protected.");
  }
  const styles: JsonRecord[] = Array.isArray(rawStyles) ? rawStyles as JsonRecord[] : [];
  if (!preserveOpaque && styles.some(style => !hasSupportedStyleAttributes(style))) {
    throw new Error("Unknown or malformed native style attributes are protected.");
  }
  const rules = refs.map((ref, index) => {
    const helpers = columns.filter(row => row.id === ref);
    const helper = helpers[0];
    if (helpers.length !== 1 || !helper ||
        helper.fields.parentId !== tableRef ||
        typeof helper.fields.colId !== "string" ||
        !helperName.test(helper.fields.colId) ||
        helper.fields.type !== "Any" || helper.fields.isFormula !== true ||
        typeof helper.fields.formula !== "string") {
      throw new Error("Native conditional style helper cannot be verified.");
    }
    return {
      helperRef: ref as number,
      formula: helper.fields.formula as string,
      style: styles[index] ?? {}
    };
  });
  return { ownerRef, options, rules };
}


type StyleOwner = {
  ref: number;
  fields: JsonRecord;
  optionsKey: "widgetOptions" | "options";
  tableRef: number;
  helperName: RegExp;
  columns: ReturnType<typeof nativeRows>;
};
const CELL_HELPER = /^gristHelper_ConditionalRule\d*$/;
const ROW_HELPER = /^gristHelper_RowConditionalRule\d*$/;

function resolveStyleOwners(
  tableResponse: unknown, columnResponse: unknown, sectionResponse: unknown,
  fieldResponse: unknown, tableId: string, columnId: string | undefined,
  widgetId: number | undefined, limit: number, ordinaryOnly=false
): { owner: StyleOwner; column?: StyleOwner; section?: ReturnType<typeof nativeRows>[number]; tables: ReturnType<typeof nativeRows> } {
  if (!IDENTIFIER.test(tableId) || (columnId !== undefined &&
      (!IDENTIFIER.test(columnId) || columnId.startsWith("gristHelper_")))) {
    throw new Error("Style target requires stable public table and column IDs.");
  }
  if (widgetId !== undefined && (columnId === undefined ||
      !Number.isSafeInteger(widgetId) || widgetId < 1)) {
    throw new Error("A widget style target requires a stable column and widget ID.");
  }
  const tables = nativeRows(tableResponse, "Table", limit);
  const matches = tables.filter(row => row.fields.tableId === tableId);
  if (matches.length !== 1) throw new Error("Style table identity missing or ambiguous.");
  const table = matches[0]!;
  if(ordinaryOnly&&table.fields.summarySourceTable!==0)
    throw new Error("Style owner set requires a verified ordinary table.");
  const columns = nativeRows(columnResponse, "Column", limit);
  const makeOwner = (row: typeof table, optionsKey: StyleOwner["optionsKey"], helperName: RegExp): StyleOwner =>
    ({ref: row.id, fields: row.fields, optionsKey, helperName, columns, tableRef: table.id});
  if (columnId !== undefined) {
    const matches = columns.filter(row => row.fields.parentId === table.id && row.fields.colId === columnId);
    if (matches.length !== 1) throw new Error("Style column identity missing or ambiguous.");
    const column = makeOwner(matches[0]!, "widgetOptions", CELL_HELPER);
    if (widgetId === undefined) return {owner: column, tables};
    const sections = nativeRows(sectionResponse, "Section", limit);
    const section = sections.find(row => row.id === widgetId && row.fields.tableRef === table.id);
    if (!section || typeof section.fields.parentId !== "number" || section.fields.parentId < 1 ||
        widgetId === table.fields.rawViewSectionRef) {
      throw new Error("Native style widget identity missing or ambiguous.");
    }
    const fields = nativeRows(fieldResponse, "Field", limit);
    const matchesField = fields.filter(row => row.fields.parentId === widgetId && row.fields.colRef === column.ref);
    if (matchesField.length !== 1) throw new Error("Native style field identity missing or ambiguous.");
    return {owner: makeOwner(matchesField[0]!, "widgetOptions", CELL_HELPER), column, section, tables};
  }
  const rawRef = table.fields.rawViewSectionRef;
  if (typeof rawRef !== "number" || !Number.isInteger(rawRef) || rawRef < 1) {
    throw new Error("Native raw view section is unavailable.");
  }
  const sections = nativeRows(sectionResponse, "Section", limit);
  const section = sections.find(row => row.id === rawRef && row.fields.tableRef === table.id);
  if (!section) throw new Error("Native raw view section is missing or ambiguous.");
  return {owner: makeOwner(section, "options", ROW_HELPER), tables};
}

/** Shared stable native section-field ownership and persisted presentation source. */
export function resolveFieldPresentation(metadata: StyleMetadata, tableId: string, columnId: string,
  widgetId: number, limit: number) {
  const {owner,column,section}=resolveStyleOwners(metadata.tables,metadata.columns,metadata.sections,
    metadata.fields,tableId,columnId,widgetId,limit);
  if (!column||!section) throw new Error("Native presentation field identity unavailable.");
  return {owner,column,section,source:fieldPresentationSource(owner.fields.widgetOptions)};
}
export function fieldPresentationSource(raw: unknown) {
  return raw===""||raw===null?"column" as const:typeof raw==="string"?"field" as const:"unknown" as const;
}

function requireStyleOwnerMetadata(owner: StyleOwner): void {
  if (!Object.hasOwn(owner.fields, "rules") || !Object.hasOwn(owner.fields, owner.optionsKey)) {
    throw new Error("Native style owner metadata incomplete.");
  }
}

function verifiedOwnerSequence(owner: StyleOwner, requireExplicitOwnerMetadata: boolean,
  preserveOpaque = false): NativeStyleSequence {
  if (requireExplicitOwnerMetadata) requireStyleOwnerMetadata(owner);
  return readVerifiedStyleSequence(owner.ref, owner.fields.rules, owner.fields[owner.optionsKey],
    owner.columns, owner.tableRef, owner.helperName, preserveOpaque);
}

/** Native column and raw-section writers retain the existing strict mutation boundary. */
export function readNativeColumnStyleSequence(
  tableResponse: unknown, columnResponse: unknown,
  tableId: string, columnId: string, limit: number, requireExplicitOwnerMetadata = false
): NativeStyleSequence {
  return verifiedOwnerSequence(resolveStyleOwners(tableResponse, columnResponse, undefined,
    undefined, tableId, columnId, undefined, limit).owner, requireExplicitOwnerMetadata);
}

export function readNativeRowStyleSequence(
  tableResponse: unknown, sectionResponse: unknown, columnResponse: unknown,
  tableId: string, limit: number, requireExplicitOwnerMetadata = false
): NativeStyleSequence {
  return verifiedOwnerSequence(resolveStyleOwners(tableResponse, columnResponse, sectionResponse,
    undefined, tableId, undefined, undefined, limit).owner, requireExplicitOwnerMetadata);
}

export type StyleOwnerKind = "column" | "raw_row" | "field";
export interface StyleTarget {
  tableId: string;
  columnId?: string | undefined;
  widgetId?: number | undefined;
}
/** A set selects distinct explicit owners; an empty selector is the raw-row owner. */
export function validStyleInspectionTargets(raw:unknown):raw is Omit<StyleTarget,"tableId">[] {
  if(!Array.isArray(raw)||raw.length<2||raw.length>8)return false;
  const seen=new Set<string>();
  return Array.from(raw).every(value=>{
    const target=object(value);
    if(!target||Object.keys(target).some(key=>key!=="columnId"&&key!=="widgetId"))return false;
    const {columnId,widgetId}=target;
    if(columnId!==undefined&&(typeof columnId!=="string"||!IDENTIFIER.test(columnId)||
      !PUBLIC_FORMULA_COLUMN_ID.test(columnId)))return false;
    if(widgetId!==undefined&&(columnId===undefined||typeof widgetId!=="number"||
      !Number.isSafeInteger(widgetId)||widgetId<1))return false;
    const key=JSON.stringify([columnId??null,widgetId??null]);
    if(seen.has(key))return false;
    seen.add(key);return true;
  });
}
export interface StyleMetadata {
  tables: unknown;
  columns: unknown;
  sections: unknown;
  fields: unknown;
}
export interface NativeStyleInput {
  fillColor?: string | undefined;
  textColor?: string | undefined;
  fontBold?: boolean | undefined;
  fontItalic?: boolean | undefined;
  fontUnderline?: boolean | undefined;
  fontStrikethrough?: boolean | undefined;
}
export type StylePatch =
  | {kind: "append" | "update"; conditionFormula: string; style: NativeStyleInput}
  | {kind: "replace_formula"; previousFormula: string; conditionFormula: string}
  | {kind: "move_before"; conditionFormula: string; beforeFormula: string | null}
  | {kind: "remove"; conditionFormula: string; confirmRemoveRule: true};
export type StyleIntent = StylePatch
  | ({kind: "legacy_upsert" | "legacy_update"} & ColumnStyleInput)
  | {kind: "legacy_reorder"; orderedFormulas: readonly string[]};

export function readStyleMutationState(metadata: StyleMetadata, target: StyleTarget,
  limit: number, preserveOpaque: boolean) {
  const {owner, column} = resolveStyleOwners(metadata.tables, metadata.columns,
    metadata.sections, metadata.fields, target.tableId, target.columnId, target.widgetId, limit);
  if (column && (typeof owner.fields.widgetOptions !== "string" || !owner.fields.widgetOptions)) {
    throw new Error("Style field inherits common settings; enable separate field settings natively before editing local styles.");
  }
  const kind: StyleOwnerKind = column ? "field" : target.columnId === undefined ? "raw_row" : "column";
  return {kind, tableRef: owner.tableRef,
    sequence: verifiedOwnerSequence(owner, true, preserveOpaque)};
}

/** Resolve exclusive ownership across all three native metadata tables. */
export function exclusiveStyleHelper(metadata: StyleMetadata, kind: StyleOwnerKind,
  ownerRef: number, tableRef: number, helperRef: number, limit: number): string {
  const columns = nativeRows(metadata.columns, "Column", limit);
  const sections = nativeRows(metadata.sections, "Section", limit);
  const fields = nativeRows(metadata.fields, "Field", limit);
  const helper = columns.find(row => row.id === helperRef);
  if (!helper || helper.fields.parentId !== tableRef ||
      typeof helper.fields.colId !== "string" ||
      !(kind === "raw_row" ? ROW_HELPER : CELL_HELPER).test(helper.fields.colId) ||
      helper.fields.type !== "Any" || helper.fields.isFormula !== true) {
    throw new Error("Native style helper identity cannot be verified.");
  }
  const groups = [["column", columns], ["raw_row", sections], ["field", fields]] as const;
  const owners: Array<{kind: StyleOwnerKind; ref: number}> = [];
  for (const [ownerKind, rows] of groups) {
    for (const row of rows) {
      if (!Object.hasOwn(row.fields, "rules")) throw new Error("Native style ownership metadata incomplete.");
      const rules = row.fields.rules;
      if (rules === null) continue;
      if (!Array.isArray(rules) || rules[0] !== "L" ||
          rules.slice(1).some(ref => !Number.isSafeInteger(ref) || ref < 1)) {
        throw new Error("Malformed or protected native style ownership.");
      }
      for (const ref of rules.slice(1)) {
        if (ref === helperRef) owners.push({kind:ownerKind,ref:row.id});
      }
    }
  }
  if (owners.length !== 1 || owners[0]?.kind !== kind || owners[0].ref !== ownerRef) {
    throw new Error("Native style helper has shared or foreign ownership.");
  }
  return helper.fields.colId;
}

export interface StyleMutationPlan {
  rules: NativeStyleSequence["rules"];
  options: JsonRecord;
  changed: boolean;
  add?: true;
  remove?: number;
  formula?: {helperRef: number; formula: string};
  reorder?: true;
}
function boundedFormula(formula: string): void {
  if (typeof formula !== "string" || !formula.trim() || formula.length > MAX_FORMULA || formula.includes("\0")) {
    throw new Error("Conditional style formula must be bounded, nonempty Grist Python.");
  }
}
function validatedNativeStyle(style: NativeStyleInput): JsonRecord {
  const input = object(style);
  if (!input || !Object.keys(input).length || Object.entries(input).some(([key,value]) =>
    !((FONT_STYLE_KEYS.has(key) && typeof value === "boolean") ||
      ((key === "fillColor" || key === "textColor") && typeof value === "string" && COLOR.test(value))))) {
    throw new Error("Conditional style attributes are invalid.");
  }
  return input;
}

/** One differential plan. Legacy intents preserve their narrower input semantics. */
export function planStyleMutation(sequence: NativeStyleSequence, intent: StyleIntent,
  legacy = false): StyleMutationPlan {
  const initial = sequence.rules;
  const unchanged = {rules:initial,options:sequence.options,changed:false};
  const finish = (rules: NativeStyleSequence["rules"], extra: Omit<StyleMutationPlan,"rules"|"options"|"changed"> = {},
    options: JsonRecord = {...sequence.options,rulesOptions:rules.map(rule => rule.style)}): StyleMutationPlan => {
    if (JSON.stringify(options).length > MAX_OPTIONS) throw new Error("Style options exceed the native bound.");
    return {rules,options,changed:!isDeepStrictEqual(rules,initial) || !isDeepStrictEqual(options,sequence.options),...extra};
  };
  if (!legacy && (initial.length > 0 && (!Array.isArray(sequence.options.rulesOptions) ||
      sequence.options.rulesOptions.length !== initial.length))) {
    throw new Error("Incomplete native pairing prevents a differential style mutation.");
  }
  const select = (formula: string) => {
    boundedFormula(formula);
    const matches = initial.filter(rule => rule.formula === formula);
    if (matches.length !== 1) throw new Error("Selected style formula is absent or ambiguous.");
    return matches[0]!;
  };
  if (intent.kind === "legacy_upsert" && initial.length <= 1) {
    const rule = initial[0];
    const plan = planColumnStyle({ownerRef:sequence.ownerRef,options:sequence.options,
      existingStyle:rule?.style ?? {},...(rule ? {helperRef:rule.helperRef,formula:rule.formula} : {})},intent);
    if (!plan.changed) return unchanged;
    return finish([{helperRef:rule?.helperRef ?? 0,formula:intent.conditionFormula,
      style:(plan.options.rulesOptions as JsonRecord[])[0]!}],
      rule ? (rule.formula===intent.conditionFormula?{}:{formula:{helperRef:rule.helperRef,formula:intent.conditionFormula}}) : {add:true},plan.options);
  }
  if (intent.kind === "legacy_update" || intent.kind === "legacy_upsert") {
    const plan = planExistingColumnStyleUpdate(sequence,intent.conditionFormula,intent.style);
    if (!plan.changed) return unchanged;
    const styles = plan.options!.rulesOptions as JsonRecord[];
    return finish(initial.map((rule,i)=>({...rule,style:styles[i]!})),{},plan.options!);
  }
  if (intent.kind === "legacy_reorder") {
    const plan = planReorderRowStyleRules(sequence,intent.orderedFormulas);
    return plan.changed ? finish(plan.rules!,{reorder:true},plan.options!) : unchanged;
  }
  if (intent.kind === "append") {
    boundedFormula(intent.conditionFormula);
    const style = validatedNativeStyle(intent.style);
    if (legacy) {
      const plan = planAppendColumnStyleRule(sequence,intent as ColumnStyleInput);
      if (!plan.changed) return unchanged;
      return finish([...initial,{helperRef:0,formula:intent.conditionFormula,
        style:(plan.options!.rulesOptions as JsonRecord[]).at(-1)!}],{add:true},plan.options!);
    }
    const matches = initial.filter(rule => rule.formula === intent.conditionFormula);
    if (matches.length) {
      if (matches.length === 1 && isDeepStrictEqual(matches[0]!.style,style)) return unchanged;
      throw new Error("Conditional style formula already exists or is ambiguous.");
    }
    if (initial.length >= MAX_CONDITIONAL_STYLE_RULES) throw new Error("Conditional style rule count exceeds the bounded maximum.");
    return finish([...initial,{helperRef:0,formula:intent.conditionFormula,style}],{add:true});
  }
  if (intent.kind === "update") {
    const rule = select(intent.conditionFormula);
    const style = {...rule.style,...validatedNativeStyle(intent.style)};
    return finish(initial.map(item=>item === rule ? {...item,style} : item));
  }
  if (intent.kind === "replace_formula") {
    boundedFormula(intent.conditionFormula);
    if (legacy) {
      const plan = planExistingStyleFormulaReplacement(sequence,intent.previousFormula,intent.conditionFormula);
      return plan.changed ? finish(plan.rules,{formula:{helperRef:plan.helperRef,formula:intent.conditionFormula}},
        sequence.options) : unchanged;
    }
    const rule = select(intent.previousFormula);
    if (rule.formula === intent.conditionFormula) return unchanged;
    if (initial.some(item=>item.formula===intent.conditionFormula)) throw new Error("Replacement conditional formula already exists.");
    return finish(initial.map(item=>item===rule?{...item,formula:intent.conditionFormula}:item),
      {formula:{helperRef:rule.helperRef,formula:intent.conditionFormula}},sequence.options);
  }
  if (intent.kind === "remove") {
    if (intent.confirmRemoveRule !== true) throw new Error("Explicit style-rule removal confirmation required.");
    if (legacy) {
      const plan=planRemoveColumnStyleRule(sequence,intent.conditionFormula);
      return finish(plan.remainingRules,{remove:plan.helperRef},plan.options);
    }
    const rule=select(intent.conditionFormula);
    return finish(initial.filter(item=>item!==rule),{remove:rule.helperRef});
  }
  if (intent.kind === "move_before") {
    const rule=select(intent.conditionFormula);
    const anchor=intent.beforeFormula===null?undefined:select(intent.beforeFormula);
    if (anchor===rule) throw new Error("A style rule cannot be moved before itself.");
    const remaining=initial.filter(item=>item!==rule);
    remaining.splice(anchor ? remaining.indexOf(anchor) : remaining.length,0,rule);
    return isDeepStrictEqual(remaining,initial) ? unchanged : finish(remaining,{reorder:true});
  }
  throw new Error("Unsupported native style intention.");
}

const MAX_INSPECTED_STYLE_RULES = 20;
const FONT_STYLE_KEYS = new Set(["fontBold", "fontItalic", "fontUnderline", "fontStrikethrough"]);

/** A read projection is intentionally independent of the writable subset.
 * Unknown helper identities, option keys and values never cross the boundary. */
function observeStyleOwner(owner: StyleOwner, analyze?: (formula: string) => unknown,
  helperByRef?: ReadonlyMap<number, StyleOwner["columns"][number]>,
  onFormulaLimit?: () => void) {
  requireStyleOwnerMetadata(owner);
  const rawRules = owner.fields.rules;
  const refs = rawRules === null || rawRules === undefined ? [] :
    Array.isArray(rawRules) && rawRules[0] === "L" ? rawRules.slice(1) : undefined;
  if (!refs) return {rules: [], persistedStyleVerified: false, status: "incomplete" as const};
  let rawStyles: unknown;
  let optionsReadable = true;
  try { rawStyles = parseOptions(owner.fields[owner.optionsKey]).rulesOptions; }
  catch { optionsReadable = false; }
  const styles = Array.isArray(rawStyles) ? rawStyles : undefined;
  const paired = optionsReadable && (styles ? styles.length === refs.length : rawStyles === undefined && refs.length === 0);
  let complete = paired && refs.length <= MAX_INSPECTED_STYLE_RULES;
  const seen = new Set<unknown>();
  const rules = refs.slice(0, MAX_INSPECTED_STYLE_RULES).map((ref, index) => {
    const helper = helperByRef ? helperByRef.get(ref as number) : owner.columns.find(row => row.id === ref);
    const formula = helper?.fields.formula;
    const validHelper = typeof ref === "number" && Number.isSafeInteger(ref) && ref > 0 &&
      helper?.fields.parentId === owner.tableRef && typeof helper.fields.colId === "string" &&
      owner.helperName.test(helper.fields.colId) && helper.fields.type === "Any" &&
      helper.fields.isFormula === true && typeof formula === "string";
    if (validHelper && formula.length > MAX_FORMULA) onFormulaLimit?.();
    const validFormula = validHelper && !!formula.trim() && formula.length <= MAX_FORMULA && !formula.includes("\0");
    const rawStyle = object(styles?.[index]);
    const style: JsonRecord = {};
    if (rawStyle) {
      for (const [key, value] of Object.entries(rawStyle)) {
        if ((FONT_STYLE_KEYS.has(key) && typeof value === "boolean") ||
            ((key === "fillColor" || key === "textColor") && typeof value === "string" && COLOR.test(value))) {
          style[key] = value;
        }
      }
    }
    const duplicate = seen.has(ref);
    seen.add(ref);
    const verified = validFormula && !!rawStyle && Object.keys(style).length > 0 &&
      Object.keys(style).length === Object.keys(rawStyle).length && !duplicate;
    if (!verified) complete = false;
    return {
      ...(validFormula ? {conditionFormula: formula, ...(analyze ? {dependencyAnalysis: analyze(formula as string)} : {})} : {}),
      ...(rawStyle ? {style} : {}),
      ...(!verified ? {status: "protected" as const} : {})
    };
  });
  return {rules, persistedStyleVerified: complete,
    ...(!complete ? {status: "incomplete" as const, ruleCount: refs.length} : {}),
    ...(refs.length > MAX_INSPECTED_STYLE_RULES ? {truncated: true as const} : {})};
}

type StyleFormulaVisitor<T> = (owner:T, observation:ReturnType<typeof observeStyleOwner>,
  formulaLimitReached:boolean)=>void;

/** Same observation for all verified native owner kinds, with indexed helpers. */
function visitStyleOwner<T>(identity:T,owner:StyleOwner,
  byRef:ReadonlyMap<number,StyleOwner["columns"][number]>,visit:StyleFormulaVisitor<T>):boolean {
  if(!Object.hasOwn(owner.fields,"rules")||!Object.hasOwn(owner.fields,owner.optionsKey)) return false;
  let formulaLimitReached=false;
  const observation=observeStyleOwner(owner,undefined,byRef,()=>{formulaLimitReached=true;});
  visit(identity,observation,formulaLimitReached);
  return true;
}

/** Verify public column identity against the same strict helper inventory. */
function styleColumnInventory(nativeColumns:unknown,limit:number) {
  const columns = nativeRows(nativeColumns,"Column",Math.min(limit,5000));
  const byRef = new Map(columns.map(row=>[row.id,row]));
  const counts = new Map<string,number>();
  for (const row of columns) {
    const {parentId,colId}=row.fields;
    if (typeof parentId !== "number" || typeof colId !== "string") continue;
    const key=JSON.stringify([parentId,colId]);
    counts.set(key,(counts.get(key)??0)+1);
  }
  const resolve=(tableRef:number,columnRef:number,columnId:string)=>{
    const row=byRef.get(columnRef);
    return row&&row.fields.parentId===tableRef&&row.fields.colId===columnId&&
      counts.get(JSON.stringify([tableRef,columnId]))===1?row:undefined;
  };
  return {columns,byRef,resolve};
}

/** Internal batched common-owner observation. Private helper identities stay internal. */
export function visitCommonStyleFormulas(
  nativeColumns:unknown,limit:number,
  owners:Iterable<{tableId:string;columnId:string;tableRef:number;columnRef:number}>,
  visit:StyleFormulaVisitor<{tableId:string;columnId:string}>
):boolean {
  const {columns,byRef,resolve}=styleColumnInventory(nativeColumns,limit);
  let incomplete=false;
  for(const {tableId,columnId,tableRef,columnRef} of owners) {
    const row=resolve(tableRef,columnRef,columnId);
    if(!row) {incomplete=true;continue;}
    const owner:StyleOwner={ref:row.id,fields:row.fields,optionsKey:"widgetOptions",
      tableRef,helperName:CELL_HELPER,columns};
    if(!visitStyleOwner({tableId,columnId},owner,byRef,visit)) incomplete=true;
  }
  return incomplete;
}

/** The caller supplies unambiguous navigable field owners from the native UI
 * inventory. Recheck the stable column against the strict helper inventory.
 * Inherited common settings are not independent local definitions. */
export function visitFieldStyleFormulas<T extends {tableId:string;columnId:string;widgetId:number}>(
  nativeColumns:unknown,limit:number,
  owners:Iterable<{owner:T;tableRef:number;columnRef:number;row:{id:number;fields:JsonRecord}}>,
  visit:StyleFormulaVisitor<T>):boolean {
  const {columns,byRef,resolve}=styleColumnInventory(nativeColumns,limit);
  let incomplete=false;
  for(const {owner,tableRef,columnRef,row} of owners) {
    if(!resolve(tableRef,columnRef,owner.columnId)||row.fields.parentId!==owner.widgetId||
        row.fields.colRef!==columnRef) {incomplete=true;continue;}
    const source=fieldPresentationSource(row.fields.widgetOptions);
    if(source==="column") {
      // Unexpected independent helper pointers in inherited settings are not
      // evidence of an active local rule; flag rather than attribute them.
      const rules=row.fields.rules;
      if(rules!==null&&!(Array.isArray(rules)&&rules.length===1&&rules[0]==="L"))
        incomplete=true;
      continue;
    }
    if(source!=="field") {incomplete=true;continue;}
    const local:StyleOwner={ref:row.id,fields:row.fields,optionsKey:"widgetOptions",
      tableRef,helperName:CELL_HELPER,columns};
    if(!visitStyleOwner(owner,local,byRef,visit)) incomplete=true;
  }
  return incomplete;
}

/** Raw-row identity comes only from native table/raw-section provenance,
 * not visible grid names, page membership or arbitrary section rule pointers. */
export function visitRawRowStyleFormulas(nativeTables:unknown,nativeColumns:unknown,
  nativeSections:unknown,limit:number,
  owners:Iterable<{tableId:string;tableRef:number}>,visit:StyleFormulaVisitor<{tableId:string}>):boolean {
  const bound=Math.min(limit,5000);
  const tables=nativeRows(nativeTables,"Table",bound);
  const sections=nativeRows(nativeSections,"Section",bound);
  const columns=nativeRows(nativeColumns,"Column",bound);
  const tableByRef=new Map(tables.map(row=>[row.id,row]));
  const sectionByRef=new Map(sections.map(row=>[row.id,row]));
  const byRef=new Map(columns.map(row=>[row.id,row]));
  const tableCounts=new Map<unknown,number>(),rawCounts=new Map<unknown,number>();
  for(const row of tables) {
    const {tableId,rawViewSectionRef}=row.fields;
    tableCounts.set(tableId,(tableCounts.get(tableId)??0)+1);
    rawCounts.set(rawViewSectionRef,(rawCounts.get(rawViewSectionRef)??0)+1);
  }
  let incomplete=false;
  for(const {tableId,tableRef} of owners) {
    const table=tableByRef.get(tableRef);
    const raw=table?.fields.rawViewSectionRef;
    const section=typeof raw==="number"&&Number.isSafeInteger(raw)&&raw>0?sectionByRef.get(raw):undefined;
    if(!table||table.fields.tableId!==tableId||tableCounts.get(tableId)!==1||
      rawCounts.get(raw)!==1||!section||section.fields.tableRef!==tableRef||
      section.fields.parentId!==0) {incomplete=true;continue;}
    const owner:StyleOwner={ref:section.id,fields:section.fields,optionsKey:"options",
      tableRef,helperName:ROW_HELPER,columns};
    if(!visitStyleOwner({tableId},owner,byRef,visit)) incomplete=true;
  }
  return incomplete;
}

export function inspectNativeStyleRules(
  tableResponse: unknown, columnResponse: unknown, sectionResponse: unknown,
  fieldResponse: unknown, tableId: string, columnId: string | undefined,
  widgetId: number | undefined, limit: number, includeDependencies = false, ordinaryOnly=false
) {
  const {owner, column, tables} = resolveStyleOwners(tableResponse, columnResponse,
    sectionResponse, fieldResponse, tableId, columnId, widgetId, limit, ordinaryOnly);
  const inspector = new FormulaInspector();
  // Only public stable schema identities enter the advisory lexical inspector.
  const schema = includeDependencies ? tables.flatMap(table => {
    const id = table.fields.tableId;
    if (typeof id !== "string" || !IDENTIFIER.test(id)) return [];
    return [{id, columns: owner.columns.flatMap(row => {
      const colId = row.fields.colId, type = row.fields.type;
      return row.fields.parentId === table.id && typeof colId === "string" &&
        IDENTIFIER.test(colId) && !colId.startsWith("gristHelper_") &&
        typeof type === "string" && /^[A-Za-z][A-Za-z0-9_]*(?::[A-Za-z][A-Za-z0-9_]*)?$/.test(type)
        ? [{id: colId, type}] : [];
    })}];
  }) : [];
  const analyze = includeDependencies ? (formula: string) =>
    inspector.inspect(formula, schema.find(table => table.id === tableId)?.columns ?? [], schema) : undefined;
  const observation = observeStyleOwner(owner, analyze);
  if (!column) return observation;
  // Grist uses the column options when the field's persisted options are empty.
  // This is a persisted source, not a claim about a transient client transform.
  const raw = owner.fields.widgetOptions;
  const source = fieldPresentationSource(raw);
  return {...observation, source,
    ...(source === "column" ? {inherited: observeStyleOwner(column, analyze)} : {})};
}

/** Internal native helper selection for an Owner-authorized, row-bounded calculation read.
 * Field selection follows persisted common/local settings, never a transient client transform. */
export function styleCalculationTargets(metadata:StyleMetadata,target:StyleTarget,limit:number) {
  const resolved=resolveStyleOwners(metadata.tables,metadata.columns,metadata.sections,
    metadata.fields,target.tableId,target.columnId,target.widgetId,limit);
  let owner=resolved.owner;
  let source:StyleOwnerKind=resolved.column?"field":target.columnId===undefined?"raw_row":"column";
  requireStyleOwnerMetadata(owner);
  if (resolved.column) {
    const raw=owner.fields.widgetOptions;
    const persistedSource=fieldPresentationSource(raw);
    if (persistedSource==="column") {owner=resolved.column;source="column";}
    else if (persistedSource==="unknown") return undefined;
  }
  requireStyleOwnerMetadata(owner);
  const rules=owner.fields.rules;
  const refs=rules===null?[]:Array.isArray(rules)&&rules[0]==="L"?rules.slice(1):undefined;
  if (!refs || refs.length>MAX_INSPECTED_STYLE_RULES) return undefined;
  const helperIds=refs.map(ref=>{
    const helper=owner.columns.find(row=>row.id===ref);
    const colId=helper?.fields.colId;
    return helper?.fields.parentId===owner.tableRef && typeof colId==="string" &&
      owner.helperName.test(colId) && helper.fields.type==="Any" && helper.fields.isFormula===true &&
      typeof helper.fields.formula==="string" && helper.fields.formula.trim().length>0
      ? colId : undefined;
  });
  return {source,helperIds};
}

/** Reorder existing raw-table styles only; formula is an exact stable selector.
 * Pair helper refs with colors so priority changes cannot silently swap styling. */
export function planReorderRowStyleRules(
  sequence: NativeStyleSequence, orderedFormulas: readonly string[]
): {
  changed: boolean;
  rules?: NativeStyleSequence["rules"];
  refs?: number[];
  options?: JsonRecord;
  optionsJson?: string;
} {
  const current = sequence.rules;
  if (!Array.isArray(orderedFormulas) || current.length < 2 ||
      current.length > MAX_CONDITIONAL_STYLE_RULES ||
      orderedFormulas.length !== current.length ||
      orderedFormulas.some(formula =>
        typeof formula !== "string" || !formula.trim() ||
        formula.length > MAX_FORMULA || formula.includes("\0")) ||
      new Set(orderedFormulas).size !== orderedFormulas.length ||
      new Set(current.map(rule => rule.formula)).size !== current.length ||
      current.some(rule => !rule.formula.trim() || !Object.keys(rule.style).length)) {
    throw new Error("Row-style reorder requires exactly the complete unique configured rule sequence.");
  }
  const byFormula = new Map(current.map(rule => [rule.formula, rule] as const));
  const rules = orderedFormulas.map(formula => byFormula.get(formula));
  if (rules.some(rule => !rule)) {
    throw new Error("Row-style reorder contains an absent native predicate.");
  }
  const ordered = rules as NativeStyleSequence["rules"];
  const changed = ordered.some((rule, index) => rule.helperRef !== current[index]!.helperRef);
  if (!changed) return { changed: false };
  const options = { ...sequence.options, rulesOptions: ordered.map(rule => rule.style) };
  const optionsJson = JSON.stringify(options);
  if (optionsJson.length > MAX_OPTIONS) throw new Error("Reordered row style options exceed the native bound.");
  return { changed: true, rules: ordered, refs: ordered.map(rule => rule.helperRef), options, optionsJson };
}

/** Both native column and raw-row style owners have identical paired rule semantics. */
export const planReorderColumnStyleRules = planReorderRowStyleRules;


/** Drop one uniquely selected rule from a verified native column owner.
 * Keep all remaining helper/style pairs, including an empty sequence. */
export function planRemoveColumnStyleRule(
  sequence: NativeStyleSequence, conditionFormula: string
): { helperRef: number; remainingRules: NativeStyleSequence["rules"];
     options: JsonRecord; optionsJson: string } {
  if (typeof conditionFormula !== "string" || !conditionFormula.trim() ||
      conditionFormula.length > MAX_FORMULA || conditionFormula.includes("\0") ||
      sequence.rules.length < 1 || sequence.rules.length > MAX_CONDITIONAL_STYLE_RULES ||
      new Set(sequence.rules.map(rule => rule.helperRef)).size !== sequence.rules.length ||
      new Set(sequence.rules.map(rule => rule.formula)).size !== sequence.rules.length ||
      sequence.rules.some(rule => !rule.formula.trim() || !Object.keys(rule.style).length)) {
    throw new Error("Style deletion requires one to eight complete, unique native rules.");
  }
  const matched = sequence.rules.filter(rule => rule.formula === conditionFormula);
  if (matched.length !== 1) {
    throw new Error("Selected style rule formula is absent or ambiguous.");
  }
  const helperRef = matched[0]!.helperRef;
  const remainingRules = sequence.rules.filter(rule => rule.helperRef !== helperRef);
  const options = { ...sequence.options, rulesOptions: remainingRules.map(rule => rule.style) };
  const optionsJson = JSON.stringify(options);
  if (optionsJson.length > MAX_OPTIONS) throw new Error("Remaining native style options exceed the bound.");
  return { helperRef, remainingRules, options, optionsJson };
}

/** Column and raw-row owners share the paired removal planner. */
export const planRemoveRowStyleRule = planRemoveColumnStyleRule;

/** Change only a uniquely identified native rule's predicate, never its helper, colors or order. */
export function planExistingStyleFormulaReplacement(
  sequence: NativeStyleSequence, previousFormula: string, conditionFormula: string
): { changed: boolean; helperRef: number; rules: NativeStyleSequence["rules"] } {
  for (const formula of [previousFormula, conditionFormula]) {
    if (typeof formula !== "string" || !formula.trim() ||
        formula.length > MAX_FORMULA || formula.includes("\0")) {
      throw new Error("Conditional style formula must be bounded, nonempty Grist Python.");
    }
  }
  if (sequence.rules.some(rule =>
    !rule.formula.trim() || Object.keys(rule.style).length === 0)) {
    throw new Error("Native style rule is incomplete; refusing formula replacement.");
  }
  const matches = sequence.rules.filter(rule => rule.formula === previousFormula);
  if (matches.length !== 1) {
    throw new Error("Previous conditional style formula is absent or ambiguous.");
  }
  if (conditionFormula !== previousFormula &&
      sequence.rules.some(rule => rule.formula === conditionFormula)) {
    throw new Error("Replacement conditional style formula already belongs to another rule.");
  }
  const helperRef = matches[0]!.helperRef;
  return {
    changed: previousFormula !== conditionFormula,
    helperRef,
    rules: sequence.rules.map(rule =>
      rule.helperRef === helperRef ? { ...rule, formula: conditionFormula } : rule)
  };
}

/** Preserve old one-rule semantics, including refusing any native multi-rule target. */
export function readNativeColumnStyle(
  tableResponse: unknown, columnResponse: unknown,
  tableId: string, columnId: string, limit: number
): NativeStyleState {
  const sequence = readNativeColumnStyleSequence(
    tableResponse, columnResponse, tableId, columnId, limit
  );
  if (sequence.rules.length > 1) {
    throw new Error("Existing conditional style rule state is protected.");
  }
  const rule = sequence.rules[0];
  return {
    ownerRef: sequence.ownerRef,
    ...(rule ? { helperRef: rule.helperRef, formula: rule.formula } : {}),
    options: sequence.options, existingStyle: rule?.style ?? {}
  };
}


/** Modify the style of exactly one existing formula without changing helper identity or order. */
export function planExistingColumnStyleUpdate(
  sequence: NativeStyleSequence, conditionFormula: string, style: ColumnStyleInput["style"]
): { changed: boolean; options?: JsonRecord; widgetOptions?: string } {
  if (sequence.rules.some(rule => !rule.formula.trim() || !Object.keys(rule.style).length)) {
    throw new Error("An existing conditional style is incomplete; refusing update.");
  }
  const matches = sequence.rules.flatMap((rule, index) =>
    rule.formula === conditionFormula ? [index] : []);
  if (matches.length !== 1) {
    throw new Error("Conditional style formula is absent or ambiguous; select an existing unique formula.");
  }
  const index = matches[0]!;
  const existingStyle = sequence.rules[index]!.style;
  const validated = planColumnStyle(
    { ownerRef: sequence.ownerRef, options: {}, existingStyle }, { conditionFormula, style }
  );
  const wanted = (validated.options.rulesOptions as JsonRecord[])[0]!;
  if (isDeepStrictEqual(existingStyle, wanted)) return { changed: false };
  const options: JsonRecord = {
    ...sequence.options,
    rulesOptions: sequence.rules.map((rule, i) => i === index ? wanted : rule.style)
  };
  const widgetOptions = JSON.stringify(options);
  if (widgetOptions.length > MAX_OPTIONS) throw new Error("Conditional style options exceed the native bound.");
  return { changed: true, options, widgetOptions };
}

export function planAppendColumnStyleRule(
  sequence: NativeStyleSequence, input: ColumnStyleInput
): { changed: boolean; options?: JsonRecord; widgetOptions?: string } {
  const validated = planColumnStyle(
    { ownerRef: sequence.ownerRef, options: {}, existingStyle: {} }, input
  );
  const style = (validated.options.rulesOptions as JsonRecord[])[0]!;
  if (sequence.rules.some(rule => !rule.formula.trim() || Object.keys(rule.style).length === 0)) {
    throw new Error("An existing conditional style is unconfigured; refusing append.");
  }
  for (const rule of sequence.rules) {
    if (rule.formula === input.conditionFormula) {
      if (isDeepStrictEqual(rule.style, style)) return { changed: false };
      throw new Error("Existing conditional style has the same formula but different attributes.");
    }
  }
  if (sequence.rules.length >= MAX_CONDITIONAL_STYLE_RULES) {
    throw new Error("Conditional style rule count exceeds the bounded maximum.");
  }
  const options: JsonRecord = {
    ...sequence.options,
    rulesOptions: [...sequence.rules.map(rule => rule.style), style]
  };
  const widgetOptions = JSON.stringify(options);
  if (widgetOptions.length > MAX_OPTIONS) {
    throw new Error("Conditional style options exceed the native payload bound.");
  }
  return { changed: true, options, widgetOptions };
}

export function planColumnStyle(state: NativeStyleState, input: ColumnStyleInput) {
  const { conditionFormula, style } = input;
  if (typeof conditionFormula !== "string" || !conditionFormula.trim() ||
      conditionFormula.length > MAX_FORMULA || conditionFormula.includes("\0")) {
    throw new Error("Conditional style formula must be bounded, nonempty Grist Python.");
  }
  if (!object(style) || !Object.keys(style).length || !hasSupportedStyleAttributes(style)) {
    throw new Error("Conditional style requires #RRGGBB colors or a boolean fontBold.");
  }
  const previous = state.existingStyle;
  const wanted = style.fillColor === undefined && style.textColor === undefined
    ? { ...previous, ...style }
    : { ...(typeof previous.fontBold === "boolean" ? { fontBold: previous.fontBold } : {}), ...style };
  const options = { ...state.options, rulesOptions: [wanted] };
  const widgetOptions = JSON.stringify(options);
  if (widgetOptions.length > MAX_OPTIONS) throw new Error("Style options exceed native bound.");
  return {
    changed: state.helperRef === undefined || state.formula !== conditionFormula ||
      !isDeepStrictEqual(state.existingStyle, wanted),
    options, widgetOptions
  };
}
