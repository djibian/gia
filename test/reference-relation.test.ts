import assert from "node:assert/strict";
import test from "node:test";
import { readReferenceRelation,verifyCreatedReferenceRelation,emptyNativeRows,bootstrapPolicyUnrestricted, classifyReferencePairs, referencePairRecordIds,
  readReferenceCreationRows, expectedReverseMembership, verifyReferenceCreationRows } from "../src/grist/referenceRelation.js";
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

test("native pair observation distinguishes membership from missing, censored, error and invalid cells",()=>{
  const relation={status:"paired",targetTableId:"Parents",sourceType:"Ref",reverseColumnId:"Children",reverseType:"RefList"} as const;
  const pairs=[{sourceRecordId:1,targetRecordId:2},{sourceRecordId:1,targetRecordId:3},
    {sourceRecordId:4,targetRecordId:2},{sourceRecordId:5,targetRecordId:2},
    {sourceRecordId:6,targetRecordId:2},{sourceRecordId:7,targetRecordId:2},
    {sourceRecordId:8,targetRecordId:2}];
  const source={records:[
    {id:1,fields:{Parent:["R","Parents",2],Secret:"private"}},
    {id:4,fields:{Parent:["C"]}},{id:5,fields:{Parent:["E","secret"]}},
    {id:6,fields:{Parent:["R","Other",2]}},{id:8,fields:{Parent:["R","Parents",0]}}
  ]};
  const target={records:[{id:2,fields:{Children:["r","Children",[1,123456]]}},{id:3,fields:{Children:["r","Children",[]]}}]};
  const result=classifyReferencePairs(source,target,"Children","Parent",relation,pairs,8)!;
  assert.deepEqual(result.map(p=>[p.forward,p.reverse]),[
    ["member","member"],["not_member","not_member"],["censored","not_member"],
    ["error","not_member"],["unknown","not_member"],["not_returned","not_member"],["not_member","not_member"]
  ]);
  assert(!JSON.stringify(result).includes("123456"));
  assert(!JSON.stringify(result).includes("secret"));
  assert.deepEqual(referencePairRecordIds(pairs,8),{sourceIds:[1,4,5,6,7,8],targetIds:[2,3]});
  assert.throws(()=>referencePairRecordIds([pairs[0]!,pairs[0]!],8));
  assert.throws(()=>referencePairRecordIds(pairs,1));
  assert.equal(classifyReferencePairs({records:[...source.records,{id:99}]},target,"Children","Parent",relation,pairs,8),undefined);
  assert.equal(classifyReferencePairs(source,{records:[target.records[0],target.records[0]]},"Children","Parent",relation,pairs,8),undefined);
  assert.deepEqual(classifyReferencePairs(source,{records:[]},"Children","Parent",relation,[pairs[0]!],8),undefined);
  const missing=classifyReferencePairs({records:[source.records[0]]},{records:[]},"Children","Parent",relation,[pairs[0]!],8)!;
  assert.equal(missing[0]!.reverse,"not_returned");
});

test("populated reciprocal initialization requires complete visible rows and verifies native inverse membership",()=>{
  const source={records:[{id:1,fields:{Parent:["R","Parents",2]}},{id:2,fields:{Parent:["R","Parents",2]}},
    {id:3,fields:{Parent:["R","Parents",0]}}]};
  const target={records:[{id:1,fields:{Name:"A"}},{id:2,fields:{Name:"B"}}]};
  const before={source:readReferenceCreationRows(source,original,"Children",4),
    target:readReferenceCreationRows(target,original,"Parents",4)};
  const expected=expectedReverseMembership(before.source,before.target,"Parent","Ref","Parents");
  assert.deepEqual(expected,new Map([[1,new Set()],[2,new Set([1,2])]]));
  const afterSchema=structuredClone(original);
  afterSchema.tables[0]!.columns[0]!.fields.reverseCol=13;
  afterSchema.tables[1]!.columns.push({id:"Children",fields:{colRef:13,type:"RefList:Children",isFormula:false,formula:"",reverseCol:11}});
  const afterTarget={records:[{id:1,fields:{Name:"A",Children:["r","Children",[]]}},
    {id:2,fields:{Name:"B",Children:["r","Children",[2,1]]}}]};
  const after={source:readReferenceCreationRows(source,afterSchema,"Children",4),
    target:readReferenceCreationRows(afterTarget,afterSchema,"Parents",4)};
  assert.doesNotThrow(()=>verifyReferenceCreationRows(before,after,expected,"Children","Children"));
  for(const invalid of [{records:[...source.records,source.records[0]]},{records:[{id:1,fields:{}}]},
    {records:[{id:1,fields:{Parent:["C"]}}]},{records:[{id:1,fields:{Parent:["E","opaque"]}}]}])
    assert.throws(()=>readReferenceCreationRows(invalid,original,"Children",10));
  assert.throws(()=>readReferenceCreationRows(source,original,"Children",3));
  assert.throws(()=>expectedReverseMembership(new Map([[1,{Parent:["R","Parents",9]}]]),before.target,"Parent","Ref","Parents"));
  assert.throws(()=>expectedReverseMembership(new Map([[1,{Parent:["r","Parents",[2,2]]}]]),before.target,"Parent","RefList","Parents"));
  after.target.get(2)!.Children=["r","Children",[1]];
  assert.throws(()=>verifyReferenceCreationRows(before,after,expected,"Children","Children"));
  after.target.get(2)!.Children=["r","Children",[1,2]];
  after.target.get(2)!.Name="changed";
  assert.throws(()=>verifyReferenceCreationRows(before,after,expected,"Children","Children"));
});
