import assert from "node:assert/strict";
import test from "node:test";
import { DocumentUiService } from "../src/grist/documentUi.js";
import { inspectUiColumnDependencies } from "../src/grist/uiColumnDependencies.js";

const column=(id:string,colRef:number,type:string)=>({id,fields:{colRef,type}});
const table=(id:string,tableRef:number,columns:ReturnType<typeof column>[])=>({
  id,fields:{tableRef,summarySourceTable:0,onDemand:false},columns
});
const visible={tables:[
  table("Items",1,[column("Shared",10,"Ref:Parents"),column("Label",11,"Text"),
    column("Value",12,"Numeric"),column("Day",13,"Date")]),
  table("Other",2,[column("Shared",20,"Ref:Parents"),column("Value",21,"Numeric")]),
  table("Parents",3,[column("Name",30,"Text")])
]};
const section=(id:number,tableRef:number,parentKey:string,fields:Record<string,unknown>={})=>({
  id,fields:{parentId:1,tableRef,parentKey,options:"{}",sortColRefs:"[]",
    linkSrcSectionRef:0,linkSrcColRef:0,linkTargetColRef:0,title:"PRIVATE_TITLE",...fields}
});
const field=(id:number,parentId:number,colRef:number,fields:Record<string,unknown>={})=>({
  id,fields:{parentId,colRef,parentPos:id,width:100,...fields}
});
const filter=(id:number,viewSectionRef:number,colRef:number)=>({
  id,fields:{viewSectionRef,colRef,filter:"PRIVATE_PREDICATE",pinned:true}
});
const metadata={
  pages:{records:[{id:1,fields:{viewRef:1,pagePos:1}}]},
  views:{records:[{id:1,fields:{name:"PRIVATE_PAGE"}}]},
  sections:{records:[
    section(101,1,"record",{sortColRefs:'[10,"bad",-11]'}),
    section(102,2,"record",{sortColRefs:"[20]",linkSrcSectionRef:101,linkSrcColRef:10,linkTargetColRef:20}),
    section(103,1,"chart",{chartType:"bar",options:'{"isXAxisUndefined":false}'}),
    section(104,1,"calendar",{options:JSON.stringify({customView:JSON.stringify({
      columnsMapping:{title:11,startDate:0,endDate:13}
    })})}),
    section(105,1,"custom",{options:JSON.stringify({customView:JSON.stringify({
      access:"read table",columnsMapping:{PRIVATE_MAPPING:[10,12]},widgetOptions:{secret:"PRIVATE_OPTIONS"}
    })})}),
    section(106,1,"form"),
    section(107,1,"record",{parentId:0}),
    section(108,1,"record",{linkSrcSectionRef:101})
  ]},
  fields:{records:[field(1,101,10,{width:"bad",parentPos:null}),field(2,102,20),
    field(3,103,11),field(4,103,12),field(5,106,10),field(6,107,10)]},
  filters:{records:[filter(1,101,10),filter(2,102,20)]}
};
const inspect=(tableId:string,columnId:string,input:Parameters<typeof inspectUiColumnDependencies>[3]=metadata,
  limit=5000)=>inspectUiColumnDependencies(new DocumentUiService(),"doc",visible,input,limit,tableId,columnId);
const widget=(widgetId:number,tableId="Items")=>({pageId:1,widgetId,tableId});

test("incoming UI usage preserves public persisted field/filter identity despite protected configuration",()=>{
  const result=inspect("Items","Shared");
  assert.deepEqual(result.widgetField,{references:[widget(101),widget(106)],incomplete:false,truncated:false});
  assert.deepEqual(result.widgetFilter,{references:[widget(101)],incomplete:false,truncated:false});
  assert.deepEqual(result.widgetSort,{references:[widget(101)],incomplete:true,truncated:false});
  assert.deepEqual(result.widgetSelectBy,{references:[{
    ...widget(102,"Other"),endpoint:"source",sourceWidgetId:101
  }],incomplete:false,truncated:false});
  assert.deepEqual(result.customWidgetMapping.references,[widget(105)]);
  assert.doesNotMatch(JSON.stringify(result),/PRIVATE_|colRef|filterId|fieldId/);
  const other=inspect("Other","Shared");
  assert.deepEqual(other.widgetField.references,[widget(102,"Other")]);
  assert.deepEqual(other.widgetSort.references,[widget(102,"Other")]);
  assert.deepEqual(other.widgetFilter.references,[widget(102,"Other")]);
  assert.deepEqual(other.widgetSelectBy.references,[{
    ...widget(102,"Other"),endpoint:"target",sourceWidgetId:101
  }]);
});

test("native role observations reuse supported chart roles and retain partial calendar identity",()=>{
  const label=inspect("Items","Label");
  assert.deepEqual(label.chartRole,{references:[{...widget(103),role:"x"}],incomplete:false,truncated:false});
  assert.deepEqual(label.calendarRole,{references:[{...widget(104),role:"title"}],incomplete:true,truncated:false});
  assert.deepEqual(inspect("Items","Day").calendarRole.references,[{...widget(104),role:"endDate"}]);
  const value=inspect("Items","Value");
  assert.deepEqual(value.chartRole.references,[{...widget(103),role:"series"}]);
  assert.deepEqual(value.customWidgetMapping.references,[widget(105)]);
  const malformed=structuredClone(metadata);
  Object.assign(malformed.sections.records[2]!.fields,{chartType:"unsupported"});
  const retained=inspect("Items","Value",malformed);
  assert.deepEqual(retained.widgetField.references,[widget(103)]);
  assert.deepEqual(retained.chartRole,{references:[],incomplete:true,truncated:false});
});

test("optional missing or saturated filter input does not erase field, sort or link evidence",()=>{
  const baseline=inspect("Items","Shared");
  for (const filters of [undefined,{records:Array.from({length:20},(_,i)=>filter(i+1,101,10))}]) {
    const result=inspect("Items","Shared",{...metadata,filters},20);
    assert.equal(result.widgetFilter.incomplete,true);
    assert.deepEqual(result.widgetField,baseline.widgetField);
    assert.deepEqual(result.widgetSort,baseline.widgetSort);
    assert.deepEqual(result.widgetSelectBy,baseline.widgetSelectBy);
  }
  const missingFields=inspect("Items","Shared",{...metadata,fields:undefined});
  assert.equal(missingFields.widgetField.incomplete,true);
  assert.equal(missingFields.chartRole.incomplete,true);
  assert.deepEqual(missingFields.widgetFilter,baseline.widgetFilter);
  assert.deepEqual(missingFields.widgetSelectBy,baseline.widgetSelectBy);
});

test("ambiguous link endpoint does not fabricate the opposite association or hide other domains",()=>{
  const broken=structuredClone(metadata);
  Object.assign(broken.sections.records[1]!.fields,{linkSrcSectionRef:999});
  const result=inspect("Other","Shared",broken);
  assert.deepEqual(result.widgetSelectBy,{references:[{
    ...widget(102,"Other"),endpoint:"target"
  }],incomplete:true,truncated:false});
  assert.equal(result.widgetField.incomplete,false);
  assert.equal(result.widgetFilter.incomplete,false);
  assert.deepEqual(inspect("Items","Shared",broken).widgetSelectBy.references,[]);
  Object.assign(broken.sections.records[1]!.fields,{linkSrcSectionRef:101,linkTargetColRef:10});
  const source=inspect("Items","Shared",broken);
  assert.deepEqual(source.widgetSelectBy,{references:[{
    ...widget(102,"Other"),endpoint:"source",sourceWidgetId:101
  }],incomplete:true,truncated:false});
});

test("malformed native sort never establishes a complete negative; duplicate metadata is not identity evidence",()=>{
  const broken=structuredClone(metadata);
  Object.assign(broken.sections.records[0]!.fields,{sortColRefs:42});
  assert.deepEqual(inspect("Items","Shared",broken).widgetSort,{references:[],incomplete:true,truncated:false});
  // An invalid cross-table native sort pointer is not a proven negative.
  Object.assign(broken.sections.records[0]!.fields,{sortColRefs:"[]"});
  Object.assign(broken.sections.records[1]!.fields,{sortColRefs:"[10]"});
  assert.deepEqual(inspect("Items","Shared",broken).widgetSort,{references:[],incomplete:true,truncated:false});
  broken.fields.records.push(field(1,106,10));
  const result=inspect("Items","Shared",broken);
  assert.deepEqual(result.widgetField,{references:[widget(106)],incomplete:true,truncated:false});
});

test("UI dependency output remains bounded without truncating unrelated domains",()=>{
  const many=Array.from({length:101},(_,i)=>section(200+i,1,"record"));
  const result=inspect("Items","Shared",{
    ...metadata,sections:{records:many},fields:{records:many.map((s,i)=>field(i+1,s.id,10))},
    filters:{records:[]}
  });
  assert.equal(result.widgetField.references.length,100);
  assert.equal(result.widgetField.truncated,true);
  assert.deepEqual(result.widgetFilter,{references:[],incomplete:false,truncated:false});
});


test("unassignable field parent cannot qualify roles from a complete-looking chart subset",()=>{
  const broken=structuredClone(metadata);
  broken.fields.records.push(field(7,103,10,{parentId:null,parentPos:0}));
  const result=inspect("Items","Label",broken);
  assert.deepEqual(result.chartRole,{references:[],incomplete:true,truncated:false});
  assert.deepEqual(result.widgetField,{references:[widget(103)],incomplete:true,truncated:false});
  assert.deepEqual(result.calendarRole,{references:[{...widget(104),role:"title"}],incomplete:true,truncated:false});
  const shared=inspect("Items","Shared",broken);
  const baseline=inspect("Items","Shared");
  assert.deepEqual(shared.widgetFilter,baseline.widgetFilter);
  assert.deepEqual(shared.widgetSort,baseline.widgetSort);
  assert.deepEqual(shared.widgetSelectBy,baseline.widgetSelectBy);
});


test("local dropdown dependencies distinguish inherited definitions, local owners and cross-table operands",()=>{
  const text="choice.Name == $Label";
  const parsed=JSON.stringify(["Eq",["Attr",["Name","choice"],"Name"],["Attr",["Name","rec"],"Label"]]);
  const options=JSON.stringify({dropdownCondition:{text,parsed},question:"PRIVATE_LOCAL"});
  const input={...metadata,fields:{records:[
    field(1,101,10,{widgetOptions:options}),
    field(2,106,10,{widgetOptions:""}),
    field(3,102,20,{widgetOptions:"{}"}),
    field(4,107,10,{widgetOptions:options})
  ]}};
  const result=inspect("Items","Label",input).fieldDropdownPredicate;
  assert.deepEqual(result,{basis:"persisted_ast",references:[{
    ...widget(101),columnId:"Shared",role:"rec",textAstAgreement:"canonical_match"
  }],incomplete:false,truncated:false});
  assert.deepEqual(inspect("Parents","Name",input).fieldDropdownPredicate.references,[{
    ...widget(101),columnId:"Shared",role:"choice",textAstAgreement:"canonical_match"
  }]);
  assert.deepEqual(inspect("Other","Shared",input).fieldDropdownPredicate.references,[]);
  assert.doesNotMatch(JSON.stringify(result),/PRIVATE_LOCAL|choice.Name|colRef/);
});

test("local dropdown ambiguity or absent metadata does not hide independently observed fields",()=>{
  const options=JSON.stringify({dropdownCondition:{text:'choice.Name == "PRIVATE_LITERAL"',
    parsed:JSON.stringify(["Eq",["Attr",["Name","choice"],"Name"],["Const","PRIVATE_LITERAL"]])}});
  const input={...metadata,fields:{records:[
    field(1,101,10,{widgetOptions:options}),
    field(2,101,10,{widgetOptions:""}),
    field(3,102,20,{widgetOptions:options}),
    field(4,106,10,{widgetOptions:undefined})
  ]}};
  const result=inspect("Parents","Name",input);
  assert.deepEqual(result.fieldDropdownPredicate,{basis:"persisted_ast",references:[{
    ...widget(102,"Other"),columnId:"Shared",role:"choice",textAstAgreement:"canonical_match"
  }],incomplete:true,truncated:false});
  assert.doesNotMatch(JSON.stringify(result.fieldDropdownPredicate),/PRIVATE_LITERAL/);
  const missing=inspect("Items","Shared",{...metadata,fields:undefined});
  assert.equal(missing.fieldDropdownPredicate.incomplete,true);
  assert.deepEqual(missing.widgetFilter,inspect("Items","Shared").widgetFilter);
});


test("local conditional style lexical evidence shares field ownership and excludes inherited/raw owners",()=>{
  const nativeColumns={records:[
    ...visible.tables.flatMap(t=>t.columns.map(c=>({id:c.fields.colRef,fields:{parentId:t.fields.tableRef,colId:c.id,type:c.fields.type}}))),
    {id:201,fields:{parentId:1,colId:"gristHelper_ConditionalRule",type:"Any",isFormula:true,formula:"$Label != 'PRIVATE_LITERAL'"}},
    {id:202,fields:{parentId:1,colId:"gristHelper_ConditionalRule2",type:"Any",isFormula:true,formula:"$Shared.Name != ''"}},
    {id:203,fields:{parentId:2,colId:"gristHelper_ConditionalRule3",type:"Any",isFormula:true,formula:"$Value"}},
    {id:204,fields:{parentId:1,colId:"gristHelper_RowConditionalRule",type:"Any",isFormula:true,formula:"$Label"}}
  ]};
  const options=JSON.stringify({rulesOptions:[{fontBold:true},{unknown:"PRIVATE"},{fontBold:true},{fontBold:true}]});
  const fields={records:[
    field(1,101,10,{widgetOptions:options,rules:["L",201,202,203,204]}),
    field(2,106,10,{widgetOptions:"",rules:null}),
    field(3,107,10,{widgetOptions:options,rules:["L",201]}),
    field(4,102,20,{widgetOptions:"{}",rules:null})
  ]};
  const input={...metadata,fields,nativeColumns};
  const read=(tableId:string,columnId:string)=>inspect(tableId,columnId,input).fieldStyleLexical;
  assert.deepEqual(read("Items","Label"),{basis:"advisory_lexical",completeNativeDependencies:false,
    references:[{...widget(101),columnId:"Shared",ruleIndex:0,role:"same_table"}],incomplete:true,truncated:false});
  assert.deepEqual(read("Parents","Name").references,[
    {...widget(101),columnId:"Shared",ruleIndex:1,role:"one_hop",viaColumnId:"Shared"}
  ]);
  assert.doesNotMatch(JSON.stringify(read("Parents","Name")),/gristHelper|PRIVATE|\$Shared|fontBold|colRef/);
  const duplicate={...input,fields:{records:[...fields.records,field(5,101,10,{widgetOptions:"",rules:null})]}};
  assert.deepEqual(inspect("Items","Label",duplicate).fieldStyleLexical.references,[]);
  assert.equal(inspect("Items","Label",duplicate).fieldStyleLexical.incomplete,true);
  const malformed={...input,fields:{records:[...fields.records,field(1,106,10)]}};
  assert.deepEqual(inspect("Items","Label",malformed).fieldStyleLexical.references,[]);
  assert.equal(inspect("Items","Label",malformed).fieldStyleLexical.incomplete,true);
  // A distinct record envelope with an unresolved endpoint can compete
  // with an otherwise valid field; duplicate-ID rejection alone is insufficient.
  for(const endpoint of [{parentId:null},{colRef:null},{parentId:undefined},{colRef:undefined}]) {
    const unresolved={...input,fields:{records:[...fields.records,field(5,101,10,endpoint)]}};
    const observed=inspect("Items","Label",unresolved);
    assert.deepEqual(observed.fieldStyleLexical.references,[]);
    assert.equal(observed.fieldStyleLexical.incomplete,true);
    assert.equal(observed.fieldStyleLexical.truncated,false);
    const baseline=inspect("Items","Label",input);
    assert.deepEqual(observed.widgetFilter,baseline.widgetFilter);
    assert.deepEqual(observed.widgetSort,baseline.widgetSort);
    assert.deepEqual(observed.widgetSelectBy,baseline.widgetSelectBy);
    assert.deepEqual(inspect("Parents","Name",unresolved).fieldStyleLexical.references,[]);
  }
  // An unrelated, fully identified but invalid field tuple cannot compete
  // for the verified owner. Keep its lexical evidence, including opaque style neighbors.
  const unrelated={...input,fields:{records:[...fields.records,field(5,102,10,{widgetOptions:"{}",rules:null})]}};
  assert.deepEqual(inspect("Items","Label",unrelated).fieldStyleLexical.references,read("Items","Label").references);
  assert.equal(inspect("Items","Label",unrelated).fieldStyleLexical.incomplete,true);
  const missing=inspect("Items","Label",{...input,nativeColumns:undefined});
  assert.equal(missing.fieldStyleLexical.incomplete,true);
  assert.deepEqual(missing.widgetFilter,inspect("Items","Label",input).widgetFilter);
  const inherited={...input,fields:{records:[field(1,101,10,{widgetOptions:null,rules:["L",201]})]}};
  assert.deepEqual(inspect("Items","Label",inherited).fieldStyleLexical.references,[]);
  assert.equal(inspect("Items","Label",inherited).fieldStyleLexical.incomplete,true);
  const saturated=inspect("Items","Label",input,nativeColumns.records.length);
  assert.equal(saturated.fieldStyleLexical.incomplete,true);
  assert.equal(saturated.fieldStyleLexical.truncated,true);
});


test("local reference display observes independent visible column pointers without inherited duplication",()=>{
  const input={...metadata,fields:{records:[
    field(1,101,10,{widgetOptions:"{}",visibleCol:30,displayCol:999}),
    field(2,106,10,{widgetOptions:"",visibleCol:30}),
    field(3,102,20,{widgetOptions:null,visibleCol:30}),
    field(4,107,10,{widgetOptions:"{}",visibleCol:30})
  ]}};
  const observed=inspect("Parents","Name",input);
  assert.deepEqual(observed.fieldReferenceDisplay,{references:[{...widget(101),columnId:"Shared"}],
    incomplete:false,truncated:false});
  assert.deepEqual(inspect("Items","Shared",input).fieldReferenceDisplay.references,[]);
  assert.doesNotMatch(JSON.stringify(observed.fieldReferenceDisplay),/visibleCol|displayCol|999|colRef/);
});

test("local display rejects ambiguous owners and wrong-table pointers independently",()=>{
  const input={...metadata,fields:{records:[
    field(1,101,10,{widgetOptions:"{}",visibleCol:30}),
    field(2,101,10,{widgetOptions:"",visibleCol:0}),
    field(3,102,20,{widgetOptions:"{}",visibleCol:30}),
    field(4,106,10,{widgetOptions:"{}",visibleCol:11})
  ]}};
  assert.deepEqual(inspect("Parents","Name",input).fieldReferenceDisplay,{
    references:[{...widget(102,"Other"),columnId:"Shared"}],incomplete:true,truncated:false});
  assert.deepEqual(inspect("Items","Label",input).fieldReferenceDisplay,{
    references:[],incomplete:true,truncated:false});
  const unknown={...metadata,fields:{records:[field(1,101,10,{visibleCol:30})]}};
  assert.deepEqual(inspect("Parents","Name",unknown).fieldReferenceDisplay,{
    references:[],incomplete:true,truncated:false});
  const unassignable={...input,fields:{records:[...input.fields.records,field(5,101,10,{parentId:null})]}};
  assert.deepEqual(inspect("Parents","Name",unassignable).fieldReferenceDisplay,{
    references:[],incomplete:true,truncated:false});
  const saturated={...metadata,fields:{records:Array.from({length:20},(_,i)=>field(i+1,101,10,{
    widgetOptions:"{}",visibleCol:30}))}};
  const bounded=inspect("Parents","Name",saturated,20);
  assert.deepEqual(bounded.fieldReferenceDisplay,{references:[],incomplete:true,truncated:true});
  assert.deepEqual(bounded.widgetFilter,inspect("Parents","Name").widgetFilter);
});
