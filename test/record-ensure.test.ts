import assert from "node:assert/strict";
import test from "node:test";
import {
  acknowledgedRecordIds, readKeyedRecordSchema, readUniqueTextKeyRecord, readUniqueTextKeyRecords
} from "../src/grist/recordEnsure.js";

const columns = [
  {id:"Name",fields:{colRef:11,type:"Text",isFormula:false}},
  {id:"Qty",fields:{colRef:12,type:"Int",isFormula:false}},
  {id:"Computed",fields:{colRef:13,type:"Text",isFormula:true}}
];
const table = {id:"Items",fields:{tableRef:4},columns};
const schema = {tables:[table]};
const fields = {Name:"Synthetic-Seed",Qty:7};

test("native Text key schema binds the complete visible table, writable columns and stable refs", () => {
  const read=(response:unknown,key:string,fields:Record<string,unknown>)=>
    readKeyedRecordSchema(response,"Items",key,[{fields}]);
  assert.deepEqual(read(schema,"Name",fields),table);
  assert.throws(() => read(schema,"Qty",{Qty:"wrong"}),/Text/);
  assert.throws(() => read(schema,"Missing",fields),/Text/);
  assert.throws(() => read(schema,"Name",{...fields,Computed:"no"}),/writable/);
  assert.throws(() => read({tables:[{...table,columns:[...columns,columns[0]]}]},"Name",fields),/ambiguous/);
  assert.throws(() => read({tables:[{...table,columns:[]}]},"Name",fields),/missing/);
  assert.throws(() => read({tables:[{...table,fields:{tableRef:0}}]},"Name",fields),/ambiguous/);
  assert.throws(() => read({tables:[{...table,columns:[{id:"Name",fields:{colRef:11,type:"Text"}},columns[1]]}]},"Name",fields),/Text/);
});

test("unique native row replay is a no-op only when every submitted field matches", () => {
  assert.equal(readUniqueTextKeyRecord({records:[]},fields),undefined);
  assert.equal(readUniqueTextKeyRecord({records:[{id:42,fields}]},fields),42);
  assert.throws(() => readUniqueTextKeyRecord({records:[{id:42,fields:{Name:fields.Name,Qty:8}}]},fields),/conflicts/);
  assert.throws(() => readUniqueTextKeyRecord({records:[
    {id:42,fields},{id:43,fields}
  ]},fields),/duplicate/);
  assert.throws(() => readUniqueTextKeyRecord({records:[{id:0,fields}]},fields),/identity/);
  assert.throws(() => readUniqueTextKeyRecord({records:[{id:42,fields:{Name:fields.Name}}]},fields),/conflicts/);
  assert.throws(() => readUniqueTextKeyRecord({records:null},fields),/missing/);
});

test("bounded native batch maps distinct Text keys and rejects conflicts and truncation", () => {
  const expected = [{fields:{Name:"A",Qty:2}},{fields:{Name:"B",Qty:3}}];
  const rows = {records:[{id:10,fields:{Name:"B",Qty:3}},{id:9,fields:{Name:"A",Qty:2}}]};
  assert.deepEqual(readUniqueTextKeyRecords(rows,"Name",expected,5),[9,10]);
  assert.deepEqual(readUniqueTextKeyRecords({records:[]},"Name",expected,5),[undefined,undefined]);
  assert.throws(() => readUniqueTextKeyRecords({records:[...rows.records,rows.records[0]]},
    "Name",expected,5),/duplicate|ambiguous/);
  assert.throws(() => readUniqueTextKeyRecords({records:[{id:15,fields:{Name:"A",Qty:5}}]},
    "Name",expected,5),/conflicts/);
  assert.throws(() => readUniqueTextKeyRecords({records:[{id:15,fields:{Name:"X",Qty:2}}]},
    "Name",expected,5),/unknown/);
  assert.throws(() => readUniqueTextKeyRecords({records:rows.records},"Name",expected,2),/truncated/);
});

test("creation acknowledgement maps ordered native IDs across Gia batches and refuses ambiguous evidence", () => {
  const first = {records:[{id:13},{id:4}]};
  const second = {records:[{id:8}]};
  assert.deepEqual(acknowledgedRecordIds(first,2),[13,4]);
  assert.deepEqual(acknowledgedRecordIds({batches:2,results:[first,second]},3),[13,4,8]);
  for (const bad of [
    null, {}, {records:[{id:13}]}, {records:[{id:13},{id:13}]},
    {records:[{id:13},{id:"4"}]}, {records:[{id:13},{id:0}]},
    {records:[{id:13},{id:4}],resultNormalizationIncomplete:true},
    {batches:2,results:[first]}, {batches:1,results:[first],records:first.records},
    {batches:2,results:[{records:[{id:13}]},{records:[{id:13}]}]},
    {batches:2,results:[{records:[{id:13}]},{records:[{id:4}],resultNormalizationIncomplete:true}]}
  ]) assert.throws(()=>acknowledgedRecordIds(bad,2),/acknowledgement/);
});
