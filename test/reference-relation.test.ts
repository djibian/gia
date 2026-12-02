import assert from "node:assert/strict";
import test from "node:test";
import { readReferenceRelation,verifyCreatedReferenceRelation,emptyNativeRows,bootstrapPolicyUnrestricted } from "../src/grist/referenceRelation.js";
const ordinary={summarySourceTable:0,onDemand:false,locked:false};
const original={tables:[
  {id:"Children",fields:{...ordinary,tableRef:1},columns:[{id:"Parent",fields:{colRef:11,type:"Ref:Parents",isFormula:false,formula:"",reverseCol:0}}]},
  {id:"Parents",fields:{...ordinary,tableRef:2},columns:[{id:"Name",fields:{colRef:12,type:"Text",isFormula:false,formula:"",reverseCol:0}}]}
]};
test("native relation projection validates mutual stable identity and exact visible schema preservation",()=>{
  assert.deepEqual(readReferenceRelation(original,"Children","Parent"),{status:"unbound",targetTableId:"Parents",sourceType:"Ref"});
  const after=structuredClone(original);
  after.tables[0]!.columns[0]!.fields.reverseCol=13;
  after.tables[1]!.columns.push({id:"Children",fields:{colRef:13,type:"RefList:Children",isFormula:false,formula:"",reverseCol:11}});
  assert.deepEqual(verifyCreatedReferenceRelation(original,after,"Children","Parent","Parents"),
    {status:"paired",targetTableId:"Parents",sourceType:"Ref",reverseColumnId:"Children",reverseType:"RefList"});
  assert.deepEqual(readReferenceRelation(after,"Parents","Children"),
    {status:"paired",targetTableId:"Children",sourceType:"RefList",reverseColumnId:"Parent",reverseType:"Ref"});
  after.tables[1]!.columns[0]!.fields.type="Int";
  assert.throws(()=>verifyCreatedReferenceRelation(original,after,"Children","Parent","Parents"),/untargeted/);
  after.tables[1]!.columns[1]!.fields.reverseCol=0;
  assert.deepEqual(readReferenceRelation(after,"Children","Parent"),{status:"incomplete"});
  assert.equal(emptyNativeRows({records:[]}),true);
  assert.equal(emptyNativeRows({records:[{id:1}]}),false);
  assert.equal(emptyNativeRows({}),false);
});

test("bootstrap emptiness requires absence of custom ACL and shares",()=>{
  const resources={records:[{id:1,fields:{tableId:"",colIds:""}}]};
  const rules={records:[{id:1,fields:{resource:1,permissions:63,principals:"[1]",aclColumn:0,
    aclFormula:"",aclFormulaParsed:"",permissionsText:"",userAttributes:"",memo:"",rulePos:null}}]};
  const empty={records:[]};
  assert(bootstrapPolicyUnrestricted(resources,rules,empty));
  assert(bootstrapPolicyUnrestricted(empty,empty,empty));
  assert(!bootstrapPolicyUnrestricted(resources,rules,{records:[{id:1}]}));
  assert(!bootstrapPolicyUnrestricted(resources,{records:[...rules.records,{id:2}]},empty));
  assert(!bootstrapPolicyUnrestricted({records:[{id:1,fields:{tableId:"Parents",colIds:"*"}}]},rules,empty));
  assert(!bootstrapPolicyUnrestricted(resources,{records:[{id:1,fields:{...rules.records[0]!.fields,permissionsText:"-R"}}]},empty));
  assert(!bootstrapPolicyUnrestricted({},rules,empty));
});
