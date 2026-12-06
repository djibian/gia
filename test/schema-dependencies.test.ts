import assert from "node:assert/strict";
import test from "node:test";
import { inspectColumnDependencies, inspectRawRowStyleDependencies } from "../src/grist/schemaDependencies.js";

const col=(id:string,colRef:number,fields:Record<string,unknown>={})=>({id,fields:{
  colRef,type:"Text",isFormula:false,formula:"",visibleCol:0,reverseCol:0,summarySourceCol:0,...fields}});
const table=(id:string,tableRef:number,columns:ReturnType<typeof col>[],summarySourceTable=0)=>({
  id,fields:{tableRef,summarySourceTable,onDemand:false},columns});
const source=table("Items",1,[col("Name",10),col("Parent",11,{type:"Ref:Parents",reverseCol:21}),
  col("Trigger",12,{formula:"$Name",recalcWhen:0,recalcDeps:["L",10]})]);
const peer=table("Parents",2,[col("Children",21,{type:"RefList:Items",reverseCol:11,visibleCol:10})]);
const summary=table("Items_summary_Name",3,[col("Name",30,{summarySourceCol:10})],1);
const visible={tables:[source,peer,summary]};
const native={records:visible.tables.flatMap(t=>t.columns.map(c=>({id:c.fields.colRef,fields:{
  parentId:t.fields.tableRef,colId:c.id,summarySourceCol:c.fields.summarySourceCol
}})))};

test("incoming direct dependencies combine only public native evidence",()=>{
  const result=inspectColumnDependencies(visible,native,5000,"Items","Name");
  assert.deepEqual(result.referenceDisplay,{references:[{tableId:"Parents",columnId:"Children"}],incomplete:false,truncated:false});
  assert.deepEqual(result.triggerRecalculation,{references:[{tableId:"Items",columnId:"Trigger"}],incomplete:false,truncated:false});
  assert.deepEqual(result.summaryGrouping,{references:[{tableId:"Items_summary_Name"}],incomplete:false,truncated:false});
  assert.equal(result.completeDependencyGraph,false);
  assert.equal(result.mutationImpactQualified,false);
  assert.deepEqual(inspectColumnDependencies(visible,native,5000,"Items","Parent").reciprocalReference.references,
    [{tableId:"Parents",columnId:"Children"}]);
  assert.equal(JSON.stringify(result).includes("colRef"),false);
  assert.equal(JSON.stringify(result).includes("$Name"),false);
});
test("unavailable grouping and malformed trigger evidence do not erase independent references",()=>{
  const malformed=structuredClone(visible);
  Object.assign(malformed.tables[0]!.columns[2]!.fields,{recalcDeps:["L",999]});
  const result=inspectColumnDependencies(malformed,undefined,5000,"Items","Name");
  assert.equal(result.summaryGrouping.incomplete,true);
  assert.equal(result.triggerRecalculation.incomplete,true);
  assert.equal(result.referenceDisplay.references.length,1);
  assert.throws(()=>inspectColumnDependencies(visible,native,5000,"Items","gristHelper_Private"));
  assert.throws(()=>inspectColumnDependencies({tables:[source,source]},native,5000,"Items","Name"));
});
test("incoming display identities are bounded and private references remain unreported",()=>{
  const references=table("Many",4,Array.from({length:101},(_,i)=>col("Ref"+String(i).padStart(3,"0"),100+i,
    {type:"Ref:Items",visibleCol:10})).concat(col("gristHelper_Private",300,{type:"Ref:Items",visibleCol:10})));
  const result=inspectColumnDependencies({tables:[source,references]},undefined,5000,"Items","Name");
  assert.equal(result.referenceDisplay.references.length,100);
  assert.equal(result.referenceDisplay.truncated,true);
  assert.equal(result.referenceDisplay.incomplete,true);
  assert.equal(JSON.stringify(result).includes("gristHelper"),false);
});


test("one-sided and conflicting incoming reciprocal pointers mark only reciprocal evidence incomplete",()=>{
  const broken=structuredClone(visible);
  Object.assign(broken.tables[0]!.columns[1]!.fields,{reverseCol:0});
  const oneSided=inspectColumnDependencies(broken,native,5000,"Items","Parent");
  assert.deepEqual(oneSided.reciprocalReference,{references:[],incomplete:true,truncated:false});
  assert.equal(oneSided.referenceDisplay.incomplete,false);

  const conflict=structuredClone(visible);
  conflict.tables[1]!.columns.push(col("gristHelper_Claim",22,{type:"Ref:Items",reverseCol:11}));
  const conflicting=inspectColumnDependencies(conflict,native,5000,"Items","Parent");
  assert.deepEqual(conflicting.reciprocalReference,{references:[{tableId:"Parents",columnId:"Children"}],incomplete:true,truncated:false});
  assert.equal(JSON.stringify(conflicting).includes("gristHelper"),false);
});

test("contradictory display pointers do not erase verified incoming display identities",()=>{
  const mixed=structuredClone(visible);
  mixed.tables[1]!.columns.push(col("Contradictory",22,{type:"Ref:Parents",visibleCol:10}),
    col("UnknownType",23,{type:null,visibleCol:10}));
  const result=inspectColumnDependencies(mixed,native,5000,"Items","Name");
  assert.deepEqual(result.referenceDisplay,{references:[{tableId:"Parents",columnId:"Children"}],incomplete:true,truncated:false});
  assert.equal(result.triggerRecalculation.incomplete,false);
});

test("unsupported trigger policies and private dependency identities are incomplete",()=>{
  for (const fields of [{recalcWhen:1,recalcDeps:["L",10]},{recalcWhen:0,recalcDeps:["L",10,13]}]) {
    const mixed=structuredClone(visible);
    mixed.tables[0]!.columns.push(col("gristHelper_Private",13));
    Object.assign(mixed.tables[0]!.columns[2]!.fields,fields);
    mixed.tables[0]!.columns.push(col("KnownTrigger",14,{formula:"$Name",recalcWhen:0,recalcDeps:["L",10]}));
    const result=inspectColumnDependencies(mixed,native,5000,"Items","Name");
    assert.deepEqual(result.triggerRecalculation,{references:[{tableId:"Items",columnId:"KnownTrigger"}],incomplete:true,truncated:false});
    assert.equal(JSON.stringify(result).includes("gristHelper"),false);
  }
});


const attr=(role:string,id:string)=>["Attr",["Name",role],id];
const predicate=(text:string,parsed:unknown)=>JSON.stringify({dropdownCondition:{text,parsed:JSON.stringify(parsed)}});
const owner=(id:string,ref:number,widgetOptions:unknown)=>col(id,ref,{type:"Ref:Parents",widgetOptions});
const dropdownSchema=(...columns:ReturnType<typeof col>[])=>({tables:[
  table("Items",1,[col("Name",10),...columns]),table("Parents",2,[col("Name",20)])
]});
test("incoming common dropdown predicates distinguish owner and choice roles and redact literal values",()=>{
  const text='(choice.Name == $Name) and (not (choice.Name == "PRIVATE_LITERAL"))';
  const ast=["And",["Eq",attr("choice","Name"),attr("rec","Name")],
    ["Not",["Eq",attr("choice","Name"),["Const","PRIVATE_LITERAL"]]]];
  const schema=dropdownSchema(owner("Pick",11,predicate(text,ast)));
  for(const [tableId,role] of [["Items","rec"],["Parents","choice"]] as const){
    const result=inspectColumnDependencies(schema,undefined,5000,tableId,"Name").dropdownPredicate;
    assert.deepEqual(result,{basis:"persisted_ast",references:[{tableId:"Items",columnId:"Pick",role,textAstAgreement:"canonical_match"}],
      incomplete:false,truncated:false});
    assert.doesNotMatch(JSON.stringify(result),/PRIVATE_LITERAL|Attr|colRef/);
  }
});
test("incoming dropdown operands retain independent AST evidence on mismatch, opacity and missing options",()=>{
  const schema=dropdownSchema(
    owner("Mismatch",11,predicate('choice.Name == "PUBLIC"',["Eq",attr("choice","Name"),attr("rec","Name")])),
    owner("Opaque",12,predicate("unknown expression",["And",["Eq",attr("rec","Name"),["Const","PRIVATE"]],["Unsupported"]])),
    owner("Missing",13,JSON.stringify({dropdownCondition:{text:"choice.Name == $Name"}})),
    owner("Invalid",14,"not JSON"),
    owner("gristHelper_Private",15,predicate("choice.Name == $Name",["Eq",attr("choice","Name"),attr("rec","Name")])),
    owner("Unread",16,undefined)
  );
  const result=inspectColumnDependencies(schema,undefined,5000,"Items","Name").dropdownPredicate;
  assert.deepEqual(result.references,[
    {tableId:"Items",columnId:"Mismatch",role:"rec",textAstAgreement:"canonical_mismatch"},
    {tableId:"Items",columnId:"Opaque",role:"rec",textAstAgreement:"opaque"}
  ]);
  assert.equal(result.incomplete,true);
  assert.doesNotMatch(JSON.stringify(result),/PRIVATE|gristHelper|Unsupported/);
});
test("common dropdown reverse output is bounded and ignores known absent options",()=>{
  const schema=dropdownSchema(...Array.from({length:101},(_,i)=>owner("Pick"+String(i).padStart(3,"0"),100+i,
    predicate("choice.Name == $Name",["Eq",attr("choice","Name"),attr("rec","Name")]))),owner("Empty",300,""));
  const result=inspectColumnDependencies(schema,undefined,5000,"Items","Name").dropdownPredicate;
  assert.equal(result.references.length,100);
  assert.equal(result.truncated,true);
  assert.equal(result.incomplete,false);
});


test("incoming formula lexical hints resolve exact same-table and one-hop ordinary identities",()=>{
  const schema={tables:[
    table("Items",1,[col("Name",10),col("Parent",11,{type:"Ref:Parents"}),col("Peers",12,{type:"RefList:Parents"}),
      col("Direct",13,{isFormula:true,formula:'$Name + "$Parent.Name" # $Peers.Name'}),
      col("ReadParent",14,{isFormula:true,formula:"$Parent.Name"}),
      col("ReadPeers",15,{formula:"$Peers.Name"}),
      col("Deep",16,{isFormula:true,formula:"$Parent.Name.other"}),
      col("Called",17,{isFormula:true,formula:"$Parent.Name()"}),
      col("CaseMismatch",18,{isFormula:true,formula:"$name"}),
      col("gristHelper_Private",19,{isFormula:true,formula:"$Parent.Name"})]),
    table("Parents",2,[col("Name",20)]),
    table("Other",3,[col("Name",30),col("OtherFormula",31,{isFormula:true,formula:"$Name"})]),
    table("Items_summary_Name",4,[col("Group",40,{isFormula:true,formula:"$Name"})],1)
  ]};
  const read=(tableId:string,columnId:string)=>inspectColumnDependencies(schema,undefined,5000,tableId,columnId).formulaLexical;
  assert.deepEqual(read("Items","Name").references,[{tableId:"Items",columnId:"Direct",formulaKind:"calculated",role:"same_table"}]);
  const parent=read("Parents","Name");
  assert.deepEqual(parent.references,[
    {tableId:"Items",columnId:"ReadParent",formulaKind:"calculated",role:"one_hop",viaColumnId:"Parent"},
    {tableId:"Items",columnId:"ReadPeers",formulaKind:"trigger",role:"one_hop",viaColumnId:"Peers"}
  ]);
  assert.equal(parent.basis,"advisory_lexical");
  assert.equal(parent.completeNativeDependencies,false);
  assert.equal(parent.incomplete,true);
  assert.doesNotMatch(JSON.stringify(parent),/gristHelper|\$Parent|colRef/);
  assert.deepEqual(read("Other","Name").references,[{tableId:"Other",columnId:"OtherFormula",formulaKind:"calculated",role:"same_table"}]);
  assert(read("Items","Parent").references.some(x=>x.columnId==="Deep"&&x.role==="same_table"));
});
test("formula lexical observation bounds input and output and never proves native absence",()=>{
  const columns=[col("Name",10),col("Unread",11,{formula:undefined}),
    col("Oversize",12,{isFormula:true,formula:"$Name"+" ".repeat(4096)}),
    ...Array.from({length:101},(_,i)=>col("Ref"+String(i).padStart(3,"0"),100+i,{isFormula:true,formula:"$Name"}))];
  const result=inspectColumnDependencies({tables:[table("Items",1,columns)]},undefined,5000,"Items","Name").formulaLexical;
  assert.equal(result.references.length,100);
  assert.equal(result.incomplete,true);
  assert.equal(result.truncated,true);
  const budget=inspectColumnDependencies({tables:[table("Items",1,[col("Name",10),
    ...Array.from({length:250},(_,i)=>col("F"+String(i).padStart(3,"0"),100+i,{isFormula:true,formula:"x".repeat(4096)}))
  ])]},undefined,5000,"Items","Name").formulaLexical;
  assert.equal(budget.incomplete,true);
  assert.equal(budget.truncated,true);
  const empty=inspectColumnDependencies({tables:[table("Items",1,[col("Name",10),col("F",11,{isFormula:true,formula:"rec.Name"})])]},undefined,5000,"Items","Name").formulaLexical;
  assert.deepEqual(empty,{basis:"advisory_lexical",completeNativeDependencies:false,references:[],incomplete:false,truncated:false});
});


test("formula lexical scan retains positive evidence despite ambiguous table classification or tokenizer saturation",()=>{
  const text="$Name + "+Array.from({length:101},(_,i)=>"$Missing"+i).join(" + ");
  const unknown=table("Unknown",2,[col("Other",20,{isFormula:true,formula:"$Name"})]);
  const schema={tables:[table("Items",1,[col("Name",10),col("F",11,{isFormula:true,formula:text})]),
    {...unknown,fields:{...unknown.fields,summarySourceTable:undefined}}]};
  const result=inspectColumnDependencies(schema,undefined,5000,"Items","Name").formulaLexical;
  assert.deepEqual(result.references,[{tableId:"Items",columnId:"F",formulaKind:"calculated",role:"same_table"}]);
  assert.equal(result.incomplete,true);
  assert.equal(result.truncated,true);
  const classificationOnly=inspectColumnDependencies({tables:[
    table("Items",1,[col("Name",10)]),schema.tables[1]!
  ]},undefined,5000,"Items","Name").formulaLexical;
  assert.equal(classificationOnly.incomplete,true);
  assert.equal(classificationOnly.truncated,false);
});


test("per-formula scan cap alone marks truncation and retains independent lexical evidence",()=>{
  const read=(...columns:ReturnType<typeof col>[])=>inspectColumnDependencies({
    tables:[table("Items",1,[col("Name",10),...columns])]
  },undefined,5000,"Items","Name").formulaLexical;
  const oversized=col("Oversize",11,{isFormula:true,formula:"$Name"+" ".repeat(4096)});
  assert.deepEqual(read(oversized),{basis:"advisory_lexical",completeNativeDependencies:false,
    references:[],incomplete:true,truncated:true});
  assert.deepEqual(read(oversized,col("Valid",12,{isFormula:true,formula:"$Name"})),{
    basis:"advisory_lexical",completeNativeDependencies:false,
    references:[{tableId:"Items",columnId:"Valid",formulaKind:"calculated",role:"same_table"}],
    incomplete:true,truncated:true});
});


test("common column style lexical evidence reuses verified helper slots and public schema",()=>{
  const schema={tables:[
    table("Items",1,[col("Name",10),col("Parent",11,{type:"Ref:Parents"}),col("Styled",12)]),
    table("Parents",2,[col("Name",20)])
  ]};
  const rows=schema.tables.flatMap(t=>t.columns.map(c=>({id:c.fields.colRef,fields:{
    parentId:t.fields.tableRef,colId:c.id,type:c.fields.type,isFormula:false,formula:"",
    rules:c.id==="Styled"?["L",101,102,103]:null,
    widgetOptions:c.id==="Styled"?JSON.stringify({rulesOptions:[{fillColor:"#123456"},{unsupported:"PRIVATE"},{fontBold:true}]}):""
  }})));
  const helpers=[
    {id:101,fields:{parentId:1,colId:"gristHelper_ConditionalRule",type:"Any",isFormula:true,formula:"$Name != ''"}},
    {id:102,fields:{parentId:1,colId:"gristHelper_ConditionalRule2",type:"Any",isFormula:true,formula:"$Parent.Name != ''"}},
    {id:103,fields:{parentId:2,colId:"gristHelper_ConditionalRule3",type:"Any",isFormula:true,formula:"$Name"}}
  ];
  const native={records:[...rows,...helpers]};
  const read=(tableId:string,columnId:string,input:unknown=native,limit=5000)=>
    inspectColumnDependencies(schema,input,limit,tableId,columnId).columnStyleLexical;
  assert.deepEqual(read("Items","Name"),{basis:"advisory_lexical",completeNativeDependencies:false,
    references:[{tableId:"Items",columnId:"Styled",ruleIndex:0,role:"same_table"}],incomplete:true,truncated:false});
  assert.deepEqual(read("Parents","Name").references,[
    {tableId:"Items",columnId:"Styled",ruleIndex:1,role:"one_hop",viaColumnId:"Parent"}
  ]);
  assert.doesNotMatch(JSON.stringify(read("Parents","Name")),/gristHelper|PRIVATE|\$Parent|fillColor/);
  const saturated=read("Items","Name",native,native.records.length);
  assert.equal(saturated.incomplete,true);assert.equal(saturated.truncated,true);
  const duplicate={records:[...native.records,{...rows[2]!,id:999}]};
  assert.deepEqual(read("Items","Name",duplicate).references,[]);
  assert.equal(read("Items","Name",duplicate).incomplete,true);
  const missing=inspectColumnDependencies(schema,undefined,5000,"Items","Name");
  assert.equal(missing.columnStyleLexical.incomplete,true);
  assert.equal(missing.formulaLexical.completeNativeDependencies,false);
});


test("common style lexical formula size cap marks truncation without hiding independent slots",()=>{
  const schema={tables:[table("Items",1,[col("Name",10),col("Styled",11)])]};
  const owner=(refs:number[])=>({id:11,fields:{parentId:1,colId:"Styled",
    rules:["L",...refs],widgetOptions:JSON.stringify({rulesOptions:refs.map(()=>({fontBold:true}))})}});
  const helper=(id:number,formula:string,parentId=1)=>({id,fields:{parentId,
    colId:"gristHelper_ConditionalRule"+id,type:"Any",isFormula:true,formula}});
  const read=(refs:number[],...helpers:ReturnType<typeof helper>[])=>inspectColumnDependencies(schema,{
    records:[{id:10,fields:{parentId:1,colId:"Name",rules:null,widgetOptions:""}},owner(refs),...helpers]
  },5000,"Items","Name").columnStyleLexical;
  const oversized=helper(100,"$Name"+" ".repeat(4096));
  assert.deepEqual(read([100],oversized),{basis:"advisory_lexical",completeNativeDependencies:false,
    references:[],incomplete:true,truncated:true});
  assert.deepEqual(read([100,101],oversized,helper(101,"$Name")),{basis:"advisory_lexical",
    completeNativeDependencies:false,references:[{tableId:"Items",columnId:"Styled",ruleIndex:1,
      role:"same_table"}],incomplete:true,truncated:true});
  assert.deepEqual(read([100],helper(100,"$Name"+" ".repeat(4096),2)),{
    basis:"advisory_lexical",completeNativeDependencies:false,references:[],incomplete:true,truncated:false});
});


test("raw row style lexical observation uses unique native raw owner and row helper provenance",()=>{
  const visible={tables:[
    table("Items",1,[col("Name",10),col("Parent",11,{type:"Ref:Parents"})]),
    table("Parents",2,[col("Name",20)])
  ]};
  const tables={records:[
    {id:1,fields:{tableId:"Items",rawViewSectionRef:51}},
    {id:2,fields:{tableId:"Parents",rawViewSectionRef:52}}
  ]};
  const columns={records:[
    {id:101,fields:{parentId:1,colId:"gristHelper_RowConditionalRule",type:"Any",isFormula:true,formula:"$Name != ''"}},
    {id:102,fields:{parentId:1,colId:"gristHelper_RowConditionalRule2",type:"Any",isFormula:true,formula:"$Parent.Name != ''"}},
    {id:103,fields:{parentId:1,colId:"gristHelper_ConditionalRule",type:"Any",isFormula:true,formula:"$Name"}},
    {id:104,fields:{parentId:2,colId:"gristHelper_RowConditionalRule3",type:"Any",isFormula:true,formula:"$Name"}}
  ]};
  const sections={records:[
    {id:51,fields:{tableRef:1,parentId:0,rules:["L",101,102,103,104],options:JSON.stringify({rulesOptions:[{fontBold:true},{unknown:"PRIVATE"},{fontBold:true},{fontBold:true}]})}},
    {id:52,fields:{tableRef:2,parentId:0,rules:null,options:""}},
    {id:53,fields:{tableRef:1,parentId:9,rules:["L",101],options:JSON.stringify({rulesOptions:[{fontBold:true}]})}}
  ]};
  const read=(tableId:string,tableRows:unknown=tables,sectionRows:unknown=sections,limit=5000)=>
    inspectRawRowStyleDependencies(visible,tableRows,columns,sectionRows,limit,tableId,"Name");
  assert.deepEqual(read("Items"),{basis:"advisory_lexical",completeNativeDependencies:false,
    references:[{tableId:"Items",ruleIndex:0,role:"same_table"}],incomplete:true,truncated:false});
  assert.deepEqual(read("Parents").references,[{tableId:"Items",ruleIndex:1,role:"one_hop",viaColumnId:"Parent"}]);
  assert.doesNotMatch(JSON.stringify(read("Parents")),/PRIVATE|gristHelper|\$Parent|fontBold/);
  const wrong={records:[{id:1,fields:{tableId:"Items",rawViewSectionRef:53}},tables.records[1]!]};
  assert.deepEqual(read("Items",wrong).references,[]);
  assert.equal(read("Items",wrong).incomplete,true);
  const duplicate={records:[...tables.records,{id:3,fields:{tableId:"Other",rawViewSectionRef:51}}]};
  assert.deepEqual(read("Items",duplicate).references,[]);
  assert.equal(read("Items",duplicate).incomplete,true);
  const missing=inspectRawRowStyleDependencies(visible,undefined,columns,sections,5000,"Items","Name");
  assert.equal(missing.incomplete,true);
  assert.equal(read("Items",tables,sections,4).truncated,true);
  assert.equal(read("Items",tables,sections,4).incomplete,true);
});
