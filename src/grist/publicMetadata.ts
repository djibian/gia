import { isNativePredicateName, projectNativePredicateTree } from "./nativePredicateProjection.js";
import { dropdownTextAstAgreement } from "./dropdownTextAstAgreement.js";
import type { GristPage, GristPageWidget } from "./documentUi.js";
import { stableVisibleColumnId } from "./referenceDisplay.js";
import { customViewOptions } from "./customWidgetSettings.js";
import { nativeDropdownConditionState, safeNativeFormText } from "./formInspection.js";
import {
  MAX_NORMALIZED_LAYOUT_DEPTH,
  MAX_NORMALIZED_LAYOUT_NODES
} from "./pageLayout.js";
import { MAX_WIDGET_SORT_COLUMNS } from "./widgetSort.js";

type JsonRecord = Record<string, unknown>;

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

function safeCompatibilityLayout(value: unknown): boolean {
  let visited = 0;
  const walk = (value: unknown, depth: number, root: boolean): boolean => {
    if (depth > MAX_NORMALIZED_LAYOUT_DEPTH || visited >= MAX_NORMALIZED_LAYOUT_NODES) {
      return false;
    }
    const node = record(value);
    if (!node) return false;
    visited += 1;
    const allowedKeys = root
      ? ["leaf", "children", "size", "collapsed"]
      : ["leaf", "children", "size"];
    if (Object.keys(node).some((key) => !allowedKeys.includes(key))) return false;
    if (
      node.size !== undefined &&
      (typeof node.size !== "number" || !Number.isFinite(node.size) || node.size < 0)
    ) return false;
    const hasLeaf = node.leaf !== undefined;
    const hasChildren = node.children !== undefined;
    if (hasLeaf === hasChildren) return false;
    if (hasLeaf && positiveInteger(node.leaf) === undefined) return false;
    if (hasChildren) {
      if (!Array.isArray(node.children) || (!root && node.children.length === 0)) return false;
      if (!node.children.every((child) => walk(child, depth + 1, false))) return false;
    }
    if (node.collapsed !== undefined && node.collapsed !== null) {
      if (!Array.isArray(node.collapsed)) return false;
      if (!node.collapsed.every((child) => {
        const leaf = record(child);
        return leaf?.children === undefined && walk(child, depth + 1, false);
      })) return false;
    }
    return true;
  };
  return walk(value, 0, true);
}

/** Conditional style helper references are private; expose presence, never IDs or formula text. */
function conditionalStyleRuleState(value: unknown): "protected" | "incomplete" | undefined {
  if (value === undefined) return undefined; // Absence in a response is not a native no-rules proof.
  if (!Array.isArray(value) || value[0] !== "L" || value.length > 33) return "incomplete";
  const refs = value.slice(1);
  if (refs.some(ref => positiveInteger(ref) === undefined) ||
      new Set(refs).size !== refs.length) return "incomplete";
  return refs.length ? "protected" : undefined;
}

type ColumnWidgetOptions =
  | { status: "absent" }
  | { status: "incomplete" }
  | { status: "parsed"; parsed: JsonRecord };

/** Parse once for independent, bounded Form, dropdown and style diagnostics. */
export function columnWidgetOptions(value: unknown): ColumnWidgetOptions {
  if (value === undefined || value === "") return { status: "absent" };
  if (typeof value !== "string" || value.length > 16_384) return { status: "incomplete" };
  try {
    const parsed = record(JSON.parse(value));
    if (parsed) return { status: "parsed", parsed };
  } catch { /* incomplete native options */ }
  return { status: "incomplete" };
}

/** Read-only column-level presence/quality signal. Native Form display filtering
 * is deliberately NOT inferred from a persisted dropdown condition. */
function columnDropdownConditionState(
  options: ColumnWidgetOptions
): "protected" | "incomplete" | undefined {
  if (options.status === "absent") return undefined;
  if (options.status === "incomplete") return "incomplete";
  if (!Object.prototype.hasOwnProperty.call(options.parsed, "dropdownCondition")) return undefined;
  return nativeDropdownConditionState(options.parsed.dropdownCondition);
}

/** Column-level native Form metadata is independent of any Form section.
 * This is only a safe option preview, never a complete rendering guarantee. */
function columnFormOptionsState(options: ColumnWidgetOptions): JsonRecord | undefined {
  if (options.status === "absent") return undefined;
  if (options.status === "incomplete") return { status: "incomplete" };
  const parsed = options.parsed;
  const keys = ["question", "formRequired", "formAcceptFromUrl"] as const;
  if (!keys.some(key => Object.prototype.hasOwnProperty.call(parsed, key))) return undefined;
  const { question, formRequired, formAcceptFromUrl } = parsed;
  if ((question !== undefined && typeof question !== "string") ||
      (formRequired !== undefined && typeof formRequired !== "boolean") ||
      (formAcceptFromUrl !== undefined && typeof formAcceptFromUrl !== "boolean")) {
    return { status: "incomplete" };
  }
  const safeQuestion = typeof question === "string"
    ? safeNativeFormText(question, 1000) : undefined;
  const protectedOptions = Object.keys(parsed).some(key => !keys.includes(key as typeof keys[number])) ||
    (safeQuestion !== undefined && typeof safeQuestion !== "string");
  return {
    status: protectedOptions ? "protected" : "supported",
    ...(safeQuestion !== undefined ? { question: safeQuestion } : {}),
    ...(typeof formRequired === "boolean" ? { required: formRequired } : {}),
    ...(typeof formAcceptFromUrl === "boolean" ? { acceptFromUrl: formAcceptFromUrl } : {})
  };
}

/** Native rulesOptions is a column style-option array, distinct from the
 * private helper-column references in fields.rules. Never project its content. */
function columnConditionalStyleOptionsState(
  options: ColumnWidgetOptions
): "protected" | "incomplete" | undefined {
  if (options.status === "absent") return undefined;
  if (options.status === "incomplete") return "incomplete";
  if (!Object.prototype.hasOwnProperty.call(options.parsed, "rulesOptions")) return undefined;
  const styles = options.parsed.rulesOptions;
  if (!Array.isArray(styles) || styles.length > 32 || styles.some(style => !record(style))) {
    return "incomplete";
  }
  return styles.length ? "protected" : undefined;
}

/** Read-only completeness of the native custom-widget configuration, not remote code. */
function customWidgetConfigurationStatus(
  widget: GristPageWidget
): "supported" | "protected" | "incomplete" | undefined {
  if (widget.type !== "custom") return undefined;
  if (widget.customWidgetSettingsNormalizationIncomplete || !widget.customWidgetSettings) {
    return "incomplete";
  }
  const outer = record(widget.options);
  const view = customViewOptions(widget.options);
  if (!outer || !view) return "incomplete";
  // Mode, URL, plugin options and future native attributes may affect behavior.
  // Their names and values must not be projected as a reconstructible config.
  if (Object.keys(outer).some(key => key !== "customView") ||
      Object.keys(view).some(key =>
        !["access", "widgetId", "columnsMapping"].includes(key))) {
    return "protected";
  }
  return "supported";
}

/** Keep legacy numeric layout detail without forwarding arbitrary metadata. */
export function projectPublicPage(page: GristPage) {
  const { widgets, layoutSpec, ...projected } = page;
  const safeLayout = layoutSpec !== undefined && safeCompatibilityLayout(layoutSpec);
  return {
    ...projected,
    ...(safeLayout ? { layoutSpec } : {}),
    ...(layoutSpec !== undefined && !safeLayout
      ? { compatibilityMetadataOmitted: true as const }
      : {})
  };
}

/** Full options remain internal for preservation and post-write verification. */
export function projectPublicWidget(widget: GristPageWidget) {
  const { options, layoutSpec, sortColRefs, formShareOptions,
    nativeCursorCycleEligible: _nativeCursorCycleEligible, ...projected } = widget;
  let omitted = false;
  let publicOptions: JsonRecord | undefined;
  if (options !== undefined) {
    const raw = record(options);
    if (!raw) {
      omitted = true;
    } else {
      publicOptions = {};
      for (const key of [
        "verticalGridlines", "horizontalGridlines", "zebraStripes", "rowNumbers"
      ] as const) {
        const value = widget.gridOptions?.[key];
        if (value !== undefined && raw[key] === value) publicOptions[key] = value;
      }
      const customView = customViewOptions(raw);
      if (customView && raw.customView !== undefined) {
        const safeView: JsonRecord = {};
        for (const key of ["access", "widgetId"] as const) {
          const value = widget.customWidgetSettings?.[key];
          if (value !== undefined && customView[key] === value) safeView[key] = value;
        }
        publicOptions.customView = safeView;
      }
      omitted = JSON.stringify(publicOptions) !== JSON.stringify(raw);
    }
  }
  const customWidgetStatus = customWidgetConfigurationStatus(widget);
  const safeLayout = layoutSpec !== undefined && safeCompatibilityLayout(layoutSpec);
  if (layoutSpec !== undefined && !safeLayout) omitted = true;
  const safeSort = Array.isArray(sortColRefs) &&
    sortColRefs.length <= MAX_WIDGET_SORT_COLUMNS &&
    sortColRefs.every((value) =>
      (typeof value === "number" && Number.isInteger(value) && value !== 0) ||
      (typeof value === "string" && /^-?[1-9]\d*(?::(?:emptyLast|naturalSort|orderByChoice)(?:;(?:emptyLast|naturalSort|orderByChoice))*)?$/.test(value))
    );
  if (sortColRefs !== undefined && !safeSort) omitted = true;
  return {
    ...projected,
    ...(publicOptions !== undefined ? { options: publicOptions } : {}),
    ...(customWidgetStatus ? { customWidgetConfiguration: { status: customWidgetStatus } } : {}),
    ...(safeLayout ? { layoutSpec } : {}),
    ...(safeSort ? { sortColRefs } : {}),
    ...(omitted ? { compatibilityMetadataOmitted: true as const } : {})
  };
}

/** Shared bounded projection: forward diagnostics and reverse operand inspection. */
export function projectColumnDropdownCondition(
  options: ColumnWidgetOptions, type: unknown,
  resolveDropdownField?: (base: unknown, field: string) => string | undefined
) {
  const dropdownCondition = columnDropdownConditionState(options);
  if (dropdownCondition) {
    const raw = options.status === "parsed" ? record(options.parsed.dropdownCondition) : null;
    let nativePredicate: unknown;
    let textAstAgreement: ReturnType<typeof dropdownTextAstAgreement> | "malformed" | undefined;
    const references = new Map<string, { role: "rec" | "choice"; tableId: string; columnId: string }>();
    if (dropdownCondition === "protected" && typeof raw?.parsed === "string" &&
        typeof type === "string" && /^(?:Ref|RefList):[A-Za-z][A-Za-z0-9_]*$/.test(type)) {
      try {
        const parsed: unknown = JSON.parse(raw.parsed);
        textAstAgreement = typeof raw.text === "string" && Array.isArray(parsed)
          ? dropdownTextAstAgreement(raw.text, parsed) : "malformed";
        nativePredicate = projectNativePredicateTree(parsed,
          name => name === "rec" || name === "choice",
          (base, field) => {
            const tableId = resolveDropdownField?.(base, field);
            if (tableId === undefined) return false;
            const role = isNativePredicateName(base, "rec") ? "rec" : "choice";
            references.set(JSON.stringify([role, tableId, field]), { role, tableId, columnId: field });
            return true;
          });
      } catch { nativePredicate = ["Unknown"]; textAstAgreement = "malformed"; }
    }
    return { status: dropdownCondition,
      ...(textAstAgreement !== undefined ? { textAstAgreement } : {}),
      ...(nativePredicate !== undefined ? { nativePredicate } : {}),
      ...(references.size > 0 ? { nativeDependencies: {
        basis: "persisted_ast" as const, references: [...references.values()]
      } } : {}) };
  }
  return undefined;
}

/** Resolve direct native rec/choice operands against already observed stable IDs. */
export function resolveDropdownFieldIdentity(
  columns: ReadonlyMap<string, ReadonlySet<string>>, owner: string,
  type: unknown, base: unknown, field: string
): string | undefined {
  const target = typeof type === "string" &&
    /^(?:Ref|RefList):([A-Za-z][A-Za-z0-9_]*)$/.exec(type)?.[1];
  if (!target || !columns.has(target)) return undefined;
  const context = isNativePredicateName(base, "rec") ? owner :
    isNativePredicateName(base, "choice") ? target : undefined;
  return context !== undefined && (field === "id" ||
    columns.get(context)?.has(field) === true) ? context : undefined;
}

function publicColumn(
  entry: unknown,
  visibleColumnId?: string,
  resolveDropdownField?: (base: unknown, field: string) => string | undefined
): { id: string; fields: JsonRecord } {
  const column = record(entry);
  const id = typeof column?.id === "string" ? column.id : undefined;
  const fields = record(column?.fields);
  if (!id?.trim() || !fields) {
    throw new Error("Unexpected Grist column metadata shape.");
  }

  const projected: JsonRecord = {};
  if (typeof fields.label === "string") projected.label = fields.label;
  if (typeof fields.type === "string") projected.type = fields.type;
  if (typeof fields.isFormula === "boolean") projected.isFormula = fields.isFormula;
  if (typeof fields.formula === "string") projected.formula = fields.formula;
  if (typeof fields.description === "string") projected.description = fields.description;
  if (typeof fields.widgetOptions === "string") projected.widgetOptions = fields.widgetOptions;
  const options = columnWidgetOptions(fields.widgetOptions);
  const formColumnOptions = columnFormOptionsState(options);
  if (formColumnOptions) projected.formColumnOptions = formColumnOptions;
  const dropdownCondition = projectColumnDropdownCondition(options, fields.type, resolveDropdownField);
  if (dropdownCondition) projected.dropdownCondition = dropdownCondition;
  const conditionalStyleRules = conditionalStyleRuleState(fields.rules);
  if (conditionalStyleRules) projected.conditionalStyleRules = { status: conditionalStyleRules };
  const conditionalStyleOptions = columnConditionalStyleOptionsState(options);
  if (conditionalStyleOptions) projected.conditionalStyleOptions = { status: conditionalStyleOptions };
  if (visibleColumnId !== undefined) projected.visibleColumnId = visibleColumnId;

  return { id, fields: projected };
}

function publicColumns(
  entries: unknown[],
  visibleColumnIdFor?: (entry: unknown) => string | undefined,
  resolveDropdownFieldFor?: (entry: unknown, base: unknown, field: string) => string | undefined
) {
  const seen = new Set<string>();
  return entries.map((entry) => {
    const column = publicColumn(entry, visibleColumnIdFor?.(entry),
      (base, field) => resolveDropdownFieldFor?.(entry, base, field));
    if (seen.has(column.id)) throw new Error("Ambiguous Grist column metadata IDs.");
    seen.add(column.id);
    return column;
  });
}

function tableEntries(value: unknown): unknown[] {
  const root = record(value);
  if (!root || !Array.isArray(root.tables)) {
    throw new Error("Unexpected Grist table metadata response shape.");
  }
  return root.tables;
}

function columnEntries(value: unknown): unknown[] {
  const root = record(value);
  if (!root || !Array.isArray(root.columns)) {
    throw new Error("Unexpected Grist column metadata response shape.");
  }
  return root.columns;
}

/**
 * Project Grist's intentionally open-ended table metadata response to the
 * bounded metadata contract exposed to models. Internal numeric metadata refs
 * remain available to bridge internals through the raw service path.
 */
export function projectPublicTables(value: unknown): unknown {
  const entries = tableEntries(value);
  const tableIdByRef = new Map<number, string>();
  const tableIds = new Set<string>();

  for (const entry of entries) {
    const table = record(entry);
    const id = typeof table?.id === "string" ? table.id : undefined;
    const fields = record(table?.fields);
    const tableRef = positiveInteger(fields?.tableRef);
    if (!id?.trim() || !fields) {
      throw new Error("Unexpected Grist table metadata shape.");
    }
    if (tableIds.has(id) || (tableRef !== undefined && tableIdByRef.has(tableRef))) throw new Error("Ambiguous Grist table metadata identities.");
    tableIds.add(id);
    if (tableRef !== undefined) tableIdByRef.set(tableRef, id);
  }

  const columnByRef = new Map<number, { tableId: string; id: string }>();
  for (const entry of entries) {
    const table = record(entry)!;
    const tableId = table.id as string;
    if (!Array.isArray(table.columns)) continue;
    for (const rawColumn of table.columns) {
      const column = record(rawColumn);
      const id = typeof column?.id === "string" ? column.id : undefined;
      const fields = record(column?.fields);
      const colRef = positiveInteger(fields?.colRef);
      if (!id?.trim() || !fields || !colRef || columnByRef.has(colRef)) {
        throw new Error("Ambiguous Grist expanded column metadata identities.");
      }
      columnByRef.set(colRef, { tableId, id });
    }
  }

  // Only project identifiers already present in the public expanded schema.
  const columnIdsByTable = new Map<string, Set<string>>();
  for (const { tableId, id } of columnByRef.values()) {
    const ids = columnIdsByTable.get(tableId) ?? new Set<string>();
    ids.add(id);
    columnIdsByTable.set(tableId, ids);
  }

  return {
    tables: entries.map((entry) => {
      const table = record(entry)!;
      const id = table.id as string;
      const fields = record(table.fields)!;
      const projected: JsonRecord = {};

      if (typeof fields.onDemand === "boolean") projected.onDemand = fields.onDemand;

      const summarySourceRef = positiveInteger(fields.summarySourceTable);
      if (summarySourceRef !== undefined) {
        projected.isSummary = true;
        const sourceId = tableIdByRef.get(summarySourceRef);
        if (sourceId !== undefined) projected.summarySourceTableId = sourceId;
      } else {
        projected.isSummary = false;
      }

      const columns = Array.isArray(table.columns)
        ? publicColumns(table.columns, (rawColumn) => {
            const column = record(rawColumn);
            const fields = record(column?.fields);
            return fields
              ? stableVisibleColumnId({ fields }, columnByRef)
              : undefined;
          }, (rawColumn, base, field) => {
            const type = record(record(rawColumn)?.fields)?.type;
            return resolveDropdownFieldIdentity(columnIdsByTable, id, type, base, field);
          })
        : undefined;

      return {
        id,
        fields: projected,
        ...(columns !== undefined ? { columns } : {})
      };
    })
  };
}

/** Project the public list_columns response without internal engine refs. */
export function projectPublicColumns(value: unknown): unknown {
  return { columns: publicColumns(columnEntries(value)) };
}
