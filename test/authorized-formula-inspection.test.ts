import assert from "node:assert/strict";
import test from "node:test";
import type { AuditLogger } from "../src/audit/auditLogger.js";
import type { AuthorizationService } from "../src/auth/authorizationService.js";
import type { Principal } from "../src/auth/principal.js";
import { AuthorizedGristService } from "../src/grist/authorizedService.js";
import type { GristService } from "../src/grist/service.js";
import type { GristUiActionsAdapter } from "../src/grist/uiActionsAdapter.js";

function harness(owner = true, allowed = true, drift = false) {
  const calls: string[] = [];
  const principal: Principal = {id:"formula-test",transport:"mcp",
    grants:[{documentIds:["doc-1"],workspaceIds:[],capabilities:["doc:read"]}]};
  let reads = 0;
  const inner = {
    maxReadRecords:20,
    assertDocumentOwner:async()=>{calls.push("owner");if(!owner)throw new Error("owner required");},
    listColumns:async(id:string,table:string,options:unknown)=>{
      assert.equal(id,"doc-1");assert.equal(table,"Items");assert.deepEqual(options,{hidden:false});
      calls.push("columns");reads++;
      return {columns:[
        {id:"Total",fields:{colRef:1,type:"Numeric",isFormula:true,formula:drift&&reads>1?"2":"1"}},
        {id:"Other",fields:{colRef:2,type:"Text",isFormula:true,formula:"$Base"}},
        {id:"Base",fields:{colRef:3,type:"Text",isFormula:false,formula:""}}
      ]};
    },
    queryRecords:async(id:string,table:string,options:unknown)=>{
      assert.equal(id,"doc-1");assert.equal(table,"Items");
      assert.deepEqual(options,{filter:{id:[1,2]},limit:2,hidden:false,cellFormat:"typed"});
      calls.push("rows");return {records:[{id:1,fields:{Total:["E","private"],Other:"private",Base:"private-base"}}]};
    }
  } as unknown as GristService;
  const auth = {assertDocumentAllowed:async(_p:Principal,id:string,capability:string)=>{
    calls.push(capability);if(!allowed)throw new Error("grant denied");return id;
  }} as unknown as AuthorizationService;
  const audit = {nextRequestId:()=>"req",record:()=>undefined} as unknown as AuditLogger;
  return {calls,service:new AuthorizedGristService(inner,auth,audit,principal,{} as GristUiActionsAdapter)};
}

test("ordinary calculation inspection is Owner-gated, bounded and redacted", async()=>{
  const denied=harness(true,false);
  await assert.rejects(()=>denied.service.inspectColumnFormula("doc-1","Items","Total"),/grant denied/);
  assert.deepEqual(denied.calls,["doc:read"]);
  const editor=harness(false);
  await assert.rejects(()=>editor.service.inspectColumnFormula("doc-1","Items","Total"),/owner required/);
  assert.deepEqual(editor.calls,["doc:read","owner"]);
  const {service,calls}=harness();
  const actual=await service.inspectColumnFormula("doc-1","Items","Total",false,[1,2]);
  assert.deepEqual(actual,{documentId:"doc-1",tableId:"Items",columnId:"Total",status:"observed",
    formulaKind:"calculated",formula:"1",calculation:{channel:"native_rest_api",
      identity:"current_grist_credential",triggerEventQualified:false,recordIds:[1,2],status:"observed",
      rows:[{recordId:1,observation:"returned",results:["error"]},{recordId:2,observation:"not_returned"}]}});
  assert.deepEqual(calls,["doc:read","owner","columns","rows","columns"]);
  assert(!JSON.stringify(actual).includes("private"));
  const stale=harness(true,true,true);
  const result=await stale.service.inspectColumnFormula("doc-1","Items","Total",false,[1,2]);
  assert.equal((result as {calculation:{status:string}}).calculation.status,"unknown");
});

test("formula replacement detects stale metadata before any mutation",async()=>{
  let reads=0,writes=0;
  const principal:Principal={id:"formula-write",transport:"mcp",
    grants:[{documentIds:["doc-1"],workspaceIds:[],capabilities:["doc.schema:write"]}]};
  const inner={maxReadRecords:20,listColumns:async()=>{
    reads++;return {columns:[{id:"Total",fields:{colRef:reads===1?1:2,type:"Numeric",isFormula:true,formula:"1"}}]};
  },updateColumns:async()=>{writes++;}} as unknown as GristService;
  const auth={assertDocumentAllowed:async(_p:Principal,id:string,capability:string)=>{
    assert.equal(capability,"doc.schema:write");return id;
  }} as unknown as AuthorizationService;
  const audit={nextRequestId:()=>"req",record:()=>undefined} as unknown as AuditLogger;
  const service=new AuthorizedGristService(inner,auth,audit,principal,{} as GristUiActionsAdapter);
  await assert.rejects(()=>service.replaceColumnFormula("doc-1","Items","Total","2"),/changed before replacement/);
  reads=0;
  await assert.rejects(()=>service.replaceColumnFormula("doc-1","Items","Total","2",undefined,undefined,{preview:true}),/changed before replacement/);
  assert.equal(writes,0);
});


test("formula matrix shares Owner proof, schema and one native read, preserving classification order", async()=>{
  const {service,calls}=harness();
  const actual=await service.inspectColumnFormulas("doc-1","Items",["Other","Base","Total"],false,[1,2]);
  assert.deepEqual(actual,{documentId:"doc-1",tableId:"Items",columns:[
    {columnId:"Other",status:"observed",formulaKind:"calculated",formula:"$Base"},
    {columnId:"Base",status:"observed",formulaKind:"data",formula:""},
    {columnId:"Total",status:"observed",formulaKind:"calculated",formula:"1"}],
    calculation:{channel:"native_rest_api",identity:"current_grist_credential",
      triggerEventQualified:false,recordIds:[1,2],columnIds:["Other","Total"],status:"observed",
      rows:[{recordId:1,observation:"returned",results:["non_boolean","error"]},
        {recordId:2,observation:"not_returned"}]}});
  assert.deepEqual(calls,["doc:read","owner","columns","rows","columns"]);
  assert(!JSON.stringify(actual).includes("private"));
  const stale=harness(true,true,true);
  const result=await stale.service.inspectColumnFormulas("doc-1","Items",["Total","Other"],false,[1,2]);
  assert("calculation" in result);
  assert.equal(result.calculation.status,"unknown");
  const noFormula=harness();
  const unsupported=await noFormula.service.inspectColumnFormulas("doc-1","Items",["Base"],false,[1,2]);
  assert("calculation" in unsupported);
  assert.equal(unsupported.calculation.status,"unsupported");
  assert.deepEqual(unsupported.calculation.columnIds,[]);
  assert.deepEqual(noFormula.calls,["doc:read","owner","columns"]);
  const denied=harness(false);
  await assert.rejects(()=>denied.service.inspectColumnFormulas("doc-1","Items",["Other","Total"]),/owner required/);
  assert.deepEqual(denied.calls,["doc:read","owner"]);
  for (const ids of [[],["Total","Total"],["manualSort"],["Missing"],
    Array.from({length:9},(_,i)=>"C"+i)]) {
    const invalid=harness();
    await assert.rejects(()=>invalid.service.inspectColumnFormulas("doc-1","Items",ids,false,[1,2]));
    assert(!invalid.calls.includes("rows"));
  }
});


test("formula-set replacement makes one sparse schema write and verifies all selected and untouched fields",async()=>{
  const principal:Principal={id:"formula-write",transport:"mcp",
    grants:[{documentIds:["doc-1"],workspaceIds:[],capabilities:["doc.schema:write"]}]};
  const source={columns:[
    {id:"Total",fields:{colRef:1,type:"Numeric",isFormula:true,formula:"1"}},
    {id:"Other",fields:{colRef:2,type:"Text",isFormula:true,formula:"'a'"}},
    {id:"Untouched",fields:{colRef:3,type:"Text",isFormula:false,formula:"",label:"Keep"}}
  ]};
  let current=source,reads=0,allow=true;
  const writes:unknown[]=[];
  const inner={maxReadRecords:20,maxSchemaItems:8,listColumns:async()=>{reads++;return current;},
    updateColumns:async(_id:string,_table:string,patches:{id:string;fields:Record<string,unknown>}[])=>{
      writes.push(patches);
      current={columns:current.columns.map(c=>({...c,fields:{...c.fields,...patches.find(p=>p.id===c.id)?.fields}}))};
    }} as unknown as GristService;
  const auth={assertDocumentAllowed:async(_p:Principal,id:string,capability:string)=>{
    assert.equal(capability,"doc.schema:write");if(!allow)throw Error("grant denied");return id;
  }} as unknown as AuthorizationService;
  const audit={nextRequestId:()=>"req",record:()=>undefined} as unknown as AuditLogger;
  const service=new AuthorizedGristService(inner,auth,audit,principal,{} as GristUiActionsAdapter);
  const replacements=[{columnId:"Other",formula:"'a'"},{columnId:"Total",formula:"2"}];
  const preview={preview:true};
  const guarded=[{columnId:"Other",formula:"'a'",expected:{formula:"old"}},
    {columnId:"Total",formula:"2",expected:{formula:"wrong"}}];
  await assert.rejects(()=>service.replaceColumnFormulas("doc-1","Items",guarded,preview),/conflict/);
  await assert.rejects(()=>service.replaceColumnFormulas("doc-1","Items",guarded),/conflict/);
  await assert.rejects(()=>service.replaceColumnFormula("doc-1","Items","Total","2",undefined,undefined,
    {expected:{formula:"wrong"}}),/conflict/);
  assert.deepEqual(writes,[]);
  assert.deepEqual(current,source);
  reads=0;
  const planned={documentId:"doc-1",tableId:"Items",preview:true,columnIds:["Other","Total"],pendingColumnIds:["Total"]};
  assert.deepEqual(await service.replaceColumnFormulas("doc-1","Items",replacements,preview),planned);
  assert.deepEqual(await service.replaceColumnFormula("doc-1","Items","Total","2",undefined,undefined,preview),
    {...planned,columnIds:["Total"]});
  assert.equal(reads,4);
  assert.deepEqual(writes,[]);
  assert.deepEqual(current,source);
  reads=0;
  assert.deepEqual(await service.replaceColumnFormulas("doc-1","Items",replacements),
    {documentId:"doc-1",tableId:"Items",columnIds:["Other","Total"],updatedColumnIds:["Total"],
      changed:true,persistedFormulaVerified:true});
  assert.deepEqual(writes,[[{id:"Total",fields:{formula:"2"}}]]);
  assert.equal(reads,3);
  assert.deepEqual(await service.replaceColumnFormulas("doc-1","Items",replacements),
    {documentId:"doc-1",tableId:"Items",columnIds:["Other","Total"],updatedColumnIds:[],
      changed:false,persistedFormulaVerified:true});
  assert.deepEqual(await service.replaceColumnFormulas("doc-1","Items",replacements,preview),
    {...planned,pendingColumnIds:[]});
  await assert.rejects(()=>service.replaceColumnFormula("doc-1","Items","gristHelper_X","1",undefined,undefined,preview));
  await assert.rejects(()=>service.replaceColumnFormulas("doc-1","Items",
    [{columnId:"Total",formula:"3"},{columnId:"Untouched",formula:"1"}]));
  await assert.rejects(()=>service.replaceColumnFormulas("doc-1","Items",
    [{columnId:"Total",formula:"3"},{columnId:"gristHelper_X",formula:"1"}]));
  allow=false;
  await assert.rejects(()=>service.replaceColumnFormulas("doc-1","Items",replacements,preview),/grant denied/);
  await assert.rejects(()=>service.replaceColumnFormulas("doc-1","Items",replacements),/grant denied/);
  assert.equal(writes.length,1);
});

test("formula-set expectations share the eligible native observation and do not qualify data cells or errors",async()=>{
  const {service,calls}=harness();
  const expectations=[
    {recordId:1,columnId:"Other",expected:"private"},
    {recordId:1,columnId:"Base",expected:"private-base"},
    {recordId:1,columnId:"Total",expected:null},
    {recordId:2,columnId:"Other",expected:"private"}
  ];
  const result=await service.inspectColumnFormulas("doc-1","Items",["Other","Base","Total"],false,[1,2],expectations);
  assert("calculation" in result);
  assert.equal(result.calculation.status,"observed");
  assert("expectations" in result.calculation);
  assert.deepEqual(result.calculation.expectations,[
    {recordId:1,columnId:"Other",result:"match"},
    {recordId:1,columnId:"Base",result:"not_qualified"},
    {recordId:1,columnId:"Total",result:"not_qualified"},
    {recordId:2,columnId:"Other",result:"not_qualified"}
  ]);
  assert.deepEqual(calls,["doc:read","owner","columns","rows","columns"]);
  assert(!JSON.stringify(result).includes("private"));
  const stale=harness(true,true,true);
  const drifting=await stale.service.inspectColumnFormulas("doc-1","Items",["Other","Base","Total"],false,[1,2],expectations);
  assert("calculation" in drifting);
  assert.equal(drifting.calculation.status,"unknown");
  assert(!Object.hasOwn(drifting.calculation,"expectations"));
  const denied=harness(false);
  await assert.rejects(()=>denied.service.inspectColumnFormulas("doc-1","Items",["Other","Base","Total"],false,[1,2],expectations),/owner required/);
  assert.deepEqual(denied.calls,["doc:read","owner"]);
  const invalid=harness();
  await assert.rejects(()=>invalid.service.inspectColumnFormulas("doc-1","Items",["Other"],false,[1,2],expectations),/distinct supported expectations/);
  assert(!invalid.calls.includes("rows"));
});
