import assert from "node:assert/strict";
import test from "node:test";

import {
  normalizeWidgetFilters,
  resolveWidgetFiltersUpdate,
  verifyWidgetFiltersUpdate
} from "../src/grist/widgetFilters.js";

const tables = {
  tables: [
    {
      id: "People",
      fields: { tableRef: 1 },
      columns: [
        { id: "Name", fields: { colRef: 11, type: "Text" } },
        { id: "Age", fields: { colRef: 12, type: "Numeric" } },
        { id: "City", fields: { colRef: 13, type: "Text" } }
      ]
    }
  ]
};

const widget = { id: 7, tableRef: 1 };

const nativeFilters = {
  records: [
    {
      id: 101,
      fields: {
        viewSectionRef: 7,
        colRef: 11,
        filter: "{\"excluded\":[\"Archive\"]}",
        pinned: false
      }
    },
    {
      id: 102,
      fields: {
        viewSectionRef: 7,
        colRef: 12,
        filter: "{\"min\":18,\"max\":65}",
        pinned: true
      }
    },
    {
      id: 201,
      fields: {
        viewSectionRef: 8,
        colRef: 13,
        filter: "{\"included\":[\"Other\"]}",
        pinned: true
      }
    }
  ]
};

test("normalizes widget filters by stable column ID", () => {
  assert.deepEqual(normalizeWidgetFilters(widget, tables, nativeFilters), {
    filters: [
      {
        columnId: "Age",
        mode: "range",
        min: 18,
        max: 65,
        pinned: true
      },
      {
        columnId: "Name",
        mode: "exclude",
        values: ["Archive"],
        pinned: false
      }
    ]
  });
});

test("plans targeted set/remove while preserving untargeted filters and pinning", () => {
  assert.deepEqual(
    resolveWidgetFiltersUpdate(widget, tables, nativeFilters, [
      {
        columnId: "City",
        mode: "include",
        values: ["Nantes"],
        pinned: true
      },
      { columnId: "Name", mode: "remove" }
    ]),
    {
      expected: [
        {
          columnId: "Age",
          mode: "range",
          min: 18,
          max: 65,
          pinned: true
        },
        {
          columnId: "City",
          mode: "include",
          values: ["Nantes"],
          pinned: true
        }
      ],
      removeFilterIds: [101],
      update: [],
      add: [
        {
          columnRef: 13,
          filterJson: "{\"included\":[\"Nantes\"]}",
          pinned: true
        }
      ]
    }
  );
});

test("updates filter content and pinning without replacing its native record", () => {
  const plan = resolveWidgetFiltersUpdate(widget, tables, nativeFilters, [
    {
      columnId: "Name",
      mode: "include",
      values: ["Alice", "Bob"],
      pinned: true
    }
  ]);
  assert.deepEqual(plan.removeFilterIds, []);
  assert.deepEqual(plan.add, []);
  assert.deepEqual(plan.update, [
    {
      filterId: 101,
      filterJson: "{\"included\":[\"Alice\",\"Bob\"]}",
      pinned: true
    }
  ]);
});

test("fails closed on unsupported native state, duplicates and unknown columns", () => {
  assert.deepEqual(
    normalizeWidgetFilters(widget, tables, {
      records: [
        {
          id: 101,
          fields: {
            viewSectionRef: 7,
            colRef: 11,
            filter: "{\"min\":{\"relativeDate\":\"today\"}}",
            pinned: true
          }
        }
      ]
    }),
    { filters: [], protectedFilterColumnIds:["Name"], filtersNormalizationIncomplete: true }
  );

  assert.throws(
    () =>
      resolveWidgetFiltersUpdate(widget, tables, nativeFilters, [
        { columnId: "Name", mode: "exclude", values: ["x", "x"] }
      ]),
    /duplicates/
  );
  assert.throws(
    () =>
      resolveWidgetFiltersUpdate(widget, tables, nativeFilters, [
        { columnId: "Missing", mode: "exclude", values: [] }
      ]),
    /does not exist/
  );
});

test("rejects a targeted update that would exceed the bounded final filter count", () => {
  const columns = Array.from({ length: 201 }, (_, index) => ({
    id: `C${index + 1}`,
    fields: { colRef: index + 1, type: "Text" }
  }));
  const largeTables = {
    tables: [{ id: "Large", fields: { tableRef: 9 }, columns }]
  };
  const largeWidget = { id: 99, tableRef: 9 };
  const filters = {
    records: Array.from({ length: 200 }, (_, index) => ({
      id: index + 1,
      fields: {
        viewSectionRef: 99,
        colRef: index + 1,
        filter: "{\"excluded\":[]}",
        pinned: false
      }
    }))
  };

  assert.throws(
    () =>
      resolveWidgetFiltersUpdate(largeWidget, largeTables, filters, [
        { columnId: "C201", mode: "include", values: ["x"] }
      ]),
    /at most 200 columns after the update/
  );
});

test("supports idempotent removal and preserves existing pinning when omitted", () => {
  const plan = resolveWidgetFiltersUpdate(widget, tables, nativeFilters, [
    { columnId: "City", mode: "remove" },
    { columnId: "Name", mode: "exclude", values: ["Archive"] }
  ]);
  assert.deepEqual(plan.removeFilterIds, []);
  assert.deepEqual(plan.update, []);
  assert.deepEqual(
    plan.expected.find((filter) => filter.columnId === "Name"),
    {
      columnId: "Name",
      mode: "exclude",
      values: ["Archive"],
      pinned: false
    }
  );
});


test("relative date bounds are native typed sequences, preserved on read and replay",()=>{
  const dateTables={tables:[{id:"People",fields:{tableRef:1},columns:[
    ...tables.tables[0]!.columns,{id:"Day",fields:{colRef:14,type:"Date"}},
    {id:"Moment",fields:{colRef:15,type:"DateTime:Europe/Paris"}}
  ]}]};
  const min=[{quantity:-7,unit:"day" as const}],max=[{quantity:0,unit:"day" as const}];
  const period=[{quantity:-1,unit:"month" as const,endOf:true},{quantity:1,unit:"day" as const}];
  const records={records:[...nativeFilters.records,{id:103,fields:{viewSectionRef:7,colRef:14,
    filter:JSON.stringify({min,max}),pinned:false}}]};
  const read=normalizeWidgetFilters(widget,dateTables,records);
  assert("filters" in read);
  assert.deepEqual(read.filters.find(filter=>filter.columnId==="Day"),{columnId:"Day",mode:"range",min,max,pinned:false});
  const replay=resolveWidgetFiltersUpdate(widget,dateTables,records,[{columnId:"Day",mode:"range",min,max}]);
  assert.deepEqual(replay.update,[]);
  const plan=resolveWidgetFiltersUpdate(widget,dateTables,records,[{columnId:"Moment",mode:"range",min:period,max:1796083200}]);
  assert.deepEqual(plan.add,[{columnRef:15,filterJson:JSON.stringify({min:period,max:1796083200}),pinned:true}]);
  assert.deepEqual(plan.expected.find(filter=>filter.columnId==="Day"),read.filters.find(filter=>filter.columnId==="Day"));
  for(const bad of [[],[{quantity:0.5,unit:"day"}],[{quantity:3661,unit:"day"}],
    [{quantity:0,unit:"hour"}],[{quantity:0,unit:"month"},{quantity:0,unit:"week"}],
    [{quantity:0,unit:"day",raw:"private"}]]) {
    assert.throws(()=>resolveWidgetFiltersUpdate(widget,dateTables,records,[{columnId:"Day",mode:"range",min:bad as never}]),/Relative/);
  }
  assert.throws(()=>resolveWidgetFiltersUpdate(widget,dateTables,records,[{columnId:"Age",mode:"range",min}]),/Date/);
  assert.deepEqual(normalizeWidgetFilters(widget,dateTables,{records:[{id:104,fields:{viewSectionRef:7,colRef:12,
    filter:JSON.stringify({min}),pinned:true}}]}),{filters:[],protectedFilterColumnIds:["Age"],filtersNormalizationIncomplete:true});
});


test("protected native neighbors retain stable identities and exact private snapshots without exposing values",()=>{
  const protectedRow={id:103,fields:{viewSectionRef:7,colRef:13,filter:'{"futureOption":"PRIVATE_MARKER"}',pinned:false}};
  const records={records:[...nativeFilters.records,protectedRow]};
  const projection=normalizeWidgetFilters(widget,tables,records);
  assert("filters" in projection);
  assert.equal(projection.filters.length,2);
  assert.deepEqual(projection.protectedFilterColumnIds,["City"]);
  assert.equal(projection.filtersNormalizationIncomplete,true);
  assert(!JSON.stringify(projection).includes("PRIVATE_MARKER"));
  const plan=resolveWidgetFiltersUpdate(widget,tables,records,[{columnId:"Name",mode:"remove"}]);
  assert.deepEqual(plan.removeFilterIds,[101]);
  const after={records:records.records.filter(row=>row.id!==101)};
  assert(verifyWidgetFiltersUpdate(widget,tables,after,plan));
  assert(!verifyWidgetFiltersUpdate(widget,tables,{records:after.records.map(row=>row.id===103?{...row,id:104}:row)},plan));
  protectedRow.fields.filter='{"futureOption":"CHANGED"}';
  assert(!verifyWidgetFiltersUpdate(widget,tables,after,plan));
  for(const request of [{columnId:"City",mode:"remove" as const},{columnId:"City",mode:"include" as const,values:["x"]}])
    assert.throws(()=>resolveWidgetFiltersUpdate(widget,tables,records,[request]),/protected/);
  const ambiguous={records:[...records.records,{...protectedRow,id:104}]};
  assert.deepEqual(normalizeWidgetFilters(widget,tables,ambiguous),{filtersNormalizationIncomplete:true});
  assert.throws(()=>resolveWidgetFiltersUpdate(widget,tables,ambiguous,[{columnId:"Age",mode:"remove"}]),/incomplete/);
});
