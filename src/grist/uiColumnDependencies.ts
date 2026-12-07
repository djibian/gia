import { PUBLIC_FORMULA_COLUMN_ID as publicId } from "./columnFormulaReplacement.js";
import { readVisibleSchema } from "./referenceRelation.js";
import { domain, append, appendReferenceDisplay, dropdownOperandDomain, publicSchemaColumnIds, appendDropdownOperands, lexicalDomain, styleLexicalObserver } from "./schemaDependencies.js";
import { DocumentUiService, NATIVE_UI_IDENTITIES, records as readUiMetadataRecords, type GristPageWidget } from "./documentUi.js";
import { normalizeChartConfig } from "./chartConfig.js";
import { readCalendarColumnRoles } from "./calendarConfig.js";
import { fieldPresentationSource, visitFieldStyleFormulas } from "./styleRules.js";

type WidgetIdentity = {pageId: number; widgetId: number; tableId: string};
type LinkUsage = WidgetIdentity & {endpoint: "source" | "target"; sourceWidgetId?: number};
type ChartUsage = WidgetIdentity & {role: "x" | "series" | "split" | "label"};
type CalendarUsage = WidgetIdentity & {role: "title" | "startDate" | "endDate" | "allDay" | "type"};
type UiMetadata = {pages: unknown; views: unknown; sections: unknown; fields: unknown; filters: unknown; nativeColumns?:unknown};
type FieldIdentity=WidgetIdentity & {columnId:string};

export function emptyUiColumnDependencies(incomplete = false) {
  const result = {
    widgetField: domain<WidgetIdentity>(),
    widgetSort: domain<WidgetIdentity>(),
    widgetFilter: domain<WidgetIdentity>(),
    widgetSelectBy: domain<LinkUsage>(),
    chartRole: domain<ChartUsage>(),
    calendarRole: domain<CalendarUsage>(),
    customWidgetMapping: domain<WidgetIdentity>(),
    fieldReferenceDisplay: domain<FieldIdentity>(),
    fieldDropdownPredicate: dropdownOperandDomain<FieldIdentity>(),
    fieldStyleLexical: lexicalDomain<FieldIdentity & {ruleIndex:number}>()
  };
  if (incomplete) for (const value of Object.values(result)) value.incomplete = true;
  return result;
}

function positive(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}
function linkRef(value: unknown): value is number {
  return value === 0 || positive(value);
}
function inventory(value: unknown, limit: number) {
  let incomplete = false;
  const rows = readUiMetadataRecords(value, () => { incomplete = true; }, limit);
  return {rows, incomplete};
}

/** Observe persisted native identities, not rendered UI, custom-code behavior,
 * or selection effects. The mutation snapshot and its strict guards stay separate. */
export function inspectUiColumnDependencies(
  service: DocumentUiService, documentId: string, visible: unknown,
  metadata: UiMetadata, limit: number, tableId: string, columnId: string
) {
  const tables = readVisibleSchema(visible);
  const target = tables.find(table => table.id === tableId);
  const selectedRef = target?.columns.find(column => column.id === columnId)?.fields.colRef;
  if (!target || !positive(selectedRef) || !publicId.test(tableId) || !publicId.test(columnId))
    throw Error("Public dependency target required.");
  const columns = new Map<number,{tableRef:number;columnId:string;type:unknown}>();
  for (const table of tables) for (const column of table.columns)
    columns.set(column.fields.colRef as number,{tableRef:table.fields.tableRef as number,
      columnId:column.id,type:column.fields.type});

  const pages = inventory(metadata.pages,limit), views = inventory(metadata.views,limit);
  const sections = inventory(metadata.sections,limit), fields = inventory(metadata.fields,limit);
  const filters = inventory(metadata.filters,limit);
  const context = service.build(documentId,visible,{records:pages.rows},
    {records:views.rows},{records:sections.rows});
  const result = emptyUiColumnDependencies(pages.incomplete || views.incomplete ||
    sections.incomplete || context[NATIVE_UI_IDENTITIES]?.incomplete === true);
  const widgets = context.pages.flatMap(page => page.widgets)
    .sort((a,b) => a.pageId-b.pageId || a.id-b.id);
  const byWidget = new Map(widgets.map(widget => [widget.id,widget]));
  const bySection = new Map(sections.rows.map(section => [section.id,section.fields]));
  const identity = (widget: GristPageWidget | undefined): WidgetIdentity | undefined =>
    widget?.tableId && publicId.test(widget.tableId) ? {
      pageId:widget.pageId,widgetId:widget.id,tableId:widget.tableId
    } : undefined;
  const onTarget = (widget: GristPageWidget) =>
    widget.tableId === tableId && widget.tableRef === target.fields.tableRef;

  // Raw field/filter identities do not depend on width, layout, or the
  // supported predicate grammar. Never inspect or return filter payloads.
  const rowUsages = (input: ReturnType<typeof inventory>, parentKey: string,
    output: typeof result.widgetField) => {
    if (input.incomplete) output.incomplete = true;
    const matched = new Set<number>();
    for (const row of input.rows) {
      const parent = row.fields[parentKey], colRef = row.fields.colRef;
      if (!positive(parent)) { output.incomplete = true; continue; }
      if (bySection.get(parent)?.parentId === 0) continue; // native raw section
      const widget = byWidget.get(parent);
      if (!widget || !identity(widget) || !positive(colRef) ||
          columns.get(colRef)?.tableRef !== widget.tableRef) {
        output.incomplete = true; continue;
      }
      if (colRef === selectedRef && onTarget(widget)) matched.add(widget.id);
    }
    for (const widget of widgets) if (matched.has(widget.id)) append(output,identity(widget)!);
  };
  rowUsages(fields,"parentId",result.widgetField);
  rowUsages(filters,"viewSectionRef",result.widgetFilter);

  // Separate local options are native field-owned definitions, not inherited
  // copies of the common column predicate. Verify each field owner independently.
  const local = result.fieldDropdownPredicate;
  if (fields.incomplete) local.incomplete = true;
  const ids = publicSchemaColumnIds(tables);
  const localFields = new Map<string,{owner:FieldIdentity;type:unknown;options:unknown;
    tableRef:number;columnRef:number;row:typeof fields.rows[number]}>();
  const seenFields = new Set<string>();
  let unassignableFieldIdentity=false;
  for (const row of fields.rows) {
    const parent = row.fields.parentId, ref = row.fields.colRef;
    if (positive(parent) && bySection.get(parent)?.parentId === 0) continue;
    // A censored/missing endpoint may alias any otherwise verified local
    // owner. Distinct positive native endpoints cannot alias another pair.
    if(!positive(parent)||!positive(ref)) unassignableFieldIdentity=true;
    const widget = positive(parent) ? byWidget.get(parent) : undefined;
    const owner = identity(widget);
    const column = positive(ref) ? columns.get(ref) : undefined;
    if (!owner || !widget || !column || column.tableRef !== widget.tableRef ||
        !publicId.test(column.columnId)) {
      local.incomplete = true; result.fieldStyleLexical.incomplete=true;
      result.fieldReferenceDisplay.incomplete=true; continue;
    }
    const key = owner.widgetId+":"+ref;
    if (seenFields.has(key)) {
      local.incomplete = true; result.fieldStyleLexical.incomplete=true;
      result.fieldReferenceDisplay.incomplete=true; localFields.delete(key); continue;
    }
    seenFields.add(key);
    localFields.set(key,{owner:{...owner,columnId:column.columnId},
      type:column.type,options:row.fields.widgetOptions,tableRef:column.tableRef,
      columnRef:ref as number,row});
  }
  const orderedFields=[...localFields.values()].sort((a,b)=>
    a.owner.pageId-b.owner.pageId || a.owner.widgetId-b.owner.widgetId ||
    a.owner.columnId.localeCompare(b.owner.columnId));
  for (const field of orderedFields) {
    if(field.options==="") continue; // native inheritance
    appendDropdownOperands(local,ids,field.owner,field.type,field.options,tableId,columnId);
  }

  // Use the same native ownership distinction as presentation inspection.
  // A partial inventory could hide a competing field for an otherwise valid
  // (widget,column) pair, so refuse that domain independently.
  const display=result.fieldReferenceDisplay;
  for(const input of [metadata.pages,metadata.views,metadata.sections,metadata.fields]) {
    const rows=(input as {records?:unknown}|null)?.records;
    if(Array.isArray(rows)&&rows.length>=limit) display.truncated=true;
  }
  if(unassignableFieldIdentity||fields.incomplete||pages.incomplete||views.incomplete||sections.incomplete||
      context[NATIVE_UI_IDENTITIES]?.incomplete===true) display.incomplete=true;
  else {
    const known=new Set(target.columns.map(c=>c.fields.colRef as number));
    for(const field of orderedFields) {
      const source=fieldPresentationSource(field.options);
      if(source==="column") continue;
      if(source==="unknown") {display.incomplete=true;continue;}
      appendReferenceDisplay(display,field.owner,field.type,field.row.fields.visibleCol,tableId,selectedRef,known);
    }
  }

  // Local style rules share the verified field identity inventory, but need
  // strict native helper metadata. Never trust a field subset when an omitted
  // row could compete for its identity. Other UI domains remain independent.
  const styles=result.fieldStyleLexical;
  const visit=styleLexicalObserver<FieldIdentity>(styles,tables,tableId,columnId);
  const ordinary=new Set(tables.filter(t=>t.fields.summarySourceTable===0).map(t=>t.id));
  for(const input of [metadata.pages,metadata.views,metadata.sections,metadata.fields,metadata.nativeColumns]) {
    const rows=(input as {records?:unknown}|null)?.records;
    if(Array.isArray(rows)&&rows.length>=limit) styles.truncated=true;
  }
  if(unassignableFieldIdentity||fields.incomplete||pages.incomplete||views.incomplete||sections.incomplete||
      context[NATIVE_UI_IDENTITIES]?.incomplete===true) styles.incomplete=true;
  else {
    try {
      if(visitFieldStyleFormulas(metadata.nativeColumns,limit,
        orderedFields.filter(field=>ordinary.has(field.owner.tableId)),visit)) styles.incomplete=true;
    } catch {styles.incomplete=true;}
  }

  // A field with no assignable parent could belong to any chart. A
  // complete-looking ordered subset cannot establish its actual roles.
  const chartFieldsComplete = !fields.incomplete &&
    fields.rows.every(row => positive(row.fields.parentId));
  for (const widget of widgets) {
    const owner = identity(widget);
    const section = bySection.get(widget.id);
    if (!owner || !section) {
      for (const value of Object.values(result)) value.incomplete = true;
      continue;
    }

    // Sort normalizer preserves independently valid entries; non-string
    // missing/malformed native storage must not become an empty sort.
    if (typeof section.sortColRefs !== "string" || widget.sortNormalizationIncomplete !== false)
      result.widgetSort.incomplete = true;
    if (onTarget(widget) && widget.sort?.some(entry => entry.columnId === columnId))
      append(result.widgetSort,owner);

    // The link is owned by the target widget. Resolve a source endpoint
    // against the actual source widget/table, never the owner's table.
    const sourceId = section.linkSrcSectionRef;
    const sourceRef = section.linkSrcColRef, targetRef = section.linkTargetColRef;
    if (![sourceId,sourceRef,targetRef].every(linkRef)) result.widgetSelectBy.incomplete = true;
    const candidate = positive(sourceId) ? byWidget.get(sourceId) : undefined;
    const source = candidate?.pageId === widget.pageId ? candidate : undefined;
    const sourceIdentity = identity(source);
    if (positive(sourceId) && !sourceIdentity ||
        sourceId === 0 && (positive(sourceRef) || positive(targetRef)))
      result.widgetSelectBy.incomplete = true;
    const endpoint = (ref: unknown, endpointWidget: GristPageWidget | undefined,
      role: LinkUsage["endpoint"]) => {
      if (ref === 0) return; // cursor link without an explicit column
      if (!positive(ref) || !endpointWidget || !identity(endpointWidget) ||
          columns.get(ref)?.tableRef !== endpointWidget.tableRef) {
        result.widgetSelectBy.incomplete = true; return;
      }
      if (ref === selectedRef && onTarget(endpointWidget))
        append(result.widgetSelectBy,{...owner,endpoint:role,
          ...(sourceIdentity ? {sourceWidgetId:sourceIdentity.widgetId} : {})});
    };
    endpoint(sourceRef,source,"source");
    endpoint(targetRef,widget,"target");

    if (!onTarget(widget)) continue;
    // Chart roles need a complete ordered field inventory. This limitation
    // does not invalidate independent persisted field identities above.
    if (widget.type === "chart") {
      const observed = chartFieldsComplete ?
        normalizeChartConfig(widget,visible,{records:fields.rows}) : undefined;
      if (!observed || !("chartConfig" in observed)) result.chartRole.incomplete = true;
      else {
        const config = observed.chartConfig;
        if (config.xColumnId === columnId) append(result.chartRole,{...owner,role:"x"});
        if (config.seriesColumnIds.includes(columnId)) append(result.chartRole,{...owner,role:"series"});
        if (config.splitColumnId === columnId) append(result.chartRole,{...owner,role:"split"});
        if (config.labelColumnId === columnId) append(result.chartRole,{...owner,role:"label"});
      }
    }
    const calendar = widget.calendarConfig ? {roles:widget.calendarConfig,
      incomplete:widget.calendarConfigNormalizationIncomplete === true} : readCalendarColumnRoles(widget,visible);
    if (calendar) {
      if (calendar.incomplete) result.calendarRole.incomplete = true;
      for (const [key,role] of [
        ["titleColumnId","title"],["startDateColumnId","startDate"],
        ["endDateColumnId","endDate"],["allDayColumnId","allDay"],["typeColumnId","type"]
      ] as const) if (calendar.roles[key] === columnId)
        append(result.calendarRole,{...owner,role});
    }
    if (widget.type === "custom") {
      if (widget.customWidgetSettingsNormalizationIncomplete || !widget.customWidgetSettings)
        result.customWidgetMapping.incomplete = true;
      const mapping = widget.customWidgetSettings?.columnsMapping;
      if (mapping && Object.values(mapping).some(value =>
        value === columnId || Array.isArray(value) && value.includes(columnId)))
        append(result.customWidgetMapping,owner);
    }
  }
  return result;
}
