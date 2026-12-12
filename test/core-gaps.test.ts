import assert from "node:assert/strict";
import test from "node:test";

import {
  normalizeCalendarConfig,
  resolveCalendarConfigUpdate, planGuardedCalendarConfig
} from "../src/grist/calendarConfig.js";
import {
  resolveReferenceDisplayMutation,
  verifyReferenceDisplayMutation
} from "../src/grist/referenceDisplay.js";
import { GristUiActionsAdapter } from "../src/grist/uiActionsAdapter.js";

const eventTables = {
  tables: [
    {
      id: "Events",
      fields: { tableRef: 1 },
      columns: [
        { id: "Title", fields: { colRef: 11, type: "Text" } },
        { id: "Start", fields: { colRef: 12, type: "DateTime:UTC" } },
        { id: "End", fields: { colRef: 13, type: "Date" } },
        { id: "AllDay", fields: { colRef: 14, type: "Bool" } },
        { id: "Kind", fields: { colRef: 15, type: "Choice" } },
        { id: "FlexibleTitle", fields: { colRef: 16, type: "Any" } },
        { id: "FlexibleType", fields: { colRef: 17, type: "Any" } },
        { id: "BadTitle", fields: { colRef: 18, type: "Int" } },
        { id: "BadType", fields: { colRef: 19, type: "Text" } }
      ]
    }
  ]
};

test("calendarConfig resolves stable IDs and preserves unrelated options", () => {
  const widget = {
    id: 7,
    type: "calendar",
    tableId: "Events",
    tableRef: 1,
    options: { unrelated: { keep: true } }
  };
  const resolved = resolveCalendarConfigUpdate(widget, eventTables, {
    titleColumnId: "Title",
    startDateColumnId: "Start",
    endDateColumnId: "End",
    allDayColumnId: "AllDay",
    typeColumnId: "Kind"
  });

  assert.deepEqual(resolved.options.unrelated, { keep: true });
  const customView = JSON.parse(String(resolved.options.customView));
  assert.deepEqual(customView.columnsMapping, {
    startDate: 12,
    title: 11,
    endDate: 13,
    isAllDay: 14,
    type: 15
  });

  const normalized = normalizeCalendarConfig(
    { ...widget, options: resolved.options },
    eventTables
  );
  assert.deepEqual(normalized, {
    calendarConfig: {
      startDateColumnId: "Start",
      titleColumnId: "Title",
      endDateColumnId: "End",
      allDayColumnId: "AllDay",
      typeColumnId: "Kind"
    }
  });
});

test("calendarConfig rejects unusable start-date mappings", () => {
  assert.throws(
    () =>
      resolveCalendarConfigUpdate(
        {
          id: 7,
          type: "calendar",
          tableId: "Events",
          tableRef: 1,
          options: {}
        },
        eventTables,
        { titleColumnId: "Title", startDateColumnId: "Title" }
      ),
    /expected Date or DateTime/
  );
});

test("calendarConfig matches Grist non-strict title/type mapping semantics", () => {
  const widget = {
    id: 7,
    type: "calendar",
    tableId: "Events",
    tableRef: 1,
    options: {}
  };

  assert.doesNotThrow(() =>
    resolveCalendarConfigUpdate(widget, eventTables, {
      titleColumnId: "FlexibleTitle",
      startDateColumnId: "Start",
      typeColumnId: "FlexibleType"
    })
  );
  assert.throws(
    () =>
      resolveCalendarConfigUpdate(widget, eventTables, {
        titleColumnId: "BadTitle",
        startDateColumnId: "Start"
      }),
    /expected Text or Any/
  );
  assert.throws(
    () =>
      resolveCalendarConfigUpdate(widget, eventTables, {
        titleColumnId: "Title",
        startDateColumnId: "Start",
        typeColumnId: "BadType"
      }),
    /expected Choice or ChoiceList or Any/
  );
});

test("visibleColumnId rejects same-batch self-reference target relabels", () => {
  for (const relationType of ["Ref:People", "RefList:People"]) {
    const before = {
      tables: [
        {
          id: "People",
          fields: { tableRef: 1 },
          columns: [
            { id: "Name", fields: { colRef: 11, type: "Text" } },
            { id: "Manager", fields: { colRef: 12, type: relationType } }
          ]
        }
      ]
    };

    assert.throws(
      () =>
        resolveReferenceDisplayMutation(before, "People", [
          { id: "Manager", fields: { visibleColumnId: "Name" } },
          { id: "Name", fields: { label: "Display name" } }
        ]),
      /target column is relabelled in the same bounded update/
    );
  }
});

test("visibleColumnId uses the same stable semantics for RefList", () => {
  const before = {
    tables: [
      {
        id: "Customers",
        fields: { tableRef: 1 },
        columns: [{ id: "Name", fields: { colRef: 12, type: "Text" } }]
      },
      {
        id: "Orders",
        fields: { tableRef: 2 },
        columns: [
          { id: "Customers", fields: { colRef: 23, type: "RefList:Customers" } }
        ]
      }
    ]
  };
  const plan = resolveReferenceDisplayMutation(before, "Orders", [
    { id: "Customers", fields: { visibleColumnId: "Name" } }
  ]);
  assert.deepEqual(plan.actions, [
    ["UpdateRecord", "_grist_Tables_column", 23, { visibleCol: 12 }],
    ["SetDisplayFormula", "Orders", null, 23, "$Customers.Name"]
  ]);
});

test("visibleColumnId resolves to private refs and native display formula atomically", () => {
  const before = {
    tables: [
      {
        id: "Customers",
        fields: { tableRef: 1 },
        columns: [
          { id: "Name", fields: { colRef: 12, type: "Text" } }
        ]
      },
      {
        id: "Orders",
        fields: { tableRef: 2 },
        columns: [
          { id: "Customer", fields: { colRef: 21, type: "Ref:Customers" } }
        ]
      }
    ]
  };

  const plan = resolveReferenceDisplayMutation(before, "Orders", [
    { id: "Customer", fields: { visibleColumnId: "Name" } }
  ]);
  assert.deepEqual(plan.actions, [
    [
      "UpdateRecord",
      "_grist_Tables_column",
      21,
      { visibleCol: 12 }
    ],
    ["SetDisplayFormula", "Orders", null, 21, "$Customer.Name"]
  ]);

  const after = {
    tables: [
      {
        id: "Customers",
        fields: { tableRef: 1 },
        columns: [
          { id: "Name", fields: { colRef: 12, type: "Text" } }
        ]
      },
      {
        id: "Orders",
        fields: { tableRef: 2 },
        columns: [
          {
            id: "Customer",
            fields: {
              colRef: 21,
              type: "Ref:Customers",
              visibleCol: 12,
              displayCol: 22
            }
          },
          {
            id: "gristHelper_Display",
            fields: {
              colRef: 22,
              type: "Text",
              isFormula: true,
              formula: "$Customer.Name"
            }
          }
        ]
      }
    ]
  };
  const hiddenOrderColumns = {
    columns: [
      {
        id: "Customer",
        fields: {
          colRef: 21,
          type: "Ref:Customers",
          visibleCol: 12,
          displayCol: 22
        }
      },
      {
        id: "gristHelper_Display",
        fields: {
          colRef: 22,
          type: "Text",
          isFormula: true,
          formula: "$Customer.Name"
        }
      }
    ]
  };
  assert.doesNotThrow(() =>
    verifyReferenceDisplayMutation(
      after,
      hiddenOrderColumns,
      "Orders",
      plan.plans
    )
  );
  for (const scenario of ["target_renamed","target_replaced","target_table_replaced",
    "source_table_replaced","source_foreign","source_renamed","wrong_type","foreign_helper",
    "ordinary_helper","not_formula","missing_hidden_helper"] as const) {
    const tables=structuredClone(after) as {tables:Array<{id:string;fields:{tableRef:number};
      columns:Array<{id:string;fields:Record<string,unknown>}>}>};
    const hidden=structuredClone(hiddenOrderColumns) as {columns:Array<{id:string;fields:Record<string,unknown>}>};
    const target=tables.tables[0]!, owner=tables.tables[1]!;
    if(scenario==="target_renamed") target.columns[0]!.id="Renamed";
    if(scenario==="target_replaced") target.columns[0]!.fields.colRef=33;
    if(scenario==="target_table_replaced") target.fields.tableRef=9;
    if(scenario==="source_table_replaced") owner.fields.tableRef=9;
    if(scenario==="source_foreign") target.columns.push(owner.columns.shift()!);
    if(scenario==="source_renamed") hidden.columns[0]!.id="Renamed";
    if(scenario==="wrong_type") hidden.columns[0]!.fields.type="RefList:Customers";
    if(scenario==="foreign_helper") target.columns.push(owner.columns.pop()!);
    if(scenario==="ordinary_helper") hidden.columns[1]!.id="PublicFormula";
    if(scenario==="not_formula") hidden.columns[1]!.fields.isFormula=false;
    if(scenario==="missing_hidden_helper") hidden.columns.pop();
    assert.throws(()=>verifyReferenceDisplayMutation(tables,hidden,"Orders",plan.plans),scenario);
  }
});

test("calendar creation chooses legacy and native storage representations without changing public type", async () => {
  for (const [widgets, expectedType] of [
    [[{
      widgetId: "@gristlabs/widget-calendar",
      source: { pluginId: "bundled/grist-bundled" }
    }], "custom.calendar"],
    [[{ widgetId: "@gristlabs/widget-calendar" }], "calendar"],
    [[], "calendar"]
  ] as const) {
    const observed: unknown[][][] = [];
    const adapter = new GristUiActionsAdapter({
      listWidgets: async () => widgets,
      applyUserActions: async (_documentId: string, actions: unknown[][]) => {
        observed.push(actions);
        return {
          actionNum: 1,
          retValues: [{ tableRef: 2, viewRef: 7, sectionRef: 11 }]
        };
      }
    });

    const result = await adapter.addPageWidget("doc", 7, 2, "calendar");
    assert.deepEqual(result, { pageId: 7, tableRef: 2, widgetId: 11 });
    assert.equal((observed[0]![0] as unknown[])[3], expectedType);
  }
});

test("guarded calendar mappings compare exact parsed native roles, not JSON formatting or defaults",()=>{
  const widget={id:7,type:"calendar",tableId:"Events",tableRef:1,options:{unrelated:{keep:true},
    customView:JSON.stringify({columnsMapping:{opaque:88},other:true})}};
  const prior={titleColumnId:"Title",startDateColumnId:"Start",endDateColumnId:"End",allDayColumnId:"AllDay",typeColumnId:"Kind"};
  const desired={titleColumnId:"Title",startDateColumnId:"Start",allDayColumnId:"AllDay",typeColumnId:"Kind"};
  const before=resolveCalendarConfigUpdate(widget,eventTables,prior).options;
  const target={...widget,options:before};
  const plan=planGuardedCalendarConfig(target,eventTables,desired,prior);
  assert.equal(plan.changed,true);
  assert.deepEqual(JSON.parse(String(plan.options.customView)),{columnsMapping:{opaque:88,startDate:12,title:11,endDate:null,isAllDay:14,type:15},other:true});
  assert.deepEqual(plan.options.unrelated,widget.options.unrelated);
  const formatted={...plan.options,customView:JSON.stringify(JSON.parse(String(plan.options.customView)),null,2)};
  const replay=planGuardedCalendarConfig({...target,options:formatted},eventTables,desired,prior);
  assert.equal(replay.changed,false);assert.deepEqual(replay.options,formatted);
  assert.throws(()=>planGuardedCalendarConfig(target,eventTables,desired,{...prior,typeColumnId:undefined}),/conflicts/);
  assert.throws(()=>planGuardedCalendarConfig({...target,options:formatted},eventTables,desired,{...prior,startDateColumnId:"Title"}),/expected Date or DateTime/);
  const absent=JSON.parse(String(plan.options.customView));delete absent.columnsMapping.endDate;
  assert.throws(()=>planGuardedCalendarConfig({...target,options:{...plan.options,customView:JSON.stringify(absent)}},eventTables,desired,prior),/conflicts/);
});
