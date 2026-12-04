import {
  normalizeCardLayout,
  type NormalizedCardLayout
} from "./cardLayout.js";
import {
  canonicalWidgetType,
  normalizeCalendarConfig,
  type NormalizedCalendarConfig
} from "./calendarConfig.js";
import {
  normalizeCustomWidgetSettings,
  type NormalizedCustomWidgetSettings
} from "./customWidgetSettings.js";
import {
  normalizeGridOptions, inspectFrozenColumns, inspectGridRowHeight,
  type NormalizedGridOptions
} from "./gridOptions.js";
import {
  directSelectByValidator,
  discoverColumnSelectByOptions,
  type ColumnSelectByInput
} from "./selectBy.js";
import { GristApiError } from "./client.js";
import type { SummaryDrillDownGroups } from "./summaryTables.js";
import { inspectNativeForm, nativeDropdownConditionState } from "./formInspection.js";
import { tableColumnMaps } from "./tableColumnMaps.js";
import {
  normalizePageLayout,
  type NormalizedPageLayout
} from "./pageLayout.js";
import { normalizeExistingSelectBy } from "./selectByContext.js";
import { projectPublicPage, projectPublicWidget } from "./publicMetadata.js";
import {
  normalizeWidgetSort,
  type WidgetSortInput
} from "./widgetSort.js";
import {
  existingWidgetFields,
  normalizeWidgetFields,
  type NormalizedWidgetField
} from "./widgetFields.js";
import { normalizeChartConfig, normalizeChartAppearance, type ChartConfigInput, type ChartAppearanceInput } from "./chartConfig.js";
import {
  normalizeWidgetFilters,
  type NormalizedWidgetFilter
} from "./widgetFilters.js";

type JsonRecord = Record<string, unknown>;

interface MetaRecord {
  id: number;
  fields: JsonRecord;
}

export interface GristPageWidget {
  id: number;
  pageId: number;
  tableRef: number;
  tableId?: string;
  /** Internal evidence for native ordinary-table cursor cycles; never projected. */
  nativeCursorCycleEligible?: true;
  type: string;
  title: string;
  description?: string;
  chartType?: string;
  chartConfig?: ChartConfigInput;
  chartConfigNormalizationIncomplete?: true;
  chartAppearance?: ChartAppearanceInput;
  chartAppearanceNormalizationIncomplete?: true;
  options?: unknown;
  layoutSpec?: unknown;
  formShareOptions?: unknown;
  sortColRefs?: unknown;
  sort?: WidgetSortInput[];
  sortNormalizationIncomplete?: boolean;
  selectBy?: {
    sourceSectionId: number;
    sourceColumnRef?: number;
    targetColumnRef?: number;
  };
  selectByNormalized?: ColumnSelectByInput;
  selectByNormalizationIncomplete?: boolean;
  customWidgetSettings?: NormalizedCustomWidgetSettings;
  customWidgetSettingsNormalizationIncomplete?: true;
  calendarConfig?: NormalizedCalendarConfig;
  calendarConfigNormalizationIncomplete?: true;
  gridOptions?: NormalizedGridOptions;
  gridOptionsNormalizationIncomplete?: true;
  visibleFields?: NormalizedWidgetField[];
  visibleFieldsNormalizationIncomplete?: true;
  cardLayout?: NormalizedCardLayout;
  cardLayoutNormalizationIncomplete?: true;
  filters?: NormalizedWidgetFilter[];
  protectedFilterColumnIds?: string[];
  filtersNormalizationIncomplete?: true;
}

export interface GristPage {
  id: number;
  pageRecordId: number;
  name: string;
  type: string;
  indentation: number;
  pagePos?: number;
  layoutSpec?: unknown;
  layoutNormalized?: NormalizedPageLayout;
  layoutNormalizationIncomplete?: true;
  widgets: GristPageWidget[];
}

// Internal creation evidence covers the observed native identity namespace, not
// only navigable pages and their widgets. Never serialize it in a public projection.
export const NATIVE_UI_IDENTITIES = Symbol("nativeUiIdentities");
export interface DocumentUiContext {
  [NATIVE_UI_IDENTITIES]?: { views: ReadonlySet<number>; sections: ReadonlySet<number>; incomplete?: true };
  documentId: string;
  metadataSnapshotIncomplete?: true;
  summary: {
    pageCount: number;
    widgetCount: number;
  };
  pages: GristPage[];
}

function record(value: unknown): JsonRecord | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as JsonRecord)
    : null;
}

export function records(value: unknown, incomplete: () => void, limit?: number): MetaRecord[] {
  const root = record(value);
  if (!Array.isArray(root?.records)) { incomplete(); return []; }
  const result = new Map<number, MetaRecord>();
  const seenIds = new Set<number>();
  const source = limit !== undefined && root.records.length >= limit
    ? (incomplete(), root.records.slice(0, limit)) : root.records;
  for (const entry of source) {
    const item = record(entry);
    const id = typeof item?.id === "number" && Number.isSafeInteger(item.id) && item.id > 0 ? item.id : undefined;
    const fields = record(item?.fields);
    if (id === undefined || !fields) { incomplete(); continue; }
    if (seenIds.has(id)) { incomplete(); result.delete(id); continue; }
    seenIds.add(id);
    result.set(id, { id, fields });
  }
  return [...result.values()];
}

function text(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function number(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function ref(value: unknown): number {
  const candidate = number(value);
  return candidate !== undefined && Number.isInteger(candidate) && candidate > 0
    ? candidate
    : 0;
}

function jsonText(value: unknown): unknown | undefined {
  const source = text(value);
  if (!source) return undefined;
  try {
    return JSON.parse(source) as unknown;
  } catch {
    return source;
  }
}

function tableRefMap(tableResponse: unknown, incomplete: () => void): Map<number, { id: string; ordinary: boolean }> {
  const root = record(tableResponse);
  if (!Array.isArray(root?.tables)) { incomplete(); return new Map(); }
  const source = root.tables;
  const result = new Map<number, { id: string; ordinary: boolean }>();
  const seenIds = new Set<string>();
  for (const entry of source) {
    const table = record(entry);
    const id = text(table?.id);
    const fields = record(table?.fields);
    const tableRef = ref(fields?.tableRef);
    if (!id?.trim() || !tableRef || seenIds.has(id) || result.has(tableRef)) {
      incomplete(); return new Map();
    }
    seenIds.add(id);
    result.set(tableRef, { id, ordinary: fields?.summarySourceTable === 0 });
  }
  return result;
}

function hasExpandedColumns(tableResponse: unknown): boolean {
  const root = record(tableResponse);
  const source = Array.isArray(root?.tables) ? root.tables : [];
  return source.some((entry) => Array.isArray(record(entry)?.columns));
}

/** Persisted option origins only: no evaluation, raw option text or literal values. */
function inspectGridDropdowns(
  widget: GristPageWidget, tables: unknown, sectionFields: unknown,
  budget: { widgets: number; fields: number }
) {
  type PredicateStatus = "absent" | "protected" | "incomplete";
  type Field = {
    columnId: string;
    columnPredicate: PredicateStatus;
    fieldOptionsSource: "column" | "field" | "unknown";
    fieldPredicate?: PredicateStatus;
  };
  const fields: Field[] = [];
  const incomplete = { status: "incomplete" as const, fields };
  if (budget.widgets <= 0 || budget.fields <= 0 || !widget.tableId) return incomplete;
  budget.widgets--;
  const columns = tableColumnMaps(widget, tables);
  const visible = existingWidgetFields(widget, tables, sectionFields);
  if (!columns || !visible) return incomplete;
  let malformed = false;
  const raw = new Map(records(sectionFields, () => { malformed = true; })
    .filter(field => field.fields.parentId === widget.id).map(field => [field.id, field.fields]));
  if (malformed) return incomplete;

  const parse = (value: unknown): JsonRecord | null => {
    if (value === "") return {};
    if (typeof value !== "string" || value.length > 16_384) return null;
    try { return record(JSON.parse(value)); } catch { return null; }
  };
  const predicate = (options: JsonRecord | null): PredicateStatus =>
    !options ? "incomplete" : Object.prototype.hasOwnProperty.call(options, "dropdownCondition")
      ? nativeDropdownConditionState(options.dropdownCondition) : "absent";
  let status: "complete" | "incomplete" = "complete";
  for (const field of visible) {
    if (budget.fields <= 0) { status = "incomplete"; break; }
    budget.fields--;
    const column = columns.fieldsById.get(field.columnId);
    if (typeof column?.type !== "string") { status = "incomplete"; continue; }
    if (!/^(?:Ref|RefList):/.test(column.type)) continue;
    const columnPredicate = predicate(parse(column.widgetOptions));
    const nativeField = raw.get(field.fieldId);
    const fieldOptions = parse(nativeField?.widgetOptions);
    // Native ViewFieldRec uses the column options when its field string is empty;
    // a nonempty object replaces the options, including an explicit empty object.
    const fieldOptionsSource = !fieldOptions ? "unknown" :
      nativeField?.widgetOptions === "" ? "column" : "field";
    const fieldPredicate = fieldOptionsSource === "field" ? predicate(fieldOptions) : undefined;
    if (columnPredicate === "incomplete" || fieldOptionsSource === "unknown" ||
        fieldPredicate === "incomplete") status = "incomplete";
    fields.push({ columnId: field.columnId, columnPredicate, fieldOptionsSource,
      ...(fieldPredicate !== undefined ? { fieldPredicate } : {}) });
  }
  return { status, fields };
}

export class DocumentUiService {
  build(
    documentId: string,
    tableResponse: unknown,
    pagesResponse: unknown,
    viewsResponse: unknown,
    sectionsResponse: unknown,
    sectionFieldsResponse?: unknown,
    filtersResponse?: unknown
  ): DocumentUiContext {
    let metadataIncomplete = false;
    let identityIncomplete = false;
    const incomplete = () => { metadataIncomplete = true; identityIncomplete = true; };
    const configurationIncomplete = () => { metadataIncomplete = true; };
    const tableIds = tableRefMap(tableResponse, incomplete);
    const views = new Map(records(viewsResponse, incomplete).map((view) => [view.id, view]));
    const pageRecords = records(pagesResponse, incomplete);
    const pageIds = new Set(pageRecords.map((page) => ref(page.fields.viewRef)));
    const sections = records(sectionsResponse, incomplete);
    const sectionIds = new Set(sections.map((section) => section.id));
    for (const [response, parentKey] of [[sectionFieldsResponse, "parentId"], [filtersResponse, "viewSectionRef"]] as const) {
      if (response === undefined) continue;
      for (const item of records(response, configurationIncomplete)) {
        if (!sectionIds.has(ref(item.fields[parentKey])) || !ref(item.fields.colRef)) configurationIncomplete();
      }
    }

    const widgetsByPage = new Map<number, GristPageWidget[]>();
    for (const section of sections) {
      const pageId = ref(section.fields.parentId);
      if (section.fields.parentId === 0) continue; // Native raw sections are not page widgets.
      if (!pageId || !views.has(pageId) || !pageIds.has(pageId)) { incomplete(); continue; }

      const tableRef = ref(section.fields.tableRef);
      const table = tableIds.get(tableRef);
      const tableId = table?.id;
      if (!tableRef || !tableId) incomplete();
      const description = text(section.fields.description);
      const chartType = text(section.fields.chartType);
      const options = section.fields.options === "" ? {} : jsonText(section.fields.options);
      const layoutSpec = jsonText(section.fields.layoutSpec);
      const type = canonicalWidgetType(text(section.fields.parentKey) ?? "unknown");
      const sortColRefs = jsonText(section.fields.sortColRefs);
      const sourceSectionId = ref(section.fields.linkSrcSectionRef);
      const sourceColumnRef = ref(section.fields.linkSrcColRef);
      const targetColumnRef = ref(section.fields.linkTargetColRef);
      for (const key of ["linkSrcSectionRef", "linkSrcColRef", "linkTargetColRef"]) {
        const value = section.fields[key];
        if (value !== undefined && !(typeof value === "number" && Number.isInteger(value) && value >= 0)) configurationIncomplete();
      }
      if (!sourceSectionId && (sourceColumnRef || targetColumnRef)) configurationIncomplete();

      const widget: GristPageWidget = {
        id: section.id,
        pageId,
        tableRef,
        ...(tableId !== undefined ? { tableId } : {}),
        ...(table?.ordinary && section.fields.linkSrcColRef === 0 &&
          section.fields.linkTargetColRef === 0 ? { nativeCursorCycleEligible: true as const } : {}),
        type,
        title: text(section.fields.title) ?? "",
        ...(description !== undefined && description !== "" ? { description } : {}),
        ...(chartType !== undefined && chartType !== "" ? { chartType } : {}),
        ...(options !== undefined ? { options } : {}),
        ...(layoutSpec !== undefined ? { layoutSpec } : {}),
        ...(type === "form" ? { formShareOptions: section.fields.shareOptions } : {}),
        ...(sortColRefs !== undefined ? { sortColRefs } : {}),
        ...(sourceSectionId
          ? {
              selectBy: {
                sourceSectionId,
                ...(sourceColumnRef ? { sourceColumnRef } : {}),
                ...(targetColumnRef ? { targetColumnRef } : {})
              }
            }
          : {})
      };
      const normalizedSort = normalizeWidgetSort(widget, tableResponse);
      if (normalizedSort) Object.assign(widget, normalizedSort);
      const normalizedCustomWidgetSettings = normalizeCustomWidgetSettings(
        widget,
        tableResponse
      );
      if (normalizedCustomWidgetSettings) {
        Object.assign(widget, normalizedCustomWidgetSettings);
      }
      const normalizedCalendarConfig = normalizeCalendarConfig(
        widget,
        tableResponse
      );
      if (normalizedCalendarConfig) {
        Object.assign(widget, normalizedCalendarConfig);
      }
      const normalizedChartAppearance=normalizeChartAppearance(widget);
      if(normalizedChartAppearance)Object.assign(widget,normalizedChartAppearance);
      const normalizedGridOptions = normalizeGridOptions(widget);
      if (normalizedGridOptions) Object.assign(widget, normalizedGridOptions);
      if (sectionFieldsResponse !== undefined && hasExpandedColumns(tableResponse)) {
        Object.assign(
          widget,
          normalizeWidgetFields(widget, tableResponse, sectionFieldsResponse)
        );
        if (widget.type === "chart") Object.assign(widget,normalizeChartConfig(widget,tableResponse,sectionFieldsResponse));
        if (widget.type === "single" || widget.type === "detail") {
          Object.assign(
            widget,
            normalizeCardLayout(
              widget,
              widget.layoutSpec,
              tableResponse,
              sectionFieldsResponse
            )
          );
        }
      }
      if (filtersResponse !== undefined && hasExpandedColumns(tableResponse)) {
        Object.assign(
          widget,
          normalizeWidgetFilters(widget, tableResponse, filtersResponse)
        );
      }

      const widgets = widgetsByPage.get(pageId) ?? [];
      widgets.push(widget);
      widgetsByPage.set(pageId, widgets);
    }

    const seenViewRefs = new Set<number>();
    const pages = pageRecords
      .flatMap((pageRecord) => {
        const pageId = ref(pageRecord.fields.viewRef);
        if (!pageId || seenViewRefs.has(pageId)) { incomplete(); return []; }
        seenViewRefs.add(pageId);
        const view = views.get(pageId);
        if (!view) { incomplete(); return []; }

        const pagePos = number(pageRecord.fields.pagePos);
        const layoutSpec = jsonText(view.fields.layoutSpec);
        const widgets = (widgetsByPage.get(pageId) ?? []).sort((a, b) => a.id - b.id);
        const normalizedLayout = normalizePageLayout(
          layoutSpec,
          widgets.map((widget) => widget.id)
        );
        const page: GristPage = {
          id: pageId,
          pageRecordId: pageRecord.id,
          name: text(view.fields.name) ?? `Page ${pageId}`,
          type: text(view.fields.type) ?? "",
          indentation: number(pageRecord.fields.indentation) ?? 0,
          ...(pagePos !== undefined ? { pagePos } : {}),
          ...(layoutSpec !== undefined ? { layoutSpec } : {}),
          ...normalizedLayout,
          widgets
        };
        return [page];
      })
      .sort((a, b) => {
        if (a.pagePos !== undefined && b.pagePos !== undefined) return a.pagePos - b.pagePos;
        if (a.pagePos !== undefined) return -1;
        if (b.pagePos !== undefined) return 1;
        return a.pageRecordId - b.pageRecordId;
      });

    const context: DocumentUiContext = {
      documentId,
      summary: {
        pageCount: pages.length,
        widgetCount: pages.reduce((count, page) => count + page.widgets.length, 0)
      },
      pages
    };
    Object.defineProperty(context, NATIVE_UI_IDENTITIES, {
      value: { views: new Set(views.keys()), sections: sectionIds,
        ...(identityIncomplete ? { incomplete: true } : {}) }
    });
    const widgetIds = new Set(context.pages.flatMap((page) => page.widgets.map((widget) => widget.id)));
    for (const page of context.pages) {
      for (const widget of page.widgets) {
        if (widget.selectBy && !widgetIds.has(widget.selectBy.sourceSectionId)) configurationIncomplete();
      }
    }
    if (metadataIncomplete) context.metadataSnapshotIncomplete = true;

    if (hasExpandedColumns(tableResponse)) {
      for (const page of context.pages) {
        for (const widget of page.widgets) {
          const normalizedSelectBy = normalizeExistingSelectBy(
            context,
            tableResponse,
            widget
          );
          if (normalizedSelectBy) Object.assign(widget, normalizedSelectBy);
        }
      }
    }

    return context;
  }

  listPages(context: DocumentUiContext): unknown {
    return {
      documentId: context.documentId,
      summary: context.summary,
      pages: context.pages.map((page) => ({
        ...projectPublicPage(page),
        widgetCount: page.widgets.length,
        widgetIds: page.widgets.map((widget) => widget.id)
      }))
    };
  }

  getPageWidgets(
    context: DocumentUiContext,
    pageId: number,
    expandedTableResponse?: unknown,
    sectionFields?: unknown,
    summaryGroups?:SummaryDrillDownGroups
  ): unknown {
    const page = context.pages.find((candidate) => candidate.id === pageId);
    if (!page) {
      throw new GristApiError(
        `Grist page ${pageId} does not exist in document "${context.documentId}".`,
        404
      );
    }
    const { widgets } = page;
    const assertAllowed = directSelectByValidator(context,summaryGroups);
    let remainingOptions = 1000;
    let remainingCandidates = 10000;
    let remainingColumnOptions = 1000;
    let remainingColumnCandidates = 10000;
    const formBudget = { forms: 20, nodes: 400, text: 12_000 };
    const dropdownBudget = { widgets: 20, fields: 400 };

    return {
      documentId: context.documentId,
      page: projectPublicPage(page),
      widgets: widgets.map((target, targetIndex) => {
        const directSelectByOptions: Array<{ sourceWidgetId: number }> = [];
        let examined = 0;
        for (const source of widgets) {
          if (remainingOptions === 0 || remainingCandidates === 0) break;
          examined++;
          remainingCandidates--;
          try {
            assertAllowed(source, target);
            directSelectByOptions.push({ sourceWidgetId: source.id });
            remainingOptions--;
          } catch {
            // Unsupported candidates never become advertised update inputs.
          }
        }

        const remainingTargets = widgets.length - targetIndex;
        const maxColumnOptions =
          remainingTargets > 0
            ? Math.floor(remainingColumnOptions / remainingTargets)
            : 0;
        const maxColumnCandidates =
          remainingTargets > 0
            ? Math.floor(remainingColumnCandidates / remainingTargets)
            : 0;
        let columnSelectByOptions: Array<{
          sourceWidgetId: number;
          sourceColumnId?: string | undefined;
          targetColumnId?: string | undefined;
        }> = [];
        let columnSelectByOptionsTruncated = false;

        if (expandedTableResponse !== undefined) {
          if (maxColumnOptions === 0 || maxColumnCandidates === 0) {
            columnSelectByOptionsTruncated = true;
          } else {
            const discovered = discoverColumnSelectByOptions(
              context,
              expandedTableResponse,
              target,
              {
                maxOptions: maxColumnOptions,
                maxCandidates: maxColumnCandidates
              }
            );
            columnSelectByOptions = discovered.options;
            columnSelectByOptionsTruncated = discovered.truncated;
          }
        }
        remainingColumnOptions -= columnSelectByOptions.length;
        remainingColumnCandidates = Math.max(
          0,
          remainingColumnCandidates - maxColumnCandidates
        );

        return {
          ...projectPublicWidget(target),
          ...(target.type === "record" && expandedTableResponse !== undefined ? {
            gridRowHeight: inspectGridRowHeight(target),
            frozenColumns: inspectFrozenColumns(target,context.metadataSnapshotIncomplete?undefined:
              {tables:expandedTableResponse,fields:sectionFields}),
            referenceDropdowns: context.metadataSnapshotIncomplete ? { status: "incomplete", fields: [] } :
              inspectGridDropdowns(target, expandedTableResponse, sectionFields, dropdownBudget)
          } : {}),
          ...(target.type === "form" ? {
            form: inspectNativeForm(target, expandedTableResponse, sectionFields, formBudget)
          } : {}),
          directSelectByOptions,
          directSelectByOptionsTruncated: examined < widgets.length,
          columnSelectByOptions,
          columnSelectByOptionsTruncated
        };
      })
    };
  }
}
