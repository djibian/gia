import assert from "node:assert/strict";
import test from "node:test";

import type { AccessPolicy } from "../src/grist/accessPolicy.js";
import { GristApiError, GristTransportError, type GristClient } from "../src/grist/client.js";
import { errorResult } from "../src/mcp/results.js";
import { GristService, PartialBatchError, UncertainWriteError } from "../src/grist/service.js";

function service(
  maxReadRecords = 1000,
  maxWriteRecords = 100,
  writeBatchRecords = 2,
  maxSchemaItems = 10,
  overrides: Record<string, unknown> = {},
  nativeLookupQualified = true
) {
  const observed: unknown[] = [];
  const client = {
    queryRecords: async (documentId: string, tableId: string, options: unknown) => {
      observed.push({ action: "query", documentId, tableId, options });
      return { records: [] };
    },
    createRecords: async (documentId: string, tableId: string, records: unknown) => {
      observed.push({ action: "create", documentId, tableId, records });
      return { records: [] };
    },
    updateRecords: async (documentId: string, tableId: string, records: unknown) => {
      observed.push({ action: "update", documentId, tableId, records });
      return null;
    },
    deleteRecords: async (documentId: string, tableId: string, recordIds: unknown) => {
      observed.push({ action: "delete", documentId, tableId, recordIds });
      return null;
    },
    listTables: async () => ({ tables: [] }),
    listColumns: async (documentId: string, tableId: string, options: unknown) => {
      observed.push({ action: "listColumns", documentId, tableId, options });
      return { columns: [] };
    },
    createTables: async (documentId: string, tables: unknown) => {
      observed.push({ action: "createTables", documentId, tables });
      return { tables: [] };
    },
    updateTables: async (documentId: string, tables: unknown) => {
      observed.push({ action: "updateTables", documentId, tables });
      return null;
    },
    createColumns: async (documentId: string, tableId: string, columns: unknown) => {
      observed.push({ action: "createColumns", documentId, tableId, columns });
      return { columns: [] };
    },
    updateColumns: async (documentId: string, tableId: string, columns: unknown) => {
      observed.push({ action: "updateColumns", documentId, tableId, columns });
      return null;
    },
    deleteColumn: async (documentId: string, tableId: string, columnId: string) => {
      observed.push({ action: "deleteColumn", documentId, tableId, columnId });
      return null;
    },
    applyUserActions: async (documentId: string, actions: unknown) => {
      observed.push({ action: "apply", documentId, actions });
      const first = Array.isArray(actions) && Array.isArray(actions[0]) ? actions[0] : undefined;
      return first?.[0] === "RenameColumn"
        ? { actionNum: 1, retValues: [first[3]] }
        : { actionNum: 1 };
    },
    ...overrides
  } as unknown as GristClient;
  const accessPolicy = {
    assertDocumentAllowed: async (documentId: string) => documentId,
    listAllowedDocuments: async () => []
  } as unknown as AccessPolicy;

  return {
    grist: new GristService(client, accessPolicy, {
      maxReadRecords,
      maxWriteRecords,
      writeBatchRecords,
      nativeLookupQualified,
      maxSchemaItems
    }),
    observed
  };
}

test("ensure_columns creates only missing seeds and preserves later columns",async()=>{
  const existing=new Map<string,{ref:number;type:string}>([
    ["Name",{ref:20,type:"Text"}],
    ["Custom",{ref:21,type:"Int"}]
  ]);
  let writes=0;
  const specs=[
    {id:"Name",fields:{type:"Text"}},
    {id:"StartDate",fields:{type:"Date"}}
  ];
  const {grist}=service(1000,100,2,20,{
    listColumns:async()=>({columns:[...existing].map(([id,meta])=>({
      id,fields:{colRef:meta.ref,type:meta.type}
    }))}),
    createColumns:async(_doc:string,_table:string,missing:typeof specs)=>{
      writes++;
      assert.deepEqual(missing,[specs[1]]);
      existing.set("StartDate",{ref:22,type:"Date"});
      return {columns:[{id:"StartDate"}]};
    }
  });
  assert.deepEqual(await grist.ensureColumns("doc","Stage",specs,{preview:true}),{
    documentId:"doc",tableId:"Stage",preview:true,existingColumnIds:["Name"],pendingColumnIds:["StartDate"]});
  assert.equal(writes,0);assert.equal(existing.has("StartDate"),false);
  const first=await grist.ensureColumns("doc","Stage",specs) as Record<string,unknown>;
  assert.equal(first.changed,true);assert.equal(first.persistedSchemaVerified,true);
  assert.deepEqual(first.columns,[{id:"Name",created:false},{id:"StartDate",created:true}]);
  const second=await grist.ensureColumns("doc","Stage",specs) as Record<string,unknown>;
  assert.equal(second.changed,false);assert.equal(writes,1);
  assert.deepEqual(await grist.ensureColumns("doc","Stage",specs,{preview:true}),{
    documentId:"doc",tableId:"Stage",preview:true,existingColumnIds:["Name","StartDate"],pendingColumnIds:[]});
  await assert.rejects(()=>grist.ensureColumns("doc","Stage",[
    {id:"Name",fields:{type:"Bool"}},
    {id:"MustNotExist",fields:{type:"Text"}}
  ]),/conflicts/);
  assert.equal(writes,1);assert.equal(existing.has("MustNotExist"),false);
});

test("ensure_columns fails closed on invalid and ambiguous seeds",async()=>{
  let writes=0,reads=0;
  const {grist}=service(1000,100,2,20,{
    listColumns:async()=>{reads++;return {columns:[]};},
    createColumns:async()=>{writes++;return {columns:[{id:"Flag"}]};}
  });
  const invalid=[
    [{id:"Flag",fields:{type:"Silly"}}],
    [{id:"Flag",fields:{type:"Bool",label:"extra"}}],
    [{id:"Flag"}],
    [{id:"Flag",fields:{type:"Bool"}},{id:"Flag",fields:{type:"Int"}}]
  ];
  for(const specs of invalid){
    await assert.rejects(()=>grist.ensureColumns("doc","Stage",specs),
      /type|Column IDs/);
  }
  assert.equal(reads,0);assert.equal(writes,0);
  await assert.rejects(()=>grist.ensureColumns("doc","Stage",[
    {id:"Flag",fields:{type:"Bool"}}
  ]),/do not retry.*blindly/);
  assert.equal(writes,1);
  const ambiguous=service(1000,100,2,20,{
    listColumns:async()=>({columns:[{
      id:"Existing",fields:{colRef:0,type:"Text"}
    }]}),
    createColumns:async()=>{writes++;return {columns:[{id:"Flag"}]};}
  });
  await assert.rejects(()=>ambiguous.grist.ensureColumns("doc","Stage",[
    {id:"Flag",fields:{type:"Bool"}}
  ]),/identity\/type/);
  assert.equal(writes,1);
});

test("ensure_columns creates and reuses formula seeds without changing prior state", async () => {
  const stored=new Map<string,{ref:number;type:string;isFormula:boolean;formula:string}>([
    ["Base",{ref:30,type:"Numeric",isFormula:false,formula:""}]
  ]);
  const input=[{id:"Double",fields:{type:"Any",isFormula:true,formula:"$Base * 2"}}];
  let writes=0;
  const {grist}=service(1000,100,2,20,{
    listColumns:async()=>({columns:[...stored].map(([id,meta])=>({
      id,fields:{colRef:meta.ref,type:meta.type,isFormula:meta.isFormula,formula:meta.formula}
    }))}),
    createColumns:async(_doc:string,_table:string,missing:typeof input)=>{
      writes++;assert.deepEqual(missing,input);
      stored.set("Double",{ref:31,type:"Any",isFormula:true,formula:"$Base * 2"});
      return {columns:[{id:"Double"}]};
    }
  });
  const made=await grist.ensureColumns("doc","Stage",input) as {
    changed:boolean;persistedSchemaVerified:boolean;columns:Array<{id:string;created:boolean}>
  };
  assert(made.changed&&made.persistedSchemaVerified);
  assert.deepEqual(made.columns,[{id:"Double",created:true}]);
  const repeated=await grist.ensureColumns("doc","Stage",input) as {changed:boolean};
  assert.equal(repeated.changed,false);assert.equal(writes,1);
  await assert.rejects(()=>grist.ensureColumns("doc","Stage",[
    {id:"Double",fields:{type:"Any",isFormula:true,formula:"$Base * 3"}},
    {id:"MustNotCreate",fields:{type:"Numeric"}}
  ]),/conflicts/);
  // A legacy type-only seed checks the native type but does not assert formula intent.
  const typeOnly=await grist.ensureColumns("doc","Stage",[
    {id:"Double",fields:{type:"Any"}}
  ]) as {changed:boolean};
  assert.equal(typeOnly.changed,false);
  assert.equal(stored.has("MustNotCreate"),false);assert.equal(writes,1);
});

test("ensure_columns explicitly seeds non-formula Choice and refuses formula conflicts", async () => {
  const stored=new Map<string,{ref:number;type:string;isFormula:boolean;formula:string}>([
    ["Computed",{ref:30,type:"Choice",isFormula:true,formula:"'A'"}]
  ]);
  const writable=[{id:"Status",fields:{type:"Choice",isFormula:false}}];
  let writes=0;
  const {grist}=service(1000,100,2,20,{
    listColumns:async()=>({columns:[...stored].map(([id,fields])=>({
      id,fields:{colRef:fields.ref,type:fields.type,isFormula:fields.isFormula,
        formula:fields.formula}
    }))}),
    createColumns:async(_doc:string,_table:string,missing:typeof writable)=>{
      writes++;assert.deepEqual(missing,writable);
      stored.set("Status",{ref:31,type:"Choice",isFormula:false,formula:""});
      return {columns:[{id:"Status"}]};
    }
  });
  const first=await grist.ensureColumns("doc","Stages",writable) as {
    changed:boolean;persistedSchemaVerified:boolean
  };
  assert.equal(first.changed,true);assert.equal(first.persistedSchemaVerified,true);
  const replay=await grist.ensureColumns("doc","Stages",writable) as {changed:boolean};
  assert.equal(replay.changed,false);assert.equal(writes,1);
  await assert.rejects(()=>grist.ensureColumns("doc","Stages",[
    {id:"Computed",fields:{type:"Choice",isFormula:false}},
    {id:"Missing",fields:{type:"Text"}}
  ]),/conflicts/);
  assert.equal(writes,1);assert.equal(stored.has("Missing"),false);
  const legacy=await grist.ensureColumns("doc","Stages",[
    {id:"Computed",fields:{type:"Choice"}}
  ]) as {changed:boolean};
  assert.equal(legacy.changed,false);
});

test("ensure_columns reconciles a writable default only with the exact native trigger", async () => {
  const seed = { id: "Status", fields: { type: "Choice", isFormula: false, formula: "'New'" } };
  const nativeFields: Record<string, unknown> = {
    ...seed.fields, colRef: 31, recalcWhen: 0, recalcDeps: null
  };
  let writes = 0;
  const { grist } = service(1000, 100, 2, 20, {
    listColumns: async () => ({
      columns: writes ? [{ id: seed.id, fields: { ...nativeFields } }] : []
    }),
    createColumns: async (_doc: string, _table: string, columns: unknown) => {
      assert.deepEqual(columns, [{ id: seed.id, fields: { ...seed.fields, recalcWhen: 0 } }]);
      writes++;
      return { columns: [{ id: seed.id }] };
    }
  });
  const ensure = () => grist.ensureColumns("doc", "Stages", [seed]) as Promise<{
    changed: boolean; persistedSchemaVerified: boolean
  }>;
  assert.deepEqual(await ensure(), {
    tableId: "Stages", columns: [{ id: seed.id, created: true }],
    changed: true, persistedSchemaVerified: true
  });
  assert.equal((await ensure()).changed, false);
  nativeFields.recalcDeps = ["L", 31];
  await assert.rejects(ensure, /conflicts/);
  nativeFields.recalcDeps = null;
  nativeFields.recalcWhen = 1;
  await assert.rejects(ensure, /conflicts/);
  assert.equal(writes, 1);
});

test("ensure_columns refuses missing and malformed formula seeds before native reads", async () => {
  let reads=0,writes=0;
  const {grist}=service(1000,100,2,20,{
    listColumns:async()=>{reads++;return {columns:[]};},
    createColumns:async()=>{writes++;return {columns:[]};}
  });
  for(const fields of [
    {type:"Numeric",isFormula:true},
    {type:"Numeric",isFormula:true,formula:""},
    {type:"Numeric",isFormula:true,formula:"   "},
    {type:"Numeric",isFormula:true,formula:"a".repeat(4097)},
    {type:"Attachments",isFormula:false,formula:"$Base"},
    {type:"Text",isFormula:false,formula:"'a\0b'"},
    {type:"Choice",isFormula:false,formula:"'New'",recalcWhen:1},
    {type:"Choice",isFormula:false,formula:"'New'",recalculateOnColumnId:"Computed"},
    {type:"Choice",isFormula:true,formula:"'New'",recalculateOnColumnId:"Base"},
    {type:"Numeric",isFormula:false,widgetOptions:"{}"},
    {type:"Numeric",isFormula:true,formula:"$Base",label:"unrelated"}
  ]) {
    await assert.rejects(()=>grist.ensureColumns("doc","Stage",[
      {id:"Computed",fields}
    ]),/type|formula/);
  }
  assert.equal(reads,0);assert.equal(writes,0);
});

test("ensure_columns resolves a writable trigger dependency to a stable same-table column", async () => {
  const seed = { id: "Initial", fields: { type: "Text", isFormula: false,
    formula: "$Base", recalculateOnColumnId: "Base" } };
  const { recalculateOnColumnId: _stableDependency, ...fields } = seed.fields;
  const native = { id: seed.id, fields: { ...fields, colRef: 32, recalcWhen: 0, recalcDeps: ["L", 31] } };
  let writes = 0;
  const { grist } = service(1000, 100, 2, 20, {
    listColumns: async () => ({ columns: [
      { id: "Base", fields: { type: "Text", colRef: 31 } },
      ...(writes ? [native] : [])
    ] }),
    createColumns: async (_doc: string, _table: string, missing: unknown) => {
      assert.deepEqual(missing, [{ id: seed.id, fields: { ...fields, recalcWhen: 0, recalcDeps: "[31]" } }]);
      writes++;
      return { columns: [{ id: seed.id }] };
    }
  });
  await assert.rejects(() => grist.ensureColumns("doc", "Stages", [{ ...seed, fields: {
    ...seed.fields, recalculateOnColumnId: "Missing"
  } }]), /existing column/);
  const ensure = () => grist.ensureColumns("doc", "Stages", [seed]) as Promise<{ changed: boolean }>;
  assert.equal((await ensure()).changed, true);
  assert.equal((await ensure()).changed, false);
  native.fields.recalcDeps = ["L", 45];
  await assert.rejects(ensure, /conflicts/);
  assert.equal(writes, 1);
});

test("trigger seeds share complete stable policy, validate conflicts and transport scalar native refs",async()=>{
  const existing=[{id:"A",fields:{type:"Numeric",colRef:1}},{id:"B",fields:{type:"Numeric",colRef:2}}];
  const seeds=[{id:"Multi",fields:{type:"Numeric",isFormula:false,formula:"$A+$B",
    recalculation:{mode:"default",dependencyColumnIds:["A","B"]}}},
    {id:"Never",fields:{type:"Bool",isFormula:false,formula:"True",
      recalculation:{mode:"never",dependencyColumnIds:[]}}}];
  const native=[{id:"Multi",fields:{colRef:3,type:"Numeric",isFormula:false,formula:"$A+$B",
    recalcWhen:0,recalcDeps:["L",1,2]}},
    {id:"Never",fields:{colRef:4,type:"Bool",isFormula:false,formula:"True",recalcWhen:1,recalcDeps:null}}];
  let writes=0,reads=0;
  const {grist}=service(1000,100,2,20,{
    listColumns:async()=>{reads++;return {columns:[...existing,...(writes?native:[])]};},
    createColumns:async(_d:string,_t:string,columns:unknown)=>{
      assert.deepEqual(columns,[{id:"Multi",fields:{type:"Numeric",isFormula:false,formula:"$A+$B",
        recalcWhen:0,recalcDeps:"[1,2]"}},
        {id:"Never",fields:{type:"Bool",isFormula:false,formula:"True",recalcWhen:1}}]);
      writes++;return {columns:[{id:"Multi"},{id:"Never"}]};
    }
  });
  for (const policy of [{mode:"never",dependencyColumnIds:["A"]},
    {mode:"default",dependencyColumnIds:["A","A"]},{mode:"default",dependencyColumnIds:["Multi"]},
    {mode:"default",dependencyColumnIds:["gristHelper_Secret"]}]) {
    await assert.rejects(()=>grist.ensureColumns("doc","Items",[{...seeds[0]!,fields:{...seeds[0]!.fields,recalculation:policy}}]),/formula intent/);
  }
  assert.equal(reads,0);
  await assert.rejects(()=>grist.ensureColumns("doc","Items",[{...seeds[0]!,fields:{...seeds[0]!.fields,
    recalculation:{mode:"default",dependencyColumnIds:["Unknown"]}}}]),/same-table/);
  const first=await grist.ensureColumns("doc","Items",seeds) as {changed:boolean};
  const replay=await grist.ensureColumns("doc","Items",seeds) as {changed:boolean};
  assert(first.changed&&!replay.changed);
  native[0]!.fields.recalcDeps=["L",2];
  await assert.rejects(()=>grist.ensureColumns("doc","Items",seeds),/conflicts/);
  assert.equal(writes,1);
});

test("service forwards richer read options and enforces configured maximum", async () => {
  const { grist, observed } = service(1000, 100);
  await grist.queryRecords("doc", "Table1", {
    sort: "Nom,-Date",
    limit: 999,
    hidden: true,
    cellFormat: "typed"
  });

  assert.deepEqual(observed, [
    {
      action: "query",
      documentId: "doc",
      tableId: "Table1",
      options: {
        sort: "Nom,-Date",
        limit: 999,
        hidden: true,
        cellFormat: "typed"
      }
    }
  ]);

  await assert.rejects(
    () => grist.queryRecords("doc", "Table1", { limit: 1001 }),
    /exceeds configured maximum 1000/
  );
});

test("large writes are split into sequential internal batches", async () => {
  const { grist, observed } = service(1000, 10, 2);
  const result = await grist.createRecords("doc", "Table1", [
    { fields: { n: 1 } },
    { fields: { n: 2 } },
    { fields: { n: 3 } },
    { fields: { n: 4 } },
    { fields: { n: 5 } }
  ]);

  assert.equal((result as { batches: number }).batches, 3);
  assert.deepEqual(
    observed.map((entry: any) => entry.records.length),
    [2, 2, 1]
  );
});

test("partial batch failure reports already applied items and forbids blind retry", async () => {
  let calls = 0;
  const { grist } = service(1000, 10, 2, 10, {
    createRecords: async () => {
      calls += 1;
      if (calls === 2) throw new Error("upstream failure");
      return { records: [] };
    }
  });

  await assert.rejects(
    () =>
      grist.createRecords("doc", "Table1", [
        { fields: { n: 1 } },
        { fields: { n: 2 } },
        { fields: { n: 3 } }
      ]),
    (error: unknown) => {
      assert.ok(error instanceof PartialBatchError);
      assert.equal(error.operation, "createRecords");
      assert.equal(error.completedBatches, 1);
      assert.equal(error.completedItems, 2);
      assert.equal(error.failedBatch, 2);
      assert.match(error.message, /Do not retry the whole operation blindly/);
      return true;
    }
  );
});

test("delete requires unique positive IDs and batches them", async () => {
  const { grist, observed } = service(1000, 10, 2);
  await grist.deleteRecords("doc", "Table1", [1, 2, 3]);
  assert.deepEqual(
    observed.map((entry: any) => entry.recordIds),
    [[1, 2], [3]]
  );

  await assert.rejects(
    () => grist.deleteRecords("doc", "Table1", [1, 1]),
    /must be unique/
  );
  await assert.rejects(
    () => grist.deleteRecords("doc", "Table1", [0]),
    /positive integers/
  );
});

test("renameColumn and deleteTable emit only fixed targeted Grist actions", async () => {
  let reads=0, tableReads=0;
  const { grist, observed } = service(1000,100,2,10,{
    listColumns:async()=>({columns:[{id:++reads<=2?"FullName":"Name",fields:{colRef:4}}]}),
    queryRecords:async()=>({records:++tableReads<=2
      ? [{id:8,fields:{tableId:"OldTable"}}] : []})
  });

  assert.deepEqual(await grist.renameColumn("doc", "People", "FullName", "Name"),
    {tableId:"People",oldColumnId:"FullName",newColumnId:"Name",renamed:true,persistedIdentityVerified:true});
  assert.equal(reads,3);
  assert.deepEqual(await grist.deleteTable("doc", "OldTable"),
    {tableId:"OldTable",deleted:true,persistedIdentityVerified:true});
  assert.equal(tableReads,3);

  assert.deepEqual(observed, [
    {
      action: "apply",
      documentId: "doc",
      actions: [["RenameColumn", "People", "FullName", "Name"]]
    },
    {
      action: "apply",
      documentId: "doc",
      actions: [["RemoveTable", "OldTable"]]
    }
  ]);
});

test("schema operations support formula/type/widget metadata and enforce guardrail", async () => {
  const { grist, observed } = service(1000, 100, 20, 2);

  await grist.createColumns("doc", "People", [
    { id: "Score", fields: { type: "Int", label: "Score" } },
    {
      id: "DoubleScore",
      fields: {
        type: "Int",
        isFormula: true,
        formula: "$Score * 2",
        widgetOptions: "{}"
      }
    }
  ]);

  assert.equal((observed[0] as any).action, "createColumns");
  await assert.rejects(
    () =>
      grist.createColumns("doc", "People", [
        { id: "A" },
        { id: "B" },
        { id: "C" }
      ]),
    /Schema item count 3 exceeds configured maximum 2/
  );
});

test("createTables counts tables and nested columns against one schema guardrail", async () => {
  const { grist } = service(1000, 100, 20, 3);

  await assert.rejects(
    () =>
      grist.createTables("doc", [
        { id: "A", columns: [{ id: "A1" }, { id: "A2" }] },
        { id: "B" }
      ]),
    /Schema item count 4 exceeds configured maximum 3/
  );
});

test("deleteColumns requires explicit unique column IDs", async () => {
  const remaining = new Set(["OldA","OldB"]);
  const { grist, observed } = service(1000,100,2,10,{
    queryRecords:async(_doc:string,table:string)=>({records:table==="_grist_Tables"
      ? [{id:1,fields:{tableId:"People"}}]
      : [...remaining].map(name=>({id:name==="OldA"?2:3,fields:{colId:name,parentId:1}}))}),
    deleteColumn:async(_doc:string,_table:string,columnId:string)=>{
      observed.push({columnId});remaining.delete(columnId);return null;
    }
  });
  assert.deepEqual(await grist.deleteColumns("doc", "People", ["OldA", "OldB"]),
    {tableId:"People",columnIds:["OldA","OldB"],deleted:true,persistedIdentityVerified:true});
  assert.deepEqual(
    observed.map((entry: any) => entry.columnId),
    ["OldA", "OldB"]
  );

  await assert.rejects(
    () => grist.deleteColumns("doc", "People", ["OldA", "OldA"]),
    /Column IDs must be unique/
  );
});

test("zero limits mean unlimited bridge-side guardrails", async () => {
  const { grist } = service(0, 0, 200, 0);
  await grist.queryRecords("doc", "Table1", { limit: 100000 });
  await grist.createRecords(
    "doc",
    "Table1",
    Array.from({ length: 1000 }, (_, i) => ({ fields: { i } }))
  );
  await grist.createColumns(
    "doc",
    "Table1",
    Array.from({ length: 500 }, (_, i) => ({ id: `C${i}` }))
  );
});


test("table creation refuses missing or empty columns before any native write", async () => {
  const { grist, observed } = service();
  await assert.rejects(() => grist.createTables("doc", [{ id: "Missing" }]), /at least one column/);
  await assert.rejects(() => grist.createTables("doc", [{ id: "Empty", columns: [] }]), /at least one column/);
  await assert.rejects(() => grist.createTables("doc", [
    { id: "Valid", columns: [{ id: "Name" }] }, { id: "Invalid" }
  ]), /at least one column/);
  assert.deepEqual(observed, []);
  await grist.createTables("doc", [{ id: "Valid", columns: [{ id: "Name", fields: { type: "Text" } }] }]);
  assert.deepEqual(observed, [{ action: "createTables", documentId: "doc",
    tables: [{ id: "Valid", columns: [{ id: "Name", fields: { type: "Text" } }] }] }]);
});

test("column creation refuses ignored native metadata before any table or column write", async () => {
  const { grist, observed } = service();
  const good = { id: "Name", fields: { type: "Text", label: "Display", isFormula: false, formula: "", widgetOptions: "{}" } };
  const rejected = [
    { id: "Description", fields: { description: "Would silently disappear" } },
    { id: "Reference", fields: { type: "Ref:People", visibleColumnId: "Name" } }
  ];
  for (const bad of rejected) {
    await assert.rejects(
      () => grist.createTables("doc", [{ id: "First", columns: [good] }, { id: "Bad", columns: [bad] }]),
      /Unsupported column creation fields/
    );
    await assert.rejects(() => grist.createColumns("doc", "People", [good, bad]),
      /Unsupported column creation fields/);
  }
  assert.deepEqual(observed, []);
  await grist.createTables("doc", [{ id: "Created", columns: [good] }]);
  await grist.createColumns("doc", "People", [good]);
  assert.deepEqual(observed, [
    { action: "createTables", documentId: "doc", tables: [{ id: "Created", columns: [good] }] },
    { action: "createColumns", documentId: "doc", tableId: "People", columns: [good] }
  ]);
});


test("ensure_tables reconciles typed seeds and ignores later extra columns",async()=>{
  const spec=[{id:"Stages",columns:[{id:"Contact",fields:{type:"DateTime:UTC"}}]},
    {id:"Enseignants",columns:[{id:"Nom",fields:{type:"Text"}},
      {id:"Contrats",fields:{type:"Attachments"}}, {id:"Identite",fields:{type:"Any"}}]}];
  let calls=0;
  const data=new Map<string,{ref:number;columns:Array<{id:string;fields:{colRef:number;type:string}}>}>(
    [["Stages",{ref:2,columns:[{id:"Contact",fields:{colRef:20,type:"DateTime:UTC"}},
      {id:"Extra",fields:{colRef:21,type:"Text"}}]}]]
  );
  const {grist}=service(1000,100,2,20,{
    listTables:async()=>({tables:Array.from(data,([id,t])=>({
      id,fields:{tableRef:t.ref},columns:t.columns
    }))}),
    createTables:async(_id:string,missing:typeof spec)=>{
      calls++;assert.deepEqual(missing.map(t=>t.id),["Enseignants"]);
      data.set("Enseignants",{ref:3,columns:[{id:"Nom",fields:{colRef:30,type:"Text"}},
        {id:"Contrats",fields:{colRef:31,type:"Attachments"}},
        {id:"Identite",fields:{colRef:32,type:"Any"}}]});
      return {tables:[{id:"Enseignants"}]};
    }
  });
  assert.deepEqual(await grist.ensureTables("doc",spec,{preview:true}),{
    documentId:"doc",preview:true,existingTableIds:["Stages"],pendingTableIds:["Enseignants"]});
  assert.equal(calls,0);assert.equal(data.has("Enseignants"),false);
  const first=await grist.ensureTables("doc",spec) as Record<string,unknown>;
  assert.equal(first.changed,true);
  assert.equal(first.persistedSchemaVerified,true);
  assert.deepEqual(first.tables,[{id:"Stages",created:false},{id:"Enseignants",created:true}]);
  const second=await grist.ensureTables("doc",spec) as Record<string,unknown>;
  assert.equal(second.changed,false);assert.equal(calls,1);
  assert.deepEqual(await grist.ensureTables("doc",spec,{preview:true}),{
    documentId:"doc",preview:true,existingTableIds:["Stages","Enseignants"],pendingTableIds:[]});
  await assert.rejects(()=>grist.ensureTables("doc",[
    {id:"Stages",columns:[{id:"Contact",fields:{type:"DateTime:Europe/Paris"}}]},
    {id:"Other",columns:[{id:"Name",fields:{type:"Text"}}]}
  ]),/conflicting/);
  assert.equal(calls,1);
});


test("ensure_tables makes writable initial data columns and rejects formula collisions",async()=>{
  const spec=[{id:"Classes",columns:[{id:"Code",fields:{type:"Text",isFormula:false}}]}];
  let writes=0,formula=false;
  const {grist}=service(1000,100,2,20,{
    listTables:async()=>({tables:writes?[{id:"Classes",fields:{tableRef:10},
      columns:[{id:"Code",fields:{colRef:11,type:"Text",isFormula:formula}}]}]:[]}),
    createTables:async(_doc:string,missing:typeof spec)=>{
      writes++;assert.deepEqual(missing,spec);
      return {tables:[{id:"Classes"}]};
    }
  });
  const first=await grist.ensureTables("doc",spec) as Record<string,unknown>;
  assert.equal(first.changed,true);assert.equal(first.persistedSchemaVerified,true);
  const replay=await grist.ensureTables("doc",spec) as Record<string,unknown>;
  assert.equal(replay.changed,false);assert.equal(writes,1);
  formula=true;
  await assert.rejects(()=>grist.ensureTables("doc",[
    ...spec,{id:"Other",columns:[{id:"Name",fields:{type:"Text"}}]}
  ]),/conflicting/);
  assert.equal(writes,1);
});

test("ensure_tables validates the complete batch before writes and fails closed on uncertain state",async()=>{
  let writes=0,reads=0;
  const {grist}=service(1000,100,2,10,{
    listTables:async()=>{reads++;return {tables:[]};},
    createTables:async()=>{writes++;return {tables:[{id:"Stages"}]};}
  });
  for(const malformed of [
    [{id:"Stages",columns:[{id:"Date",fields:{type:"Invalid"}}]}],
    [{id:"Stages",columns:[{id:"Date",fields:{type:"DateTime:America/New_York"}}]}],
    [{id:"Stages",columns:[{id:"Date",fields:{type:"Attachments:unsafe"}}]}],
    [{id:"Stages",columns:[{id:"Date",fields:{type:"Date",label:"Extra"}}]}],
    [{id:"Stages",columns:[{id:"Date",fields:{type:"Date",isFormula:true}}]}],
    [{id:"Stages",columns:[{id:"Date",fields:{type:"Date",isFormula:false,formula:"0"}}]}],
    [{id:"Stages",columns:[]}],
    [{id:"Stages",columns:[{id:"Date",fields:{type:"Date"}}]},
      {id:"Stages",columns:[{id:"Name",fields:{type:"Text"}}]}]
  ]){
    await assert.rejects(()=>grist.ensureTables("doc",malformed),/type|column|Table IDs|needs/);
  }
  assert.equal(reads,0);assert.equal(writes,0);
  const valid=[{id:"Stages",columns:[{id:"Date",fields:{type:"Date"}}]}];
  await assert.rejects(()=>grist.ensureTables("doc",valid),/do not retry.*blindly/);
  assert.equal(writes,1);
  const bad=service(1000,100,2,10,{
    listTables:async()=>({tables:[{id:"Other",fields:{tableRef:1},
      columns:[{id:"Name",fields:{type:"Text",colRef:0}}]}]}),
    createTables:async()=>{writes++;return {tables:[{id:"Stages"}]};}
  });
  await assert.rejects(()=>bad.grist.ensureTables("doc",valid),/identity|metadata/);
  assert.equal(writes,1);
});


test("table and column seeds distinguish missing native acknowledgement from failed readback", async () => {
  for (const kind of ["tables","columns"] as const) {
    for (const result of ["lost","malformed","acknowledged"] as const) {
      let writes=0;
      const create=async()=>{
        writes++;
        if(result==="lost") throw new Error("private diagnostic");
        return {[kind]:result==="malformed"?[]:[{id:"Seed"}]};
      };
      const {grist}=service(1000,100,2,20,{createTables:create,createColumns:create});
      const column={id:"Seed",fields:{type:"Text"}};
      const action=kind==="tables"?grist.ensureTables("doc",[{id:"Seed",columns:[column]}]):grist.ensureColumns("doc","Items",[column]);
      await assert.rejects(action,(error:unknown)=>{
        const body=JSON.parse(errorResult(error).content[0]!.text);
        assert.equal(body.effectState,result==="acknowledged"?"APPLIED":"UNCERTAIN");
        assert.equal(body.retryWholeOperation,false);
        assert.equal(body.postconditionVerified,false);
        return true;
      });
      assert.equal(writes,1);
    }
  }
});


test("table seed reconciliation refuses changed native identities and newly occupied targets before writing",async()=>{
  const existing={id:"Existing",fields:{tableRef:1},columns:[{id:"Name",fields:{colRef:11,type:"Text",isFormula:false}}]};
  const seed={id:"Seed",columns:[{id:"Name",fields:{type:"Text"}}]};
  for(const changed of [
    [{...existing,fields:{tableRef:2}}],
    [{...existing,columns:[{id:"Name",fields:{colRef:12,type:"Text",isFormula:false}}]}],
    [{...existing,columns:[{id:"Name",fields:{colRef:11,type:"Int",isFormula:false}}]}],
    [existing,{id:"Seed",fields:{tableRef:2},columns:[{id:"Name",fields:{colRef:12,type:"Text"}}]}]
  ]){
    let reads=0,writes=0;
    const {grist}=service(1000,100,2,20,{
      listTables:async()=>({tables:++reads===1?[existing]:changed}),
      createTables:async()=>{writes++;return {tables:[{id:"Seed"}]};}
    });
    await assert.rejects(grist.ensureTables("doc",[seed]),/changed before creation/);
    assert.equal(reads,2);assert.equal(writes,0);
  }
  let reads=0,writes=0;
  const {grist}=service(1000,100,2,20,{
    listTables:async()=>{reads++;return {tables:[existing]};},
    createTables:async()=>{writes++;return {tables:[]};}
  });
  assert.equal((await grist.ensureTables("doc",[{id:"Existing",columns:seed.columns}]) as {changed:boolean}).changed,false);
  assert.equal(reads,1);assert.equal(writes,0);
});

test("schema creation failures retain only native unacknowledged write status, not readback status or private bodies",async()=>{
  const ordinary={summarySourceTable:0,onDemand:false,locked:false};
  const relation={tables:[
    {id:"Children",fields:{...ordinary,tableRef:1},columns:[{id:"Parent",fields:{colRef:11,type:"Ref:Parents",isFormula:false,formula:"",reverseCol:0}}]},
    {id:"Parents",fields:{...ordinary,tableRef:2},columns:[{id:"Name",fields:{colRef:12,type:"Text",isFormula:false,formula:"",reverseCol:0}}]}
  ]};
  const seed={id:"Seed",fields:{type:"Text"}};
  const privateDiagnostic="private native creation diagnostic";
  for(const operation of ["ensure_tables","ensure_columns","ensure_reverse_reference"] as const){
    for(const scenario of ["http403","http503","invalid_json","transport","postread"] as const){
      let writes=0,reads=0;
      const nativeError=scenario==="transport"
        ? new GristTransportError("Transport error","UNCERTAIN",new Error(privateDiagnostic))
        : new GristApiError("Native response error",scenario==="http403"?403:scenario==="invalid_json"?200:503,privateDiagnostic,"UNCERTAIN");
      const read=async()=>{
        reads++;
        if(writes&&scenario==="postread")throw new GristApiError("Native read failed",503,privateDiagnostic);
        return operation==="ensure_reverse_reference"?relation:{tables:[],columns:[]};
      };
      const write=async()=>{
        writes++;
        if(scenario!=="postread")throw nativeError;
        return {tables:[{id:"Seed"}],columns:[{id:"Seed"}]};
      };
      const {grist}=service(1000,100,2,20,{
        getDocument:async()=>({access:"owners"}),listTables:read,listColumns:read,
        createTables:write,createColumns:write,applyUserActions:write
      });
      const request=operation==="ensure_tables"?grist.ensureTables("doc",[{id:"Seed",columns:[seed]}]):
        operation==="ensure_columns"?grist.ensureColumns("doc","Items",[seed]):
          grist.ensureReverseReference("doc","Children","Parent","Parents");
      await assert.rejects(request,error=>{
        const body=JSON.parse(errorResult(error).content[0]!.text);
        assert.equal(body.code,"write_verification_failed");
        assert.equal(body.operation,operation);
        assert.equal(body.effectState,scenario==="postread"?"APPLIED":"UNCERTAIN");
        assert.equal(body.status,scenario==="http403"?403:scenario==="http503"?503:undefined);
        assert.equal(body.retryWholeOperation,false);
        assert.equal(body.postconditionVerified,false);
        assert.equal(JSON.stringify(body).includes(privateDiagnostic),false);
        return true;
      });
      assert.equal(writes,1);
      assert.equal(reads,scenario==="postread"?3:2);
    }
  }
});


test("configured-column reconciliation reuses native schema freshness and prior-identity preservation",async()=>{
  const existing={id:"Existing",fields:{colRef:11,type:"Text",isFormula:false}};
  const table={id:"Items",fields:{tableRef:1},columns:[existing]};
  const initial={tables:[table]};
  const spec={id:"Flag",fields:{type:"Bool"},configuration:{form:{required:true}}};
  const seed={id:"Flag",fields:{colRef:12,type:"Bool",label:"Flag",isFormula:false,formula:"",widgetOptions:'{"formRequired":true}'}};
  const persisted={tables:[{...table,columns:[existing,seed]}]};
  for(const fresh of [
    {tables:[{...table,fields:{tableRef:2}}]},
    {tables:[{...table,columns:[{...existing,fields:{...existing.fields,colRef:13}}]}]},
    {tables:[{...table,columns:[{...existing,fields:{...existing.fields,type:"Int"}}]}]},
    persisted
  ]){
    let reads=0,writes=0;
    const {grist}=service(1000,100,2,20,{
      listTables:async()=>++reads===1?initial:fresh,
      createColumns:async()=>{writes++;return {columns:[{id:"Flag"}]};}
    });
    await assert.rejects(grist.createColumns("doc","Items",[spec]),/changed before creation/);
    assert.equal(reads,2);assert.equal(writes,0);
  }
  let reads=0,writes=0;
  const {grist}=service(1000,100,2,20,{
    listTables:async()=>{reads++;return writes?persisted:initial;},
    createColumns:async()=>{writes++;return {columns:[{id:"Flag"}]};}
  });
  assert.deepEqual(await grist.createColumns("doc","Items",[spec]),{columns:[{id:"Flag"}],changed:true,persistedOptionsVerified:true});
  assert.equal(reads,3);assert.equal(writes,1);
  assert.deepEqual(await grist.createColumns("doc","Items",[spec]),{columns:[{id:"Flag"}],changed:false,persistedOptionsVerified:true});
  assert.equal(reads,4);assert.equal(writes,1);
});

test("configured-column creation retains exact acknowledged IDs without misclassifying post-read failure",async()=>{
  const existing={id:"Existing",fields:{colRef:11,type:"Text",isFormula:false}};
  const table={id:"Items",fields:{tableRef:1},columns:[existing]};
  const initial={tables:[table]};
  const spec={id:"Flag",fields:{type:"Bool"},configuration:{form:{required:true}}};
  const seed={id:"Flag",fields:{colRef:12,type:"Bool",label:"Flag",isFormula:false,formula:"",widgetOptions:'{"formRequired":true}'}};
  for(const scenario of ["postread","collateral_identity","extra_column","wrong_ack","write_http"] as const){
    let reads=0,writes=0;
    const {grist}=service(1000,100,2,20,{
      listTables:async()=>{
        reads++;
        if(!writes)return initial;
        if(scenario==="postread")throw new GristApiError("Native read failed",503,"private configured diagnostic");
        const prior=scenario==="collateral_identity"?{...existing,fields:{...existing.fields,colRef:14}}:existing;
        return {tables:[{...table,columns:[prior,seed,...(scenario==="extra_column"?[{id:"Extra",fields:{colRef:15,type:"Text"}}]:[])]}]};
      },
      createColumns:async()=>{
        writes++;
        if(scenario==="write_http")throw new GristApiError("Native write failed",503,"private configured diagnostic","UNCERTAIN");
        return {columns:[{id:scenario==="wrong_ack"?"Flag2":"Flag"}]};
      }
    });
    await assert.rejects(grist.createColumns("doc","Items",[spec]),error=>{
      const body=JSON.parse(errorResult(error).content[0]!.text);
      if(scenario==="write_http"){
        assert.equal(body.effectState,"UNCERTAIN");assert.equal(body.status,503);
      }else if(scenario==="wrong_ack"){
        assert.equal(body.effectState,"UNCERTAIN");
        assert.deepEqual(body.confirmedEffects,[{columns:[{id:"Flag2"}]}]);
      }else{
        assert.equal(body.code,"write_verification_failed");
        assert.equal(body.operation,"create_columns");
        assert.equal(body.effectState,"APPLIED");
        assert.equal(body.postconditionVerified,false);
        assert.deepEqual(body.confirmedEffects,[{columns:[{id:"Flag"}]}]);
      }
      if(scenario!=="write_http")assert.equal(body.status,undefined);
      assert.equal(body.retryWholeOperation,false);
      assert.equal(JSON.stringify(body).includes("private configured diagnostic"),false);
      return true;
    });
    assert.equal(writes,1);assert.equal(reads,scenario==="write_http"||scenario==="wrong_ack"?2:3);
  }
});


test("native rename correlates stable identity, preserves neighbors and distinguishes acknowledged readback failure",async()=>{
  for(const scenario of ["canonical","stale","missing","wrong_ref","neighbor","wrong_ack","postread","write_http"] as const) {
    let reads=0,writes=0;
    const cols=(id:string,ref=4,neighbor=5)=>({columns:[{id,fields:{colRef:ref}},{id:"Existing",fields:{colRef:neighbor}}]});
    const {grist}=service(1000,100,2,20,{
      listColumns:async()=>{
        reads++;
        if(scenario==="missing")return cols("Different");
        if(!writes)return cols("Old",scenario==="stale"&&reads===2?9:4);
        if(scenario==="postread")throw new GristApiError("Read failed",503,"PRIVATE_DIAGNOSTIC");
        return cols("Canonical",scenario==="wrong_ref"?9:4,scenario==="neighbor"?8:5);
      },
      applyUserActions:async()=>{
        writes++;
        if(scenario==="write_http")throw new GristApiError("Write failed",503,"PRIVATE_DIAGNOSTIC","UNCERTAIN");
        return {retValues:[scenario==="wrong_ack"?"Other":"Canonical"]};
      }
    });
    const request=grist.renameColumn("doc","Items","Old","Requested");
    if(scenario==="canonical"){
      assert.deepEqual(await request,{tableId:"Items",oldColumnId:"Old",newColumnId:"Canonical",renamed:true,persistedIdentityVerified:true});
      assert.equal(reads,3);assert.equal(writes,1);
    }else if(scenario==="stale"||scenario==="missing"){
      await assert.rejects(request);assert.equal(writes,0);
    }else {
      await assert.rejects(request,error=>{
        const body=JSON.parse(errorResult(error).content[0]!.text);
        assert.equal(body.effectState,scenario==="write_http"?"UNCERTAIN":"APPLIED");
        if(scenario==="write_http")assert.equal(body.status,503);
        else {assert.equal(body.operation,"rename_column");assert.equal(body.status,undefined);}
        assert.doesNotMatch(JSON.stringify(body),/PRIVATE_DIAGNOSTIC/);
        return true;
      });
      assert.equal(writes,1);
    }
  }
});


test("native table deletion verifies absence of both identities without treating censored metadata as absent",async()=>{
  for (const scenario of ["success","stale","missing","pre_saturated","censored","renamed","replacement",
    "malformed","duplicate","post_saturated","postread","write_http"] as const) {
    let reads=0,writes=0;
    const row=(id:number,tableId:string)=>({id,fields:{tableId}});
    const neighbor=row(7,""), summary=row(9,"Old_summary_Name");
    const full=[row(4,"Old"),neighbor,summary];
    const {grist}=service(5,100,2,20,{
      queryRecords:async(doc:string,table:string,options:unknown)=>{
        assert.equal(doc,"doc");assert.equal(table,"_grist_Tables");
        assert.deepEqual(options,{limit:5,hidden:true});
        reads++;
        if (!writes) {
          if (scenario==="missing") return {records:[neighbor,summary]};
          if (scenario==="pre_saturated") return {records:[...full,row(11,"One"),row(12,"Two")]};
          if (scenario==="stale"&&reads===2) return {records:[row(5,"Old"),neighbor,summary]};
          return {records:full};
        }
        if (scenario==="postread") throw new GristApiError("Read failed",503,"PRIVATE_DIAGNOSTIC");
        if (scenario==="censored") return {records:[row(4,""),neighbor]};
        if (scenario==="renamed") return {records:[row(4,"Other"),neighbor]};
        if (scenario==="replacement") return {records:[row(10,"Old"),neighbor]};
        if (scenario==="malformed") return {records:[{id:7,fields:{}}]};
        if (scenario==="duplicate") return {records:[neighbor,neighbor]};
        if (scenario==="post_saturated") return {records:[neighbor,row(11,"One"),row(12,"Two"),row(13,"Three"),row(14,"Four")]};
        return {records:[neighbor]}; // native cascade may also remove the summary
      },
      applyUserActions:async(doc:string,actions:unknown)=>{
        assert.equal(doc,"doc");assert.deepEqual(actions,[["RemoveTable","Old"]]);writes++;
        if (scenario==="write_http") throw new GristApiError("Write failed",503,"PRIVATE_DIAGNOSTIC","UNCERTAIN");
        return {actionNum:1,stored:["PRIVATE_DIAGNOSTIC"]};
      }
    });
    const operation=grist.deleteTable("doc","Old");
    if (scenario==="success") {
      assert.deepEqual(await operation,{tableId:"Old",deleted:true,persistedIdentityVerified:true});
      assert.equal(reads,3);assert.equal(writes,1);
    } else if (scenario==="missing"||scenario==="stale"||scenario==="pre_saturated") {
      await assert.rejects(operation);assert.equal(writes,0);
    } else {
      await assert.rejects(operation,error=>{
        const body=JSON.parse(errorResult(error).content[0]!.text);
        assert.equal(body.effectState,scenario==="write_http"?"UNCERTAIN":"APPLIED");
        if (scenario==="write_http") assert.equal(body.status,503);
        else {
          assert.equal(body.operation,"delete_table");assert.equal(body.postconditionVerified,false);
          assert.equal(body.retryWholeOperation,false);assert.equal(body.status,undefined);
        }
        assert.doesNotMatch(JSON.stringify(body),/PRIVATE_DIAGNOSTIC/);
        return true;
      });
      assert.equal(writes,1);assert.equal(reads,scenario==="write_http"?2:3);
    }
  }
});


test("sequential column deletion preserves verified prefix, acknowledged batch and unattempted suffix",async()=>{
  for (const scenario of ["success","missing","stale","censored_first","censored_second",
    "rename","replacement","parent_changed","read_failure","uncertain","preflight_after_first",
    "cascade","saturated","malformed","duplicate"] as const) {
    const ids=["A","B","C"];
    const row=(id:number,colId:string,parentId=1)=>({id,fields:{colId,parentId}});
    const columns=[row(10,"A"),row(11,"B"),row(12,"C"),row(13,""),row(14,"Other",2)];
    columns[3]=row(13,"",0);
    let remaining=[...columns], snapshots=0;
    const writes:string[]=[];
    const {grist}=service(8,100,2,20,{
      queryRecords:async(doc:string,table:string,options:unknown)=>{
        assert.equal(doc,"doc");assert.deepEqual(options,{limit:8,hidden:true});
        if(table==="_grist_Tables")return {records:[
          {id:scenario==="parent_changed"&&writes.length?3:1,fields:{tableId:"People"}},
          {id:2,fields:{tableId:"Other"}}
        ]};
        assert.equal(table,"_grist_Tables_column");snapshots++;
        if(scenario==="missing")return {records:remaining.filter(r=>r.id!==12)};
        if(scenario==="stale"&&snapshots===2)return {records:remaining.map(r=>r.id===10?row(20,"A"):r)};
        if(scenario==="preflight_after_first"&&snapshots===4)
          return {records:remaining.map(r=>r.id===11?row(20,"B"):r)};
        if(scenario==="read_failure"&&writes.length===2)
          throw new GristApiError("Read failed",503,"PRIVATE_DIAGNOSTIC");
        if(scenario==="saturated"&&writes.length)
          return {records:[...remaining,row(21,"X"),row(22,"Y"),row(23,"Z"),row(24,"W")]};
        if(scenario==="malformed"&&writes.length)
          return {records:[{id:13,fields:{colId:"",parentId:1}}]};
        if(scenario==="duplicate"&&writes.length)return {records:[...remaining,remaining[0]]};
        return {records:remaining};
      },
      deleteColumn:async(doc:string,table:string,id:string)=>{
        assert.equal(doc,"doc");assert.equal(table,"People");writes.push(id);
        const ref=10+ids.indexOf(id);
        if(scenario==="uncertain"&&id==="B")
          throw new GristApiError("Write failed",503,"PRIVATE_DIAGNOSTIC","UNCERTAIN");
        if((scenario==="censored_first"&&id==="A")||(scenario==="censored_second"&&id==="B"))
          remaining=remaining.map(r=>r.id===ref?row(ref,"",0):r);
        else if(scenario==="rename"&&id==="A")remaining=remaining.map(r=>r.id===ref?row(ref,"Renamed"):r);
        else if(scenario==="replacement"&&id==="A")remaining=remaining.map(r=>r.id===ref?row(99,"A"):r);
        else remaining=remaining.filter(r=>r.id!==ref&&!(scenario==="cascade"&&id==="A"&&r.id===11));
        return null;
      }
    });
    const operation=grist.deleteColumns("doc","People",ids);
    if(scenario==="success"){
      assert.deepEqual(await operation,{tableId:"People",columnIds:ids,deleted:true,persistedIdentityVerified:true});
      assert.deepEqual(writes,ids);assert.equal(snapshots,7);
    }else if(scenario==="missing"||scenario==="stale"){
      await assert.rejects(operation);assert.deepEqual(writes,[]);
    }else{
      await assert.rejects(operation,error=>{
        const body=JSON.parse(errorResult(error).content[0]!.text);
        const afterFirst=["censored_second","read_failure","uncertain","preflight_after_first","cascade"].includes(scenario);
        const beforeDispatch=scenario==="preflight_after_first"||scenario==="cascade";
        const prefix=afterFirst?1:0;
        assert.equal(body.operation,"deleteColumns");
        assert.equal(body.completedItems,prefix);assert.equal(body.completedBatches,prefix);
        assert.deepEqual(body.confirmedEffects,prefix?[{columnIds:["A"]}]:[]);
        assert.equal(body.remainingItems,2-prefix);assert.equal(body.remainingBatches,2-prefix);
        assert.equal(body.retryWholeOperation,false);
        if(scenario==="uncertain"){
          assert.equal(body.effectState,"UNCERTAIN");assert.equal(body.uncertainBatch,2);
          assert.equal(body.status,503);
        }else if(beforeDispatch){
          assert.equal(body.effectState,"PARTIALLY_APPLIED");assert.equal(body.failedBatch,2);
        }else{
          assert.equal(body.code,"write_verification_failed");assert.equal(body.effectState,"APPLIED");
          assert.equal(body.acknowledgedBatch,prefix+1);assert.equal(body.acknowledgedItems,1);
          assert.equal(body.postconditionVerified,false);assert.equal(body.status,undefined);
          assert.equal(body.failedBatch,undefined);assert.equal(body.uncertainBatch,undefined);
        }
        assert.doesNotMatch(JSON.stringify(body),/PRIVATE_DIAGNOSTIC/);
        return true;
      });
      assert.deepEqual(writes,["censored_second","read_failure","uncertain"].includes(scenario)?["A","B"]:["A"]);
    }
  }
});


test("common reference display mutation re-resolves native endpoints before dispatch and reuses the verified readback",async()=>{
  for(const scenario of ["success","mixed_success","source_ref","target_ref","source_table","target_table","source_type",
    "renamed_after","foreign_helper","visible_conflict","display_conflict","helper_formula_conflict",
    "helper_kind_conflict","helper_ref_conflict","omitted_expanded_fields","mixed_id_conflict","mixed_ref_conflict"] as const){
    let reads=0,writes=0,hiddenReads=0;
    const mixed=scenario.startsWith("mixed_");
    const schema=(post=false)=>{
      const stale=reads===2;
      return {tables:[
        {id:"Customers",fields:{tableRef:stale&&scenario==="target_table"?9:1},columns:[
          {id:post&&scenario==="renamed_after"?"Changed":"Name",fields:{colRef:stale&&scenario==="target_ref"?99:12,type:"Text"}},
          ...(post&&scenario==="foreign_helper"?[{id:"gristHelper_Display",fields:{colRef:22,type:"Any",isFormula:true,formula:"$Customer.Name"}}]:[])
        ]},
        {id:"Orders",fields:{tableRef:stale&&scenario==="source_table"?9:2},columns:[
          {id:"Customer",fields:{colRef:stale&&scenario==="source_ref"?99:21,
            type:stale&&scenario==="source_type"?"RefList:Customers":"Ref:Customers",
            ...(post&&scenario!=="omitted_expanded_fields"?{visibleCol:scenario==="visible_conflict"?999:12,
              displayCol:scenario==="display_conflict"?0:22}:{})}},
          ...(post&&(scenario==="helper_formula_conflict"||scenario==="helper_kind_conflict"||scenario==="helper_ref_conflict")
            ? [{id:"gristHelper_Display",fields:{colRef:scenario==="helper_ref_conflict"?29:22,type:"Any",
                isFormula:scenario!=="helper_kind_conflict",
                formula:scenario==="helper_formula_conflict"?"$Other.Name":"$Customer.Name"}}] : []),
          ...(mixed?[{id:post?"Canonical_Label":"Ordinary",fields:{
            colRef:post&&scenario==="mixed_ref_conflict"?99:24,type:"Text"}}]:[])
        ]}
      ]};
    };
    const {grist}=service(1000,100,2,20,{
      listTables:async()=>{reads++;return schema(writes>0);},
      listColumns:async()=>{hiddenReads++;return {columns:[
        {id:"Customer",fields:{colRef:21,type:"Ref:Customers",visibleCol:12,displayCol:22}},
        {id:"gristHelper_Display",fields:{colRef:22,type:"Any",isFormula:true,formula:"$Customer.Name"}},
        ...(mixed?[{id:scenario==="mixed_id_conflict"?"Conflicting_Label":"Canonical_Label",
          fields:{colRef:24,type:"Text"}}]:[])
      ]};},
      applyUserActions:async(_doc:string,actions:unknown[][])=>{
        writes++;
        if(mixed)assert.deepEqual(actions,[
          ["UpdateRecord","_grist_Tables_column",21,{visibleCol:12}],
          ["SetDisplayFormula","Orders",null,21,"$Customer.Name"],
          ["UpdateRecord","_grist_Tables_column",24,{label:"Canonical label"}]
        ]);
        return {};
      }
    });
    const request=grist.updateColumns("doc","Orders",[
      {id:"Customer",fields:{visibleColumnId:"Name"}},
      ...(mixed?[{id:"Ordinary",fields:{label:"Canonical label"}}]:[])
    ]);
    if(scenario==="success"||scenario==="mixed_success"||scenario==="omitted_expanded_fields"){
      assert.deepEqual(await request,{tableId:"Orders",targetColumnIds:mixed?["Customer","Ordinary"]:["Customer"],
        updatedColumns:[{targetColumnId:"Customer",columnId:"Customer",visibleColumnId:"Name"},
          ...(mixed?[{targetColumnId:"Ordinary",columnId:"Canonical_Label"}]:[])],updated:true});
      assert.equal(reads,3);assert.equal(hiddenReads,1);assert.equal(writes,1);
    }else if(["renamed_after","foreign_helper","visible_conflict","display_conflict","helper_formula_conflict",
      "helper_kind_conflict","helper_ref_conflict","mixed_id_conflict","mixed_ref_conflict"].includes(scenario)){
      await assert.rejects(request,error=>{
        const body=JSON.parse(errorResult(error).content[0]!.text);
        assert.equal(body.effectState,"APPLIED");
        assert.equal(body.code,"write_verification_failed");
        assert.equal(body.postconditionVerified,false);
        assert.equal(body.retryWholeOperation,false);
        assert.doesNotMatch(JSON.stringify(body),/gristHelper|\$Customer|\$Other|Conflicting_Label/);
        return true;
      });
      assert.equal(reads,3);assert.equal(hiddenReads,1);assert.equal(writes,1);
    }else{
      await assert.rejects(request,/changed before mutation/);
      assert.equal(reads,2);assert.equal(hiddenReads,0);assert.equal(writes,0);
    }
  }
});

test("reconciled records use one closed native bundle with no padded cells or reordered row evidence",async()=>{
  const calls:unknown[]=[];
  const {grist}=service(1000,100,4,20,{
    applyUserActions:async(doc:string,actions:unknown[][])=>{
      calls.push({doc,actions});
      return {retValues:actions.map(()=>null)};
    }
  });
  const rows=[{id:9,fields:{Qty:4}},{id:7,fields:{Name:"C"}},{id:8,fields:{Qty:5}}];
  assert.deepEqual(await grist.updateReconciledRecords("doc","Items",rows),{recordIds:[9,7,8]});
  assert.deepEqual(calls,[{doc:"doc",actions:[
    ["BulkUpdateRecord","Items",[9,8],{Qty:[4,5]}],
    ["BulkUpdateRecord","Items",[7],{Name:["C"]}]
  ]}]);
  for(const [table,invalid] of [
    ["_grist_Tables",rows],["Items",[{id:9,fields:{_grist_Secret:1}}]],
    ["Items",[rows[0]!,rows[0]!]],["Items",[{id:9,fields:{}}]]
  ] as const){
    await assert.rejects(grist.updateReconciledRecords("doc",table,[...invalid]));
  }
  assert.equal(calls.length,1);
});
test("native bundle incomplete acknowledgement remains uncertain",async()=>{
  for(const result of [null,{retValues:[]},{retValues:[null]},{retValues:[null,7]}]){
    const {grist}=service(1000,100,4,20,{applyUserActions:async()=>result});
    await assert.rejects(grist.updateReconciledRecords("doc","Items",[
      {id:9,fields:{Qty:4}},{id:7,fields:{Name:"C"}}
    ]),error=>{
      const body=JSON.parse(errorResult(error).content[0]!.text);
      assert.equal(body.effectState,"UNCERTAIN");
      assert.equal(body.uncertainItems,2);
      assert.equal(body.retryWholeOperation,false);
      return true;
    });
  }
});

test("fixed create-only service bounds and validates the closed native request",async()=>{
  const calls:unknown[]=[];
  const {grist}=service(1000,100,2,20,{
    createMissingKeyedRecords:async(...args:unknown[])=>{
      calls.push(args);
      return {recordIds:[[3],[]],addRecordIds:[3],updateRecordIds:[]};
    }
  });
  const rows=[{fields:{Name:"A",Qty:1}},{fields:{Name:"B",Qty:2}}];
  await grist.createMissingKeyedRecords("doc","Items","Name",rows);
  assert.deepEqual(calls,[["doc","Items","Name",rows]]);
  for(const invalid of [[rows[0]!,rows[0]!],[rows[0]!,{fields:{Name:"B"}}],
    [...rows,{fields:{Name:"C",Qty:3}}],[{fields:{Name:"A",Qty:["C"]}}]]){
    await assert.rejects(grist.createMissingKeyedRecords("doc","Items","Name",invalid));
  }
  await assert.rejects(grist.createMissingKeyedRecords("doc","_grist_Tables","Name",rows));
  await assert.rejects(grist.createMissingKeyedRecords("doc","Items","sort_by",[{fields:{sort_by:"A"}}]));
  assert.equal(calls.length,1);
});

test("create-only policy observation recognizes only unrestricted bootstrap metadata",async()=>{
  for(const mode of ["empty","rules","shares","unavailable"] as const){
    const reads:string[]=[];
    const {grist}=service(1000,100,2,20,{
      queryRecords:async(_doc:string,table:string,options:unknown)=>{
        reads.push(table);
        assert.deepEqual(options,{limit:2,hidden:true});
        if(mode==="unavailable")throw Error("private metadata");
        return {records:(mode==="rules"&&table==="_grist_ACLRules"||
          mode==="shares"&&table==="_grist_Shares")?[{id:7,fields:{}}]:[]};
      }
    });
    assert.equal(await grist.hasUnrestrictedBootstrapPolicy("doc"),mode==="empty");
    assert.deepEqual(reads.sort(),["_grist_ACLResources","_grist_ACLRules","_grist_Shares"].sort());
  }
});

test("verified native deletion requires one batch and exact null acknowledgement",async()=>{
  const calls:unknown[]=[];
  const {grist}=service(1000,100,2,20,{deleteRecords:async(...args:unknown[])=>{calls.push(args);return null;}});
  await grist.deleteReconciledRecords("doc","Items",[9,7]);
  assert.deepEqual(calls,[["doc","Items",[9,7],true]]);
  for(const ids of [[],[1,1],[0],[1,2,3],[Number.MAX_SAFE_INTEGER+1]])
    await assert.rejects(grist.deleteReconciledRecords("doc","Items",ids));
  assert.equal(calls.length,1);
  for(const ack of [undefined,{},[],true]){
    const {grist}=service(1000,100,2,20,{deleteRecords:async()=>ack});
    await assert.rejects(grist.deleteReconciledRecords("doc","Items",[1]),error=>{
      assert.ok(error instanceof UncertainWriteError);
      assert.equal(error.uncertainItems,1);
      return true;
    });
  }
});

test("projected queries retain only requested native fields and report exact limit saturation",async()=>{
  const response={records:[{id:7,fields:{Name:"A",Private:"not requested",Tags:["L","x"],Masked:["C"],Empty:null}},
    {id:2,fields:{Name:"B",Private:"not requested"}}],extra:"not projected"};
  const calls:unknown[]=[];
  const {grist}=service(2,100,2,20,{queryRecords:async(...args:unknown[])=>{calls.push(args);return response;}});
  const columnIds=["Name","Tags","Masked","Empty","Unknown"];
  assert.deepEqual(await grist.queryRecords("doc","Items",{columnIds,filter:{Name:["A","B"]},sort:"-id",cellFormat:"typed"}),{
    records:[{id:7,fields:{Name:"A",Tags:["L","x"],Masked:["C"],Empty:null}},{id:2,fields:{Name:"B"}}],
    projection:{columnIds,limit:2,limitReached:true}});
  assert.deepEqual(calls[0],["doc","Items",{filter:{Name:["A","B"]},sort:"-id",limit:2,hidden:false,cellFormat:"typed"}]);
  assert.deepEqual(await grist.queryRecords("doc","Items",{columnIds:[]}),{
    records:[{id:7,fields:{}},{id:2,fields:{}}],projection:{columnIds:[],limit:2,limitReached:true}});
  assert.deepEqual(await grist.queryRecords("doc","Items",{}),response);
  assert.deepEqual(calls[2],["doc","Items",{limit:2}]);
  const empty=service(0,100,2,20);
  assert.deepEqual(await empty.grist.queryRecords("doc","Items",{columnIds:[]}),{
    records:[],projection:{columnIds:[],limit:50,limitReached:false}});
});
test("projected queries refuse invalid selectors and malformed native responses without exposing cells",async()=>{
  let reads=0;
  const {grist}=service(2,100,2,20,{queryRecords:async()=>{reads++;return {records:[]};}});
  for(const columnIds of [["id"],["_grist_Internal"],["gristHelper_Display"],["A","A"],Array.from({length:33},(_,i)=>"Col"+i)])
    await assert.rejects(grist.queryRecords("doc","Items",{columnIds}));
  await assert.rejects(grist.queryRecords("doc","Items",{columnIds:[],hidden:true}));
  await assert.rejects(grist.queryRecords("doc","Items",{columnIds:[],limit:3}));
  assert.equal(reads,0);
  for(const response of [null,{records:null},{records:[{id:0,fields:{}}]},
    {records:[{id:1,fields:null}]},{records:[{id:1,fields:{}},{id:1,fields:{}}]},
    {records:[{id:1,fields:{}},{id:2,fields:{}},{id:3,fields:{}}]}]){
    const h=service(2,100,2,20,{queryRecords:async()=>response});
    await assert.rejects(h.grist.queryRecords("doc","Items",{columnIds:["Name"]}),/malformed/);
  }
});

test("native conditional Text update uses one fixed no-add action and strict nested slots",async()=>{
  for(const matched of [true,false]){
    const calls:unknown[]=[];
    const {grist}=service(1000,100,2,20,{applyUserActions:async(...args:unknown[])=>{
      calls.push(args);
      return {retValues:[{recordIds:matched?[[7]]:[[]],addRecordIds:[],updateRecordIds:matched?[[7]]:[]}]};
    }});
    assert.deepEqual(await grist.updateConditionallyReconciledRecords("doc","Items",[{id:7,expected:{Name:"",Guard:"kept"},fields:{Name:"new"}}]),matched?[7]:[]);
    assert.deepEqual(calls,[["doc",[["BulkAddOrUpdateRecord","Items",{id:[7],Name:[""],Guard:["kept"]},{Name:["new"]},
      {add:false,update:true,on_many:"none"}]]]]);
    for(const key of ["self","sort_by","order_by","id"])
      await assert.rejects(grist.updateConditionallyReconciledRecords("doc","Items",[{id:7,expected:{[key]:"old"},fields:{[key]:"new"}}]));
    for(const changes of [{},{Name:""},{Unknown:"new"},{Name:7}])
      await assert.rejects(grist.updateConditionallyReconciledRecords("doc","Items",[{id:7,expected:{Name:"",Guard:"kept"},fields:changes}]));
    assert.equal(calls.length,1);
  }
  for(const ack of [null,{recordIds:[[8]],addRecordIds:[],updateRecordIds:[[8]]},
    {recordIds:[[7]],addRecordIds:[],updateRecordIds:[7]},
    {recordIds:[[]],addRecordIds:[7],updateRecordIds:[]},
    {recordIds:[[]],addRecordIds:[],updateRecordIds:[[7]]}]){
    const {grist}=service(1000,100,2,20,{applyUserActions:async()=>({retValues:[ack]})});
    await assert.rejects(grist.updateConditionallyReconciledRecords("doc","Items",[{id:7,expected:{Name:"old"},fields:{Name:"new"}}]),error=>{
      assert.ok(error instanceof GristTransportError);
      assert.equal(error.effectKnowledge,"UNCERTAIN");
      return true;
    });
  }
});

test("conditional native bundle groups guard/patch shapes and restores input order",async()=>{
  const rows=[{id:9,expected:{Name:"A",Guard:"g9"},fields:{Name:"B"}},
    {id:7,expected:{Name:"A",Guard:"g7"},fields:{Guard:"next"}},
    {id:8,expected:{Guard:"g8",Name:"C"},fields:{Name:"D"}}];
  const ack=[{recordIds:[[9],[]],addRecordIds:[],updateRecordIds:[[9]]},
    {recordIds:[[7]],addRecordIds:[],updateRecordIds:[[7]]}];
  const calls:unknown[]=[];
  const h=service(1000,100,3,20,{applyUserActions:async(...args:unknown[])=>{
    calls.push(args);return {retValues:ack};
  }});
  assert.deepEqual(await h.grist.updateConditionallyReconciledRecords("doc","Items",rows),[9,7]);
  const opts={add:false,update:true,on_many:"none"};
  assert.deepEqual(calls,[["doc",[
    ["BulkAddOrUpdateRecord","Items",{id:[9,8],Name:["A","C"],Guard:["g9","g8"]},{Name:["B","D"]},opts],
    ["BulkAddOrUpdateRecord","Items",{id:[7],Name:["A"],Guard:["g7"]},{Guard:["next"]},opts]
  ]]]);
  for(const invalid of [[ack[0]], [ack[1],ack[0]],
    [{...ack[0],updateRecordIds:[[8]]},ack[1]],
    [{...ack[0],recordIds:[[9],[9]]},ack[1]]]){
    const q=service(1000,100,3,20,{applyUserActions:async()=>({retValues:invalid})});
    await assert.rejects(q.grist.updateConditionallyReconciledRecords("doc","Items",rows),
      error=>error instanceof GristTransportError&&error.effectKnowledge==="UNCERTAIN");
  }
  await assert.rejects(h.grist.updateConditionallyReconciledRecords("doc","Items",[rows[0]!,rows[0]!]));
  assert.equal(calls.length,1);
});

test("conditional dispatcher preserves scalar values without coercion",async()=>{
  const calls:unknown[]=[];
  const h=service(1000,100,2,20,{applyUserActions:async(...args:unknown[])=>{
    calls.push(args);return {retValues:[{recordIds:[[7]],addRecordIds:[],updateRecordIds:[[7]]}]};
  }});
  const expected={Status:"Ready",Flag:false,Count:-2147483648,Amount:1.25},fields={Flag:true,Amount:-2.5};
  assert.deepEqual(await h.grist.updateConditionallyReconciledRecords("doc","Items",[{id:7,expected,fields}]),[7]);
  assert.deepEqual(calls,[["doc",[["BulkAddOrUpdateRecord","Items",{id:[7],Status:["Ready"],Flag:[false],Count:[-2147483648],Amount:[1.25]},
    {Flag:[true],Amount:[-2.5]},{add:false,update:true,on_many:"none"}]]]]);
  for(const bad of [{Flag:1},{Amount:NaN},{Amount:-0},{Amount:null},{Amount:["d",0]}])
    await assert.rejects(h.grist.updateConditionallyReconciledRecords("doc","Items",[{id:7,expected,fields:bad}]));
  assert.equal(calls.length,1);
});

test("unqualified native lookup cannot dispatch create-only or no-add requests",async()=>{
  let dispatches=0;
  const h=service(1000,100,2,20,{
    createMissingKeyedRecords:async()=>{dispatches++;return {};},
    applyUserActions:async()=>{dispatches++;return {};}
  },false);
  await assert.rejects(h.grist.createMissingKeyedRecords("doc","Items","Name",[{fields:{Name:"A"}}]),/not qualified/);
  await assert.rejects(h.grist.updateConditionallyReconciledRecords("doc","Items",[
    {id:7,expected:{Name:"A"},fields:{Name:"B"}}]),/not qualified/);
  assert.equal(dispatches,0);
});

test("conditional Ref dispatcher translates both validated typed sides to exact native row IDs",async()=>{
  const calls:unknown[]=[];
  const h=service(1000,100,2,20,{applyUserActions:async(...args:unknown[])=>{
    calls.push(args);return {retValues:[{recordIds:[[7]],addRecordIds:[],updateRecordIds:[[7]]}]};
  }});
  const expected={Left:["R","Targets",1],Right:["R","Other",1],Name:"keep"};
  assert.deepEqual(await h.grist.updateConditionallyReconciledRecords("doc","Items",[
    {id:7,expected,fields:{Left:["R","Targets",2]}}]),[7]);
  assert.deepEqual(calls,[["doc",[["BulkAddOrUpdateRecord","Items",{id:[7],Left:[1],Right:[1],Name:["keep"]},
    {Left:[2]},{add:false,update:true,on_many:"none"}]]]]);
  for(const bad of [2,["R","Other",2],["R","Targets",0],["R","Targets",2147483648],["r","Targets",[2]],["R","Targets",1]])
    await assert.rejects(h.grist.updateConditionallyReconciledRecords("doc","Items",[{id:7,expected,fields:{Left:bad}}]));
  assert.equal(calls.length,1);
});

test("construction schema preview refuses conflicting or stale plans before dispatch",async()=>{
  for(const kind of ["tables","columns"] as const){
    const column={id:"Name",fields:{type:"Text"}},existing={id:"Name",fields:{colRef:11,type:"Int"}};
    for(const mode of ["conflict","drift"] as const){
      let reads=0,writes=0;
      const snapshot=()=>{reads++;return mode==="conflict"||reads>1?[existing]:[];};
      const h=service(1000,100,2,20,{
        listTables:async()=>({tables:snapshot().length?[{id:"Seed",fields:{tableRef:1},columns:[existing]}]:[]}),
        listColumns:async()=>({columns:snapshot()}),
        createTables:async()=>{writes++;return {};},createColumns:async()=>{writes++;return {};}
      });
      const run=kind==="tables"?h.grist.ensureTables("doc",[{id:"Seed",columns:[column]}],{preview:true}):
        h.grist.ensureColumns("doc","Seed",[column],{preview:true});
      await assert.rejects(run,/conflict|changed before creation/);
      assert.equal(writes,0);
    }
  }
});

test("schema identity previews share fresh preflight and never dispatch",async()=>{
  for(const kind of ["rename","table","columns"] as const){
    for(const scenario of ["success","missing","stale","private"] as const){
      if(kind==="table"&&scenario==="private")continue;
      let reads=0;
      const columnId=scenario==="private"?"gristHelper_Secret":"A";
      const {grist,observed}=service(1000,100,2,20,{
        listColumns:async()=>({columns:[{id:scenario==="missing"?"Other":columnId,
          fields:{colRef:++reads===2&&scenario==="stale"?9:4}}]}),
        queryRecords:async(_doc:string,table:string)=>{
          if(table==="_grist_Tables"){
            if(kind==="table")reads++;
            return {records:[{id:kind==="table"&&reads===2&&scenario==="stale"?9:1,
              fields:{tableId:kind==="table"&&scenario==="missing"?"Other":"Items"}},
              {id:8,fields:{tableId:""}}]};
          }
          reads++;
          return {records:[{id:reads===2&&scenario==="stale"?9:4,
            fields:{colId:scenario==="missing"?"Other":columnId,parentId:1}},
            {id:5,fields:{colId:"B",parentId:1}},{id:6,fields:{colId:"",parentId:0}}]};
        }
      });
      const preview={preview:true};
      const operation=kind==="rename"?grist.renameColumn("doc","Items",columnId,"Requested",preview):
        kind==="table"?grist.deleteTable("doc","Items",preview):
        grist.deleteColumns("doc","Items",["B",columnId],preview);
      if(scenario==="success"){
        const expected={documentId:"doc",tableId:"Items",preview:true,
          ...(kind==="rename"?{oldColumnId:"A",requestedNewColumnId:"Requested",pendingRename:true}:
            kind==="table"?{pendingDeletionTableId:"Items"}:{pendingDeletionColumnIds:["B","A"]})};
        assert.deepEqual(await operation,expected);
        assert.equal(reads,2);
      }else{
        await assert.rejects(operation);
        if(scenario==="private")assert.equal(reads,0);
      }
      assert.deepEqual(observed,[]);
    }
  }
});

test("schema update previews reuse fresh identities and reference display planning without dispatch",async()=>{
  for(const kind of ["table","column","display"] as const){
    for(const scenario of ["success","missing","stale","private"] as const){
      let reads=0;
      const source=scenario==="private"?"gristHelper_Private":"Items";
      const column=scenario==="private"?"gristHelper_Private":"Customer";
      const schema=()=>{reads++;return {tables:[
        {id:scenario==="missing"&&kind==="table"?"Other":source,fields:{tableRef:reads===2&&scenario==="stale"?9:1},
          columns:[{id:column,fields:{colRef:3,type:"Ref:People"}}]},
        {id:"People",fields:{tableRef:2},columns:[{id:scenario==="missing"?"Other":"Name",fields:{colRef:4,type:"Text"}}]}
      ]};};
      const {grist,observed}=service(1000,100,2,20,{
        listTables:async()=>schema(),
        listColumns:async()=>({columns:[{id:scenario==="missing"?"Other":column,fields:{colRef:++reads===2&&scenario==="stale"?9:3}}]})
      });
      const preview={preview:true};
      const operation=kind==="table"?grist.updateTables("doc",[{id:source,fields:{tableId:"Requested name"}}],preview):
        grist.updateColumns("doc","Items",[{id:column,fields:kind==="display"?{visibleColumnId:"Name"}:{label:"Requested label"}}],preview);
      if(scenario==="success"){
        assert.deepEqual(await operation,{documentId:"doc",preview:true,pendingNativeDispatch:true,
          ...(kind==="table"?{targetTableIds:["Items"]}:{tableId:"Items",targetColumnIds:["Customer"]})});
        assert.equal(reads,2);
      }else{
        await assert.rejects(operation);
        if(scenario==="private")assert.equal(reads,0);
      }
      assert.deepEqual(observed,[]);
    }
  }
});
