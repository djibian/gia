import assert from "node:assert/strict";
import test from "node:test";
import type { AuditLogger } from "../src/audit/auditLogger.js";
import type { AuthorizationService } from "../src/auth/authorizationService.js";
import type { Principal } from "../src/auth/principal.js";
import { AuthorizedGristService } from "../src/grist/authorizedService.js";
import type { GristService } from "../src/grist/service.js";
import type { GristUiActionsAdapter } from "../src/grist/uiActionsAdapter.js";
import { readReferenceRelation,verifyCreatedReferenceRelation,emptyNativeRows,bootstrapPolicyUnrestricted, classifyReferencePairs, referencePairRecordIds } from "../src/grist/referenceRelation.js";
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

function relationHarness(mode:"normal"|"drift"|"invalid_rows"|"denied"|"editor"="normal"){
  const calls:string[]=[];
  const fields=(colRef:number,type:string,reverseCol:number)=>({colRef,type,isFormula:false,formula:"",reverseCol});
  const schema={tables:[
    {id:"Children",fields:{...ordinary,tableRef:1},columns:[
      {id:"Parent",fields:fields(11,"Ref:Parents",21)},
      {id:"Backup",fields:fields(12,"RefList:Parents",22)},
      {id:"Other",fields:fields(13,"Ref:Parents",0)},
      {id:"Foreign",fields:fields(14,"Ref:Foreign",0)},
      {id:"Broken",fields:fields(15,"Ref:Parents",999)}]},
    {id:"Parents",fields:{...ordinary,tableRef:2},columns:[
      {id:"Children",fields:fields(21,"RefList:Children",11)},
      {id:"Backups",fields:fields(22,"Ref:Children",12)}]},
    {id:"Foreign",fields:{...ordinary,tableRef:3},columns:[{id:"Name",fields:fields(31,"Text",0)}]}
  ]};
  const principal:Principal={id:"relation-test",transport:"mcp",
    grants:[{documentIds:["doc"],workspaceIds:[],capabilities:["doc:read"]}]};
  const inner={
    maxReadRecords:20,
    assertDocumentOwner:async()=>{calls.push("owner");if(mode==="editor")throw Error("Owner required");},
    listTables:async(_id:string,options:unknown)=>{
      assert.deepEqual(options,{expandColumns:true});calls.push("schema");
      const next=structuredClone(schema);
      if(mode==="drift"&&calls.filter(c=>c==="schema").length>1)next.tables[0]!.columns[0]!.fields.reverseCol=0;
      return next;
    },
    queryRecords:async(_id:string,table:string,options:unknown)=>{
      calls.push(table);
      assert.deepEqual(options,{filter:{id:table==="Children"?[1,99]:[1,2]},limit:2,hidden:false,cellFormat:"typed"});
      if(table==="Children")return {records:[{id:1,fields:{Parent:["R","Parents",1],Backup:["r","Parents",[2]],Secret:"private"}},
        ...(mode==="invalid_rows"?[{id:123456,fields:{}}]:[])]};
      assert.equal(table,"Parents");
      return {records:[{id:1,fields:{Children:["r","Children",[1]],Backups:["R","Children",0]}},
        {id:2,fields:{Children:["r","Children",[]],Backups:["R","Children",1]}}]};
    }
  } as unknown as GristService;
  const auth={assertDocumentAllowed:async(_p:Principal,id:string,capability:string)=>{
    calls.push(capability);if(mode==="denied")throw Error("DENIED");return id;
  }} as unknown as AuthorizationService;
  const audit={nextRequestId:()=>"req",record:()=>undefined} as unknown as AuditLogger;
  return {calls,service:new AuthorizedGristService(inner,auth,audit,principal,{} as GristUiActionsAdapter)};
}
test("relation sets share exact legacy observations and a single read of each endpoint",async()=>{
  const columns=["Backup","Parent","Other","Broken","Missing"];
  const pairs=[{sourceRecordId:1,targetRecordId:1},{sourceRecordId:1,targetRecordId:2},{sourceRecordId:99,targetRecordId:1}];
  const h=relationHarness(),control=relationHarness();
  const grouped=await h.service.inspectReferenceRelationSet("doc","Children","Parents",columns,pairs) as {
    observations:Array<{status:string;qualification:{status:string;pairs?:unknown[]}}>
  };
  const observations=[];
  for(const column of columns){
    const {documentId,tableId,...observation}=await control.service.inspectReferenceRelation("doc","Children",column,pairs) as Record<string,unknown>;
    observations.push(observation);
  }
  assert.deepEqual(grouped,{documentId:"doc",tableId:"Children",targetTableId:"Parents",observations});
  assert.deepEqual(grouped.observations.map(o=>o.qualification.status),["observed","observed","unsupported","unsupported","unsupported"]);
  assert.deepEqual(h.calls,["doc:read","owner","schema","Children","Parents","schema"]);
  assert.doesNotMatch(JSON.stringify(grouped),/private|123456|colRef|reverseCol"/);
  const structural=relationHarness();
  await structural.service.inspectReferenceRelationSet("doc","Children","Parents",columns);
  assert.deepEqual(structural.calls,["doc:read","owner","schema"]);
  const unsupported=relationHarness();
  await unsupported.service.inspectReferenceRelationSet("doc","Children","Parents",["Other","Broken"],pairs);
  assert.deepEqual(unsupported.calls,["doc:read","owner","schema"]);
  for(const mode of ["drift","invalid_rows"] as const){
    const x=relationHarness(mode);
    const result=await x.service.inspectReferenceRelationSet("doc","Children","Parents",columns,pairs) as typeof grouped;
    assert.deepEqual(result.observations.map(o=>o.qualification.status),["unknown","unknown","unsupported","unsupported","unsupported"]);
    assert(result.observations.every(o=>!Object.hasOwn(o.qualification,"pairs")));
  }
});
test("relation sets reject conflicting destinations and keep the read/Owner boundary",async()=>{
  const pairs=[{sourceRecordId:1,targetRecordId:1}];
  const conflict=relationHarness();
  await assert.rejects(conflict.service.inspectReferenceRelationSet("doc","Children","Parents",["Parent","Foreign"],pairs),/conflicting destination/);
  assert.deepEqual(conflict.calls,["doc:read","owner","schema"]);
  for(const mode of ["denied","editor"] as const){
    const h=relationHarness(mode);
    await assert.rejects(h.service.inspectReferenceRelationSet("doc","Children","Parents",["Parent","Backup"],pairs),/DENIED|Owner/);
    assert.deepEqual(h.calls,mode==="denied"?["doc:read"]:["doc:read","owner"]);
  }
  for(const columns of [[],["Parent"],["Parent","Parent"],["Parent","gristHelper_Private"],Array(9).fill("Parent")]){
    const h=relationHarness();
    await assert.rejects(h.service.inspectReferenceRelationSet("doc","Children","Parents",columns,pairs),/public/);
    assert(!h.calls.includes("schema"));
  }
  for(const destination of ["Children","_grist_Tables"]){
    const h=relationHarness();
    await assert.rejects(h.service.inspectReferenceRelationSet("doc","Children",destination,["Parent","Backup"],pairs),/public/);
    assert.equal(h.calls.length,0);
  }
});
