import assert from "node:assert/strict";
import test from "node:test";
import {
  acknowledgedRecordIds, acknowledgedCreateOnlyIds, useNativeCreateOnly, readKeyedRecordSchema, readUniqueKeyRecord, readUniqueTextKeyRecords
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
  assert.equal(readUniqueKeyRecord({records:[]},fields),undefined);
  assert.equal(readUniqueKeyRecord({records:[{id:42,fields}]},fields),42);
  assert.throws(() => readUniqueKeyRecord({records:[{id:42,fields:{Name:fields.Name,Qty:8}}]},fields),/conflicts/);
  assert.throws(() => readUniqueKeyRecord({records:[
    {id:42,fields},{id:43,fields}
  ]},fields),/duplicate/);
  assert.throws(() => readUniqueKeyRecord({records:[{id:0,fields}]},fields),/identity/);
  assert.throws(() => readUniqueKeyRecord({records:[{id:42,fields:{Name:fields.Name}}]},fields),/conflicts/);
  assert.throws(() => readUniqueKeyRecord({records:null},fields),/missing/);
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

test("native create-only acknowledgements distinguish skipped and created slots",()=>{
  assert.deepEqual(acknowledgedCreateOnlyIds({recordIds:[[],[5],[],[2]],addRecordIds:[2,5],updateRecordIds:[]},4),
    [null,5,null,2]);
  assert.deepEqual(acknowledgedCreateOnlyIds({recordIds:[[]],addRecordIds:[],updateRecordIds:[]},1),[null]);
  for(const response of [
    {recordIds:[[],[5]],addRecordIds:[],updateRecordIds:[]},
    {recordIds:[[5],[5]],addRecordIds:[5,5],updateRecordIds:[]},
    {recordIds:[[5],[]],addRecordIds:[5],updateRecordIds:[[7]]},
    {recordIds:[[5,6],[]],addRecordIds:[5,6],updateRecordIds:[]},
    {recordIds:[["5"],[]],addRecordIds:[5],updateRecordIds:[]},
    {recordIds:[[0],[]],addRecordIds:[0],updateRecordIds:[]}
  ])assert.throws(()=>acknowledgedCreateOnlyIds(response,2),/acknowledgement/);
});
test("native create-only is selected only for ordinary one-batch homogeneous plain scalar seeds",()=>{
  const ordinary={...table,fields:{tableRef:4,summarySourceTable:0,onDemand:false},
    columns:columns.map(c=>({...c,fields:{...c.fields,formula:""}}))};
  const rows=[{fields:{Name:"A",Qty:1}},{fields:{Name:"B",Qty:2}}];
  assert.equal(useNativeCreateOnly(ordinary,"Name",rows,2),true);
  assert.equal(useNativeCreateOnly(ordinary,"Name",rows,1),false);
  assert.equal(useNativeCreateOnly(ordinary,"Name",[rows[0]!,{fields:{Name:"B"}}],2),false);
  assert.equal(useNativeCreateOnly(ordinary,"Name",[{fields:{Name:"A",Qty:"1"}}],2),false);
  assert.equal(useNativeCreateOnly({...ordinary,fields:{...ordinary.fields,onDemand:true}},"Name",rows,2),false);
  assert.equal(useNativeCreateOnly({...ordinary,columns:ordinary.columns.map(c=>c.id==="Name"?
    {...c,fields:{...c.fields,formula:"'changed'"}}:c)},"Name",rows,2),false);
  for(const key of ["self","sort_by","order_by"]){
    const renamed={...ordinary,columns:ordinary.columns.map(c=>c.id==="Name"?{...c,id:key}:c)};
    assert.equal(useNativeCreateOnly(renamed,key,[{fields:{[key]:"A",Qty:1}}],2),false);
  }
});

test("composite key qualification preserves exact tuple identity without delimiter collisions",()=>{
  const ordinary={...table,fields:{tableRef:4,summarySourceTable:0,onDemand:false},
    columns:[...columns,{id:"GroupCode",fields:{colRef:14,type:"Text",isFormula:false}}]
      .map(c=>({...c,fields:{...c.fields,formula:""}}))};
  const key=["Name","GroupCode"];
  const rows=[{fields:{Name:"a|b",GroupCode:"c",Qty:1}},{fields:{Name:"a",GroupCode:"b|c",Qty:2}}];
  assert.equal(useNativeCreateOnly(ordinary,key,rows,2),true);
  assert.deepEqual(readKeyedRecordSchema({tables:[ordinary]},"Items",key,rows),ordinary);
  assert.equal(useNativeCreateOnly(ordinary,key,[rows[0]!,rows[0]!],2),false);
  assert.equal(useNativeCreateOnly(ordinary,["Name","Name"],rows,2),false);
  assert.equal(useNativeCreateOnly(ordinary,["Name","sort_by"],rows,2),false);
  assert.equal(useNativeCreateOnly(ordinary,key,[{fields:{Name:"a",GroupCode:" ",Qty:1}}],2),false);
  assert.equal(useNativeCreateOnly(ordinary,key,[{fields:{Name:"a",GroupCode:"b",Qty:2147483648}}],2),false);
  assert.equal(useNativeCreateOnly(ordinary,key,rows,1),false);
  assert.throws(()=>readKeyedRecordSchema({tables:[ordinary]},"Items",["Name","Qty"],rows),/Text/);
});

test("composite Ref keys bind stable native destination identity",()=>{
  const target={id:"Targets",fields:{tableRef:9,summarySourceTable:0,onDemand:false},columns:[]};
  const source={...table,fields:{tableRef:4,summarySourceTable:0,onDemand:false},columns:[
    ...columns.map(c=>({...c,fields:{...c.fields,formula:""}})),
    {id:"Target",fields:{colRef:14,type:"Ref:Targets",isFormula:false,formula:"",reverseCol:0}}]};
  const rows=[{fields:{Name:"A",Target:["R","Targets",1],Qty:2}},
    {fields:{Name:"A",Target:["R","Targets",2],Qty:2}}],key=["Name","Target"];
  assert.equal(useNativeCreateOnly(source,key,rows,2),true);
  assert.deepEqual(readKeyedRecordSchema({tables:[source,target]},"Items",key,rows),
    {...source,referenceTargets:[{columnId:"Target",tableRef:9}]});
  assert.notDeepEqual(readKeyedRecordSchema({tables:[source,{...target,fields:{...target.fields,tableRef:10}}]},"Items",key,rows),
    readKeyedRecordSchema({tables:[source,target]},"Items",key,rows));
  for(const bad of [1,["R","Other",1],["R","Targets",0],["R","Targets",2147483648],["r","Targets",[1]]]){
    const invalid=[{fields:{Name:"A",Target:bad,Qty:2}}];
    assert.equal(useNativeCreateOnly(source,key,invalid,2),false);
    assert.throws(()=>readKeyedRecordSchema({tables:[source,target]},"Items",key,invalid));
  }
  assert.equal(useNativeCreateOnly(source,"Name",rows,2),false);
  assert.throws(()=>readKeyedRecordSchema({tables:[source]},"Items",key,rows),/destination/);
  const paired={...source,columns:source.columns.map(c=>c.id==="Target"?{...c,fields:{...c.fields,reverseCol:11}}:c)};
  assert.equal(useNativeCreateOnly(paired,key,rows,2),false);
  assert.throws(()=>readKeyedRecordSchema({tables:[paired,target]},"Items",key,rows),/unpaired/);
});

test("composite seed payloads share exact Ref destination checks and admit native Choice",()=>{
  const target={id:"Targets",fields:{tableRef:9,summarySourceTable:0,onDemand:false},columns:[]};
  const supervisor={id:"Staff",fields:{tableRef:10,summarySourceTable:0,onDemand:false},columns:[]};
  const source={...table,fields:{tableRef:4,summarySourceTable:0,onDemand:false},columns:[
    ...columns.map(c=>({...c,fields:{...c.fields,formula:""}})),
    {id:"Target",fields:{colRef:14,type:"Ref:Targets",isFormula:false,formula:"",reverseCol:0}},
    {id:"Supervisor",fields:{colRef:15,type:"Ref:Staff",isFormula:false,formula:"",reverseCol:0}},
    {id:"Status",fields:{colRef:16,type:"Choice",isFormula:false,formula:""}}]};
  const key=["Name","Target"];
  const rows=[{fields:{Name:"A",Target:["R","Targets",1],Qty:2,Supervisor:["R","Staff",1],Status:"Pending"}},
    {fields:{Name:"B",Target:["R","Targets",2],Qty:3,Supervisor:["R","Staff",2],Status:"Done"}}];
  const snapshot=(staff=supervisor)=>readKeyedRecordSchema({tables:[source,target,staff]},"Items",key,rows);
  assert.deepEqual(snapshot(),{...source,referenceTargets:[{columnId:"Supervisor",tableRef:10},{columnId:"Target",tableRef:9}]});
  assert.notDeepEqual(snapshot({...supervisor,fields:{...supervisor.fields,tableRef:20}}),snapshot());
  assert.equal(useNativeCreateOnly(source,key,rows,2),true);
  assert.equal(useNativeCreateOnly(source,"Name",rows,2),false);
  assert.equal(useNativeCreateOnly(source,["Name","Status"],rows,2),false);
  assert.throws(()=>readKeyedRecordSchema({tables:[source,target,supervisor]},"Items",["Name","Status"],rows),/Text/);
  for(const bad of [1,["R","Targets",1],["R","Staff",0],["R","Staff",2147483648],["r","Staff",[1]]]){
    const invalid=[{fields:{...rows[0]!.fields,Supervisor:bad}}];
    assert.equal(useNativeCreateOnly(source,key,invalid,2),false);
    assert.throws(()=>readKeyedRecordSchema({tables:[source,target,supervisor]},"Items",key,invalid),/Ref/);
  }
  assert.equal(useNativeCreateOnly(source,key,[{fields:{...rows[0]!.fields,Status:1}}],2),false);
  assert.throws(()=>readKeyedRecordSchema({tables:[source,target]},"Items",key,rows),/destination/);
  const paired={...source,columns:source.columns.map(c=>c.id==="Supervisor"?{...c,fields:{...c.fields,reverseCol:11}}:c)};
  assert.equal(useNativeCreateOnly(paired,key,rows,2),false);
  assert.throws(()=>readKeyedRecordSchema({tables:[paired,target,supervisor]},"Items",key,rows),/unpaired/);
  const row=rows[0]!;
  assert.equal(readUniqueKeyRecord({records:[{id:7,fields:row.fields}]},row.fields),7);
  assert.throws(()=>readUniqueKeyRecord({records:[{id:7,fields:{...row.fields,Supervisor:["R","Targets",1]}}]},row.fields),/conflicts/);
});
