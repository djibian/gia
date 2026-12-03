import assert from "node:assert/strict";
import test from "node:test";

import { assertDirectSelectByAllowed, resolveColumnSelectByAllowed } from "../src/grist/selectBy.js";
import { GristApiError } from "../src/grist/client.js";
import { DocumentUiService } from "../src/grist/documentUi.js";

const tables = {
  tables: [
    { id: "Eleves", fields: { tableRef: 1, onDemand: false } },
    { id: "Enseignants", fields: { tableRef: 2, onDemand: false } }
  ]
};

const pages = {
  records: [
    { id: 10, fields: { viewRef: 101, indentation: 0, pagePos: 1 } },
    { id: 11, fields: { viewRef: 102, indentation: 1, pagePos: 2 } }
  ]
};

const views = {
  records: [
    {
      id: 101,
      fields: {
        name: "Pilotage",
        type: "empty",
        layoutSpec:
          "{\"children\":[{\"leaf\":201,\"size\":60},{\"leaf\":202,\"size\":40}],\"collapsed\":[]}"
      }
    },
    { id: 102, fields: { name: "Détail", type: "empty", layoutSpec: "" } }
  ]
};

const sections = {
  records: [
    {
      id: 201,
      fields: {
        parentId: 101,
        tableRef: 2,
        parentKey: "record",
        title: "Enseignants",
        description: "Liste maître",
        chartType: "",
        options: "{}",
        layoutSpec: "",
        sortColRefs: "[]",
        linkSrcSectionRef: 0,
        linkSrcColRef: 0,
        linkTargetColRef: 0
      }
    },
    {
      id: 202,
      fields: {
        parentId: 101,
        tableRef: 1,
        parentKey: "record",
        title: "Élèves",
        chartType: "",
        options: "{\"customView\":{\"mode\":\"url\"}}",
        layoutSpec: "",
        sortColRefs: "[3,-4]",
        linkSrcSectionRef: 201,
        linkSrcColRef: 12,
        linkTargetColRef: 14
      }
    }
  ]
};

test("native raw sections and their fields remain valid outside the page/widget graph", () => {
  const raw = { id: 299, fields: { parentId: 0, tableRef: 1, parentKey: "record" } };
  const context = new DocumentUiService().build("doc-1", tables, pages, views,
    { records: [...sections.records, raw] },
    { records: [{ id: 399, fields: { parentId: 299, colRef: 14 } }] },
    { records: [{ id: 499, fields: { viewSectionRef: 299, colRef: 14 } }] });
  assert.equal(context.metadataSnapshotIncomplete, undefined);
  assert.deepEqual(context.summary, { pageCount: 2, widgetCount: 2 });
});

test("builds normalized pages, widgets, layout and select-by links", () => {
  const service = new DocumentUiService();
  const context = service.build("doc-1", tables, pages, views, sections);

  assert.deepEqual(context.summary, { pageCount: 2, widgetCount: 2 });
  assert.equal(context.pages[0]?.id, 101);
  assert.equal(context.pages[0]?.name, "Pilotage");
  assert.deepEqual(context.pages[0]?.layoutSpec, {
    children: [{ leaf: 201, size: 60 }, { leaf: 202, size: 40 }],
    collapsed: []
  });
  assert.deepEqual(context.pages[0]?.layoutNormalized, {
    root: {
      kind: "group",
      children: [
        { kind: "widget", widgetId: 201, size: 60 },
        { kind: "widget", widgetId: 202, size: 40 }
      ]
    },
    collapsedWidgetIds: [],
    unplacedWidgetIds: []
  });
  assert.equal(context.pages[0]?.layoutNormalizationIncomplete, undefined);
  assert.equal(context.pages[0]?.widgets[0]?.tableId, "Enseignants");
  assert.equal(context.pages[0]?.widgets[1]?.tableId, "Eleves");
  assert.deepEqual(context.pages[0]?.widgets[1]?.sortColRefs, [3, -4]);
  assert.deepEqual(context.pages[0]?.widgets[1]?.selectBy, {
    sourceSectionId: 201,
    sourceColumnRef: 12,
    targetColumnRef: 14
  });
});

test("lists pages compactly and returns widgets for an explicit page", () => {
  const service = new DocumentUiService();
  const context = service.build("doc-1", tables, pages, views, sections);

  const listed = service.listPages(context) as {
    pages: Array<{ id: number; widgetCount: number; widgetIds: number[] }>;
  };
  assert.deepEqual(listed.pages[0], {
    id: 101,
    pageRecordId: 10,
    name: "Pilotage",
    type: "empty",
    indentation: 0,
    pagePos: 1,
    layoutSpec: {
      children: [{ leaf: 201, size: 60 }, { leaf: 202, size: 40 }],
      collapsed: []
    },
    layoutNormalized: {
      root: {
        kind: "group",
        children: [
          { kind: "widget", widgetId: 201, size: 60 },
          { kind: "widget", widgetId: 202, size: 40 }
        ]
      },
      collapsedWidgetIds: [],
      unplacedWidgetIds: []
    },
    widgetCount: 2,
    widgetIds: [201, 202]
  });

  const result = service.getPageWidgets(context, 101);
  const widgets = result as { widgets: Array<{ id: number }> };
  assert.deepEqual(widgets.widgets.map((widget) => widget.id), [201, 202]);

  assert.throws(
    () => service.getPageWidgets(context, 999),
    (error: unknown) =>
      error instanceof GristApiError &&
      error.status === 404 &&
      /Grist page 999 does not exist/.test(error.message)
  );
});

test("malformed raw page layout remains available but normalized output fails closed", () => {
  const service = new DocumentUiService();
  const malformedViews = {
    records: [
      {
        id: 101,
        fields: {
          name: "Pilotage",
          type: "empty",
          layoutSpec: "{\"children\":[{\"leaf\":999},{\"leaf\":201},{\"leaf\":201}]}"
        }
      }
    ]
  };
  const context = service.build("doc-1", tables, { records: [pages.records[0]] }, malformedViews, sections);
  const page = context.pages[0]!;

  assert.deepEqual(page.layoutSpec, {
    children: [{ leaf: 999 }, { leaf: 201 }, { leaf: 201 }]
  });
  assert.deepEqual(page.layoutNormalized, {
    root: {
      kind: "group",
      children: [{ kind: "widget", widgetId: 201 }]
    },
    collapsedWidgetIds: [],
    unplacedWidgetIds: [202]
  });
  assert.equal(page.layoutNormalizationIncomplete, true);
  assert.equal(JSON.stringify(page.layoutNormalized).includes("999"), false);
});

test("discovers only direct select-by sources accepted for each target", () => {
  const service = new DocumentUiService();
  const widget = (id: number, tableRef = 1, type = "record", source = 0) => ({
    id, fields: { parentId: 101, tableRef, parentKey: type, linkSrcSectionRef: source }
  });
  const context = service.build("doc-1", tables, pages, views, { records: [
    widget(1), widget(2), widget(3, 2), widget(4, 1, "chart"),
    widget(5, 1, "custom"), widget(6, 1, "record", 1),
    widget(7, 1, "record", 8), widget(8, 1, "record", 7),
    { id: 9, fields: { parentId: 102, tableRef: 1, parentKey: "record" } }
  ] });
  const result = service.getPageWidgets(context, 101) as {
    widgets: Array<{ id: number; directSelectByOptions: Array<{ sourceWidgetId: number }> }>;
  };
  for (const target of result.widgets) {
    for (const option of target.directSelectByOptions) {
      const widgets = context.pages[0]!.widgets;
      assert.doesNotThrow(() => assertDirectSelectByAllowed(context,
        widgets.find(w => w.id === option.sourceWidgetId)!, widgets.find(w => w.id === target.id)!));
    }
  }
  // Excludes self, other table/page, chart/custom and existing/new cycles.
  assert.deepEqual(result.widgets.find(w => w.id === 1)?.directSelectByOptions,
    [{ sourceWidgetId: 2 }]);
  assert.deepEqual(result.widgets.find(w => w.id === 3)?.directSelectByOptions, []);
  assert.deepEqual(result.widgets.find(w => w.id === 2)?.directSelectByOptions,
    [{ sourceWidgetId: 1 }, { sourceWidgetId: 6 }]);
});

test("native reciprocal cursor pairs require verified ordinary tables and direct native edges", () => {
  const service = new DocumentUiService();
  const ordinary = { tables: [{ id: "Eleves", fields: { tableRef: 1, summarySourceTable: 0 } }] };
  const build = (tableResponse: unknown, sourceType = "record", sourceColumn = 0,
    targetType = "form", targetSource = 0) => service.build("doc-1", tableResponse, pages, views, {
    records: [
      { id: 1, fields: { parentId: 101, tableRef: 1, parentKey: sourceType,
        linkSrcSectionRef: 2, linkSrcColRef: sourceColumn, linkTargetColRef: 0 } },
      { id: 2, fields: { parentId: 101, tableRef: 1, parentKey: targetType,
        linkSrcSectionRef: targetSource, linkSrcColRef: 0, linkTargetColRef: 0 } }
    ]
  });
  const verify = (context: ReturnType<DocumentUiService["build"]>, accepted: boolean) => {
    const [source, target] = context.pages[0]!.widgets;
    const attempt = () => assertDirectSelectByAllowed(context, source!, target!, true);
    if (accepted) assert.doesNotThrow(attempt);
    else assert.throws(attempt, /cycle/);
  };
  const context = build(ordinary);
  verify(context, true);
  verify(build(ordinary, "record", 0, "form", 1), true); // replay
  verify(build(tables), false); // missing ordinary-table proof
  verify(build({ tables: [{ id: "Eleves", fields: { tableRef: 1, summarySourceTable: 3 } }] }), false);
  verify(build(ordinary, "record", 9), false);
  verify(build(ordinary, "custom"), false);
  verify(build(ordinary, "record", 0, "custom"), false);
  const customPair = build(ordinary, "custom");
  const [customSource, nativeTarget] = customPair.pages[0]!.widgets;
  assert.doesNotThrow(() => assertDirectSelectByAllowed(customPair, customSource!, nativeTarget!, true, true));
  assert.throws(() => assertDirectSelectByAllowed(customPair, customSource!, nativeTarget!, false, true), /not allowed/);
  const reverseReplay = build(ordinary, "record", 0, "custom", 1);
  const [nativeSource, customTarget] = reverseReplay.pages[0]!.widgets;
  assert.doesNotThrow(() => assertDirectSelectByAllowed(reverseReplay, nativeSource!, customTarget!, false, true));
  const reverseNew = build(ordinary, "record", 0, "custom");
  const [reverseSource, reverseTarget] = reverseNew.pages[0]!.widgets;
  assert.throws(() => assertDirectSelectByAllowed(reverseNew, reverseSource!, reverseTarget!, false, true), /cycle/);
  const customColumn = build(ordinary, "custom", 9);
  const [columnSource, columnTarget] = customColumn.pages[0]!.widgets;
  assert.throws(() => assertDirectSelectByAllowed(customColumn, columnSource!, columnTarget!, true, true), /cycle/);
  const [source, target] = context.pages[0]!.widgets;
  assert.throws(() => resolveColumnSelectByAllowed(context, ordinary, source!, target!,
    { sourceWidgetId: 1, targetColumnId: "Other" }), /cycle/);
  const projected = service.getPageWidgets(context, 101);
  assert.deepEqual(projected.widgets.find(w => w.id === 2)?.directSelectByOptions, [{ sourceWidgetId: 1 }]);
  assert.equal(JSON.stringify(projected).includes("nativeCursorCycleEligible"), false);
});

test("bounds discovery output and marks incomplete lists deterministically", () => {
  const service = new DocumentUiService();
  const context = service.build("doc-1", tables, pages, views, { records:
    Array.from({ length: 40 }, (_, i) => ({ id: 40 - i,
      fields: { parentId: 101, tableRef: 1, parentKey: "record" } }))
  });
  const result = service.getPageWidgets(context, 101);
  assert.equal(result.widgets.reduce((n, w) => n + w.directSelectByOptions.length, 0), 1000);
  assert.deepEqual(result.widgets[0]?.directSelectByOptions[0], { sourceWidgetId: 2 });
  assert.equal(result.widgets[0]?.directSelectByOptionsTruncated, false);
  assert.equal(result.widgets[25]?.directSelectByOptions.length, 25);
  assert.equal(result.widgets[25]?.directSelectByOptionsTruncated, true);
  assert.equal(result.widgets[39]?.directSelectByOptionsTruncated, true);
  assert.deepEqual(result.widgets[39]?.directSelectByOptions, []);
});

test("bounds rejected candidate work even when no options are produced", () => {
  const service = new DocumentUiService();
  const context = service.build("doc-1", tables, pages, views, { records:
    Array.from({ length: 101 }, (_, i) => ({ id: i + 1,
      fields: { parentId: 101, tableRef: 1, parentKey: "chart" } }))
  });
  const result = service.getPageWidgets(context, 101);
  assert.equal(result.widgets.every(w => w.directSelectByOptions.length === 0), true);
  assert.equal(result.widgets[98]?.directSelectByOptionsTruncated, false);
  assert.equal(result.widgets[99]?.directSelectByOptionsTruncated, true);
  assert.equal(result.widgets[100]?.directSelectByOptionsTruncated, true);
});

test("grid reference dropdown inspection distinguishes persisted column inheritance, overrides and incomplete state", () => {
  const service = new DocumentUiService();
  const secret = "PRIVATE_PREDICATE_LITERAL";
  const condition = JSON.stringify({dropdownCondition: {text: 'choice.Name == "' + secret + '"'}});
  const expanded = { tables: [
    { id: "Eleves", fields: { tableRef: 1 }, columns:
      ["Inherited", "Overridden", "ExplicitEmpty", "Missing", "Malformed", "Plain"].map((id, i) => ({
        id, fields: {colRef: 10 + i, type: id === "Plain" ? "Text" : "Ref:Enseignants",
          widgetOptions: id === "Missing" ? undefined : condition}
      })) },
    { id: "Enseignants", fields: { tableRef: 2 }, columns: [
      {id: "Name", fields: {colRef: 30, type: "Text", widgetOptions: ""}}
    ]}
  ] };
  const fieldOptions = ["", condition, "{}", undefined, "{invalid", ""];
  const fields = {records: fieldOptions.map((widgetOptions, i) => ({
    id: 401 + i, fields: {parentId: 202, colRef: 10 + i, parentPos: i + 1, widgetOptions}
  }))};
  const context = service.build("doc-1", expanded, pages, views, sections, fields);
  const output = service.getPageWidgets(context, 101, expanded, fields);
  const target = output.widgets.find(w => w.id === 202);
  assert.deepEqual(target?.referenceDropdowns, {status: "incomplete", fields: [
    {columnId: "Inherited", columnPredicate: "protected", fieldOptionsSource: "column"},
    {columnId: "Overridden", columnPredicate: "protected", fieldOptionsSource: "field", fieldPredicate: "protected"},
    {columnId: "ExplicitEmpty", columnPredicate: "protected", fieldOptionsSource: "field", fieldPredicate: "absent"},
    {columnId: "Missing", columnPredicate: "incomplete", fieldOptionsSource: "unknown"},
    {columnId: "Malformed", columnPredicate: "protected", fieldOptionsSource: "unknown"}
  ]});
  assert.equal(JSON.stringify(target?.referenceDropdowns).includes(secret), false);
  assert.equal(service.getPageWidgets(context, 101).widgets.find(w => w.id === 202)?.referenceDropdowns, undefined);
  const missing = service.getPageWidgets(context, 101, expanded).widgets.find(w => w.id === 202);
  assert.deepEqual(missing?.referenceDropdowns, {status: "incomplete", fields: []});
});

test("summary drill-down shares direct-link discovery and rejects reverse, cyclic and custom targets",()=>{
  const service=new DocumentUiService();
  const native={tables:[
    {id:"Orders",fields:{tableRef:1,summarySourceTable:0}},
    {id:"Orders_summary_Region",fields:{tableRef:2,summarySourceTable:1}},
    {id:"Other",fields:{tableRef:3,summarySourceTable:0}},
    {id:"Orders_summary_Region_Status",fields:{tableRef:4,summarySourceTable:1}}
  ]};
  const widget=(id:number,tableRef:number,type="record",source=0)=>({id,fields:{
    parentId:101,tableRef,parentKey:type,linkSrcSectionRef:source,linkSrcColRef:0,linkTargetColRef:0}});
  const build=(source=0)=>service.build("doc-1",native,pages,views,{records:[
    widget(1,1),widget(2,2,"record",source),widget(3,3),widget(4,1,"custom"),widget(5,4)]});
  const context=build(),[detail,summary,other,custom,fine]=context.pages[0]!.widgets;
  const pairs=new Map([[2,{sourceTableRef:1,groupByColumnIds:["Region"]}],
    [4,{sourceTableRef:1,groupByColumnIds:["Region","Status"]}]]);
  assert.doesNotThrow(()=>assertDirectSelectByAllowed(context,summary!,fine!,false,false,pairs));
  assert.throws(()=>assertDirectSelectByAllowed(context,fine!,summary!,false,false,pairs));
  assert.doesNotThrow(()=>assertDirectSelectByAllowed(context,summary!,detail!,false,false,pairs));
  for(const [a,b] of [[detail,summary],[summary,other],[summary,custom]])
    assert.throws(()=>assertDirectSelectByAllowed(context,a!,b!,false,false,pairs));
  assert.throws(()=>assertDirectSelectByAllowed(context,summary!,detail!));
  const cyclic=build(1);
  assert.throws(()=>assertDirectSelectByAllowed(cyclic,cyclic.pages[0]!.widgets[1]!,cyclic.pages[0]!.widgets[0]!,false,false,pairs),/cycle/);
  const projected=service.getPageWidgets(context,101,undefined,undefined,pairs);
  assert(projected.widgets.find(w=>w.id===1)?.directSelectByOptions.some(option=>option.sourceWidgetId===2));
  assert(!projected.widgets.find(w=>w.id===2)?.directSelectByOptions.some(option=>option.sourceWidgetId===1||option.sourceWidgetId===5));
  assert(projected.widgets.find(w=>w.id===5)?.directSelectByOptions.some(option=>option.sourceWidgetId===2));
});
