import assert from "node:assert/strict";
import test from "node:test";

import {
  MAX_SUMMARY_GROUP_BY_COLUMNS,
  findSummaryTableRef,
  resolveSummaryCreationPlan,
  verifySummaryCreation,
  withNativeSummaryColumns, readNativeSummaryGroup, classifySummaryMembership,
  hasSummaryDrillDownCandidate, summaryDrillDownGroups, canSummaryDrillDown
} from "../src/grist/summaryTables.js";

const metadata = {
  tables: [
    {
      id: "Orders",
      fields: { tableRef: 2, summarySourceTable: 0 },
      columns: [
        { id: "Region", fields: { colRef: 11, type: "Text" } },
        { id: "Status", fields: { colRef: 12, type: "Choice" } },
        { id: "Amount", fields: { colRef: 13, type: "Numeric" } }
      ]
    },
    {
      id: "Orders_summary_Region_Status",
      fields: { tableRef: 4, summarySourceTable: 2 },
      columns: [
        { id: "Region", fields: { colRef: 31, type: "Text", summarySourceCol: 11 } },
        { id: "Status", fields: { colRef: 32, type: "Choice", summarySourceCol: 12 } },
        { id: "count", fields: { colRef: 33, type: "Int", summarySourceCol: 0 } }
      ]
    }
  ]
};

test("summary plan resolves stable source column IDs to private Grist refs", () => {
  assert.deepEqual(resolveSummaryCreationPlan(metadata, "Orders", ["Region", "Status"]), {
    sourceTableId: "Orders",
    sourceTableRef: 2,
    groupByColumnIds: ["Region", "Status"],
    groupByColumnRefs: [11, 12]
  });
});

test("summary verification proves source table and exact group-by membership", () => {
  const plan = resolveSummaryCreationPlan(metadata, "Orders", ["Status", "Region"]);
  assert.deepEqual(verifySummaryCreation(metadata, plan, 4), {
    sourceTableId: "Orders",
    summaryTableId: "Orders_summary_Region_Status",
    groupByColumnIds: ["Status", "Region"]
  });
});

test("summary planning rejects generated summary sources and ambiguous group lists", () => {
  assert.throws(
    () => resolveSummaryCreationPlan(metadata, "Orders_summary_Region_Status", ["Region"]),
    /already a generated summary table/
  );
  assert.throws(
    () => resolveSummaryCreationPlan(metadata, "Orders", ["Region", "Region"]),
    /duplicated/
  );
  assert.throws(
    () => resolveSummaryCreationPlan(metadata, "Orders", ["Missing"]),
    /does not exist/
  );
});

test("summary planning enforces its independent group-by bound", () => {
  const ids = Array.from(
    { length: MAX_SUMMARY_GROUP_BY_COLUMNS + 1 },
    (_, index) => `C${index}`
  );
  assert.throws(() => resolveSummaryCreationPlan(metadata, "Orders", ids), /at most/);
});

test("native hidden grouping cannot be mistaken for a grand total", () => {
  const visible = {
    tables: [metadata.tables[0]!, {
      id: "Orders_summary_Manual", fields: { tableRef: 4, summarySourceTable: 2 },
      columns: [{ id: "count", fields: { colRef: 33, summarySourceCol: 0 } }]
    }]
  };
  const records = visible.tables.flatMap(table => table.columns.map(column => ({
    id: column.fields.colRef,
    fields: { summarySourceCol: 0, ...column.fields, parentId: table.fields.tableRef, colId: column.id }
  })));
  const hiddenRecords = [
    { id: 14, fields: { colId: "manualSort", parentId: 2, colRef: 14, summarySourceCol: 0 } },
    { id: 34, fields: { colId: "gristHelper_Key", parentId: 4, colRef: 34, summarySourceCol: 14 } }
  ];
  const complete = withNativeSummaryColumns(visible, { records: [...records, ...hiddenRecords] }, 20);
  const grandTotal = resolveSummaryCreationPlan(visible, "Orders", []);
  assert.equal(findSummaryTableRef(complete, grandTotal), undefined);
  assert.throws(() => withNativeSummaryColumns(visible, {
    records: [...records, { id: 34, fields: { colId: "", parentId: 0 } }]
  }, 20), /incomplete or ambiguous/);
});

test("summary drill-down requires visible scalar group provenance, not inferred names or hidden keys",()=>{
  const records=metadata.tables.flatMap(table=>table.columns.map(column=>({
    id:column.fields.colRef,fields:{summarySourceCol:0,...column.fields,parentId:table.fields.tableRef,colId:column.id}
  })));
  const complete=withNativeSummaryColumns(metadata,{records},100);
  assert(hasSummaryDrillDownCandidate(metadata,[2,4]));
  assert(!hasSummaryDrillDownCandidate(metadata,[2]));
  assert.deepEqual([...summaryDrillDownGroups(metadata,complete)],[[4,{sourceTableRef:2,groupByColumnIds:["Region","Status"]}]]);
  const hidden=withNativeSummaryColumns(metadata,{records:[...records,
    {id:34,fields:{parentId:4,colId:"gristHelper_Key",summarySourceCol:13}}]},100);
  assert.deepEqual([...summaryDrillDownGroups(metadata,hidden)],[]);
  const opaque=structuredClone(metadata);
  opaque.tables[0]!.columns[0]!.fields.type="Attachments";
  opaque.tables[1]!.columns[0]!.fields.type="Attachments";
  assert.deepEqual([...summaryDrillDownGroups(opaque,complete)],[]);
  const mismatched=structuredClone(metadata);
  mismatched.tables[1]!.columns[0]!.fields.type="Numeric";
  assert.deepEqual([...summaryDrillDownGroups(mismatched,complete)],[]);
  assert.throws(()=>summaryDrillDownGroups({tables:[...metadata.tables,metadata.tables[0]]},complete),/ambiguous/);
});

test("native summary grouping identifies the canonical group without exposing internal references",()=>{
  const visible=structuredClone(metadata);
  visible.tables[1]!.columns.push({id:"group",fields:{colRef:34,type:"RefList:Orders",summarySourceCol:0,
    isFormula:true,formula:"table.getSummarySourceGroup(rec)"}} as never);
  const records=visible.tables.flatMap(table=>table.columns.map(column=>({
    id:column.fields.colRef,fields:{summarySourceCol:0,...column.fields,parentId:table.fields.tableRef,colId:column.id}
  })));
  const complete=withNativeSummaryColumns(visible,{records},100);
  const tableId="Orders_summary_Region_Status";
  assert.deepEqual(readNativeSummaryGroup(visible,complete,tableId),{status:"observed",sourceTableId:"Orders",
    groupByColumnIds:["Region","Status"],nativeGroupSupported:true});
  assert.deepEqual(readNativeSummaryGroup(visible,complete,"Orders"),{status:"unsupported"});
  const changed=structuredClone(visible);
  Object.assign(changed.tables[1]!.columns.find(c=>c.id==="group")!.fields,{formula:"Orders.all"});
  const unsupportedGroup=readNativeSummaryGroup(changed,complete,tableId);
  assert.equal(unsupportedGroup.status,"observed");
  if(unsupportedGroup.status==="observed")assert.equal(unsupportedGroup.nativeGroupSupported,false);
});

test("native summary membership requires returned source rows and exact typed group cells",()=>{
  const pairs=[{sourceRecordId:1,targetRecordId:2},{sourceRecordId:2,targetRecordId:2},
    {sourceRecordId:9,targetRecordId:2},{sourceRecordId:1,targetRecordId:3},
    {sourceRecordId:1,targetRecordId:4},{sourceRecordId:1,targetRecordId:5}];
  const source={records:[{id:1,fields:{Secret:"hidden"}},{id:2,fields:{}}]};
  const summary={records:[{id:2,fields:{group:["r","Orders",[1,9,888]]}},
    {id:3,fields:{group:["C"]}},{id:4,fields:{group:["E","secret"]}}]};
  const result=classifySummaryMembership(source,summary,"Orders",pairs,8)!;
  assert.deepEqual(result.map(p=>p.membership),["member","not_member","not_returned","censored","error","not_returned"]);
  assert(!JSON.stringify(result).includes("888")&&!JSON.stringify(result).includes("secret"));
  assert.equal(classifySummaryMembership({records:[...source.records,{id:99}]},summary,"Orders",pairs,8),undefined);
  assert.throws(()=>classifySummaryMembership(source,summary,"Orders",pairs,1));
});

test("summary drill-down verifies native list flattening and exact public reference targets",()=>{
  const visible=structuredClone(metadata);
  visible.tables.push({id:"People",fields:{tableRef:5,summarySourceTable:0},
    columns:[{id:"Name",fields:{colRef:51,type:"Text"}}]});
  const source=visible.tables[0]!.columns[0]!,summary=visible.tables[1]!.columns[0]!;
  const complete=()=>{
    const records=visible.tables.flatMap(table=>table.columns.map(column=>({
      id:column.fields.colRef,fields:{summarySourceCol:0,...column.fields,parentId:table.fields.tableRef,colId:column.id}
    })));
    return withNativeSummaryColumns(visible,{records},100);
  };
  for(const [a,b,accepted] of [
    ["ChoiceList","Choice",true],["RefList:People","Ref:People",true],
    ["Ref:People","Ref:People",true],["ChoiceList","ChoiceList",false],
    ["RefList:People","RefList:People",false],["RefList:People","Ref:Orders",false],
    ["RefList:Missing","Ref:Missing",false],["RefList:_grist_Tables","Ref:_grist_Tables",false],
    ["Attachments","Ref:_grist_Attachments",false]
  ] as const){
    source.fields.type=a;
    summary.fields.type=b;
    assert.deepEqual([...summaryDrillDownGroups(visible,complete())],accepted?[[4,{sourceTableRef:2,groupByColumnIds:["Region","Status"]}]]:[],a+" -> "+b);
  }
  source.fields.type="RefList:People";
  summary.fields.type="Ref:People";
  visible.tables[2]!.fields.summarySourceTable=2;
  assert.deepEqual([...summaryDrillDownGroups(visible,complete())],[]);
});

test("summary levels require the same verified source and a strict complete group-key subset",()=>{
  const visible=structuredClone(metadata);
  const fine=visible.tables[1]!;
  const add=(id:string,ref:number,cols:typeof fine.columns,source=2)=>{
    visible.tables.push({id,fields:{tableRef:ref,summarySourceTable:source},columns:cols});
  };
  add("Orders_summary_Region",5,[{id:"Region",fields:{colRef:51,type:"Text",summarySourceCol:11}}]);
  add("Orders_summary_Status",6,[{id:"Status",fields:{colRef:61,type:"Choice",summarySourceCol:12}}]);
  add("Orders_summary_Amount",7,[{id:"Amount",fields:{colRef:71,type:"Numeric",summarySourceCol:13}}]);
  add("Orders_summary",8,[{id:"count",fields:{colRef:81,type:"Int",summarySourceCol:0}}]);
  add("Orders_summary_Equal",9,[{id:"Region",fields:{colRef:91,type:"Text",summarySourceCol:11}}]);
  add("Other",10,[{id:"Region",fields:{colRef:101,type:"Text",summarySourceCol:0}},
    {id:"Status",fields:{colRef:102,type:"Choice",summarySourceCol:0}}],0);
  add("Other_summary_Region_Status",11,[{id:"Region",fields:{colRef:111,type:"Text",summarySourceCol:101}},
    {id:"Status",fields:{colRef:112,type:"Choice",summarySourceCol:102}}],10);
  const complete=()=>{
    const records=visible.tables.flatMap(table=>table.columns.map(column=>({
      id:column.fields.colRef,fields:{summarySourceCol:0,...column.fields,parentId:table.fields.tableRef,colId:column.id}
    })));
    return withNativeSummaryColumns(visible,{records},100);
  };
  assert(hasSummaryDrillDownCandidate(visible,[4,5]));
  assert(!hasSummaryDrillDownCandidate(visible,[5]));
  const groups=summaryDrillDownGroups(visible,complete());
  for(const [a,b] of [[5,4],[6,4],[4,2],[11,10]])assert(canSummaryDrillDown(groups,a!,b!));
  for(const [a,b] of [[4,5],[5,6],[5,7],[8,4],[5,9],[5,5],[2,4],[5,11],[11,2]])assert(!canSummaryDrillDown(groups,a!,b!));
  fine.columns[0]!.fields.type="Numeric";
  assert(!canSummaryDrillDown(summaryDrillDownGroups(visible,complete()),5,4));
});
