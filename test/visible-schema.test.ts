import assert from "node:assert/strict";
import test from "node:test";
import {readVisibleSchema} from "../src/grist/visibleSchema.js";
import {tableColumnMaps} from "../src/grist/tableColumnMaps.js";

const column=(id:string,colRef:number)=>({id,fields:{colRef,type:"Text",opaque:{x:1}}});
const table=(id:string,tableRef:number,columns:ReturnType<typeof column>[]=[])=>({id,fields:{tableRef},columns});
const visible={tables:[table("A",1,[column("Name",10)]),table("B",2,[column("Name",11)])]};

test("expanded identities preserve native fields and table-local names without confusing identity domains",()=>{
  assert.deepEqual(readVisibleSchema(visible),visible.tables);
  const maps=tableColumnMaps({tableRef:2,tableId:"B"},visible);
  assert.deepEqual(maps?.byId,new Map([["Name",11]]));
  assert.deepEqual(maps?.byRef,new Map([[11,"Name"]]));
  assert.deepEqual(maps?.fieldsById.get("Name"),visible.tables[1]!.columns[0]!.fields);
  assert.equal(tableColumnMaps({tableRef:2,tableId:"A"},visible),null);
  assert.equal(tableColumnMaps({tableRef:3},visible),null);
  assert.deepEqual(readVisibleSchema({tables:[table("A",1,[column("Name",1)])]})[0]?.columns[0]?.fields.colRef,1);
});

test("every expanded consumer rejects malformed or ambiguous identities, including unrelated tables",()=>{
  for(const bad of [
    null, {}, {tables:[{id:"A",fields:{tableRef:1}}]},
    {tables:[...visible.tables,table("A",3)]},
    {tables:[...visible.tables,table("C",1)]},
    {tables:[...visible.tables,table("C",3,[column("Other",10)])]},
    {tables:[...visible.tables,table("C",3,[column("Other",12),column("Other",13)])]},
    {tables:[...visible.tables,table(" ",3)]},
    {tables:[...visible.tables,table("C",3,[column(" ",12)])]},
    {tables:[...visible.tables,table("C",Number.MAX_SAFE_INTEGER+1)]},
    {tables:[...visible.tables,table("C",3,[column("Other",Number.MAX_SAFE_INTEGER+1)])]},
    {tables:[...visible.tables,table("C",0)]}
  ]){
    assert.throws(()=>readVisibleSchema(bad),/inventory/);
    assert.equal(tableColumnMaps({tableRef:1},bad),null);
  }
});

test("expanded table and column budgets retain their inclusive boundaries",()=>{
  const tables=Array.from({length:1001},(_,i)=>table("T"+i,i+1));
  assert.equal(readVisibleSchema({tables:tables.slice(0,512)},512).length,512);
  assert.throws(()=>readVisibleSchema({tables:tables.slice(0,513)},512),/excessive/);
  assert.equal(readVisibleSchema({tables:tables.slice(0,1000)}).length,1000);
  assert.throws(()=>readVisibleSchema({tables}),/excessive/);
  assert.ok(tableColumnMaps({tableRef:1},{tables}));
  const columns=Array.from({length:5001},(_,i)=>column("C"+i,i+1));
  assert.equal(readVisibleSchema({tables:[table("A",1,columns.slice(0,5000))]})[0]?.columns.length,5000);
  const excessive={tables:[table("A",1,columns.slice(0,2500)),table("B",2,columns.slice(2500))]};
  assert.throws(()=>readVisibleSchema(excessive),/excessive/);
  assert.equal(tableColumnMaps({tableRef:1},excessive),null);
});
