import assert from "node:assert/strict";
import test from "node:test";
import { inspectAppearanceColumn, readAppearanceColumnState, planAppearanceUpdate } from "../src/grist/appearanceOptions.js";
import { inspectFormatColumn, planFormatUpdate, readFormatColumnState } from "../src/grist/formatOptions.js";
import { inspectFieldPresentation, readFieldPresentation, readFieldOwnership, inspectFieldOwnership, planFieldOwnership } from "../src/grist/presentationOptions.js";

const snapshot=(type:string,options:unknown,isFormula=true)=>({columns:[{id:"Value",fields:{type,
  isFormula,formula:isFormula?"$Base":"",colRef:3,widgetOptions:JSON.stringify(options)}}]});

test("scalar format inspection exposes only supported fields and preserves independently intelligible values",()=>{
  assert.deepEqual(inspectFormatColumn(snapshot("Numeric",{numMode:"percent",decimals:2,maxDecimals:3,
    currency:"not a currency",opaque:{secret:"private"}}),"Value",10),
    {status:"protected",type:"Numeric",format:{numMode:"percent",decimals:2,maxDecimals:3},protectedKeys:["currency"]});
  assert.deepEqual(inspectFormatColumn(snapshot("Date",{dateFormat:"YYYY",isCustomDateFormat:true}),"Value",10),
    {status:"observed",type:"Date",format:{dateFormat:"YYYY"}});
  assert.deepEqual(inspectFormatColumn(snapshot("Text",{}),"Value",10),{status:"unsupported"});
  assert.deepEqual(inspectFormatColumn(snapshot("Date",{}),"Value",1),{status:"incomplete"});
});

test("numeric format patches preserve all unrelated metadata, validate precision and reconcile replay",()=>{
  const before=readFormatColumnState(snapshot("Numeric",{numMode:"currency",currency:"EUR",decimals:2,
    maxDecimals:3,formRequired:true,rulesOptions:[{fillColor:"#FF0000"}],opaque:{keep:true}}),"Value",10);
  const plan=planFormatUpdate(before,{numMode:"percent",currency:null,decimals:1,maxDecimals:1});
  assert.deepEqual(plan.options,{numMode:"percent",decimals:1,maxDecimals:1,formRequired:true,
    rulesOptions:[{fillColor:"#FF0000"}],opaque:{keep:true}});
  const after=readFormatColumnState(snapshot("Numeric",plan.options),"Value",10);
  assert.deepEqual(after.metadata,before.metadata);
  assert.equal(planFormatUpdate(after,{numMode:"percent",currency:null,decimals:1,maxDecimals:1}).changed,false);
  assert.throws(()=>planFormatUpdate(before,{decimals:4}),/fraction digit/);
  assert.throws(()=>planFormatUpdate(before,{maxDecimals:21}),/supported format/);
  assert.throws(()=>planFormatUpdate(before,{dateFormat:"YYYY"}),/supported format/);
  assert.throws(()=>readFormatColumnState(snapshot("Text",{}),"Value",10),/supported column/);
});

test("date and time patches set only their native pattern and configuration flag",()=>{
  const before=readFormatColumnState(snapshot("DateTime:Europe/Paris",{dateFormat:"YYYY-MM-DD",timeFormat:"h:mma",
    isCustomDateFormat:false,isCustomTimeFormat:true,alignment:"left"}),"Value",10);
  const plan=planFormatUpdate(before,{dateFormat:"YYYY",timeFormat:"HH:mm"});
  assert.deepEqual(plan.options,{dateFormat:"YYYY",timeFormat:"HH:mm",isCustomDateFormat:true,
    isCustomTimeFormat:false,alignment:"left"});
  const after=readFormatColumnState(snapshot("DateTime:Europe/Paris",plan.options),"Value",10);
  assert.equal(planFormatUpdate(after,{dateFormat:"YYYY",timeFormat:"HH:mm"}).changed,false);
  const date=readFormatColumnState(snapshot("Date",{dateFormat:"DD/MM/YYYY"}),"Value",10);
  assert.throws(()=>planFormatUpdate(date,{timeFormat:"HH:mm"}),/supported format/);
});

test("format local field scope inherits on read but refuses implicit activation",()=>{
  const col={parentId:1,colId:"Value",type:"Date",isFormula:false,formula:"",widgetOptions:'{"dateFormat":"YYYY"}'};
  const metadata=(raw:unknown)=>({tables:{records:[{id:1,fields:{tableId:"Items",rawViewSectionRef:10}}]},
    columns:{records:[{id:2,fields:col}]},sections:{records:[{id:11,fields:{tableRef:1,parentId:3}}]},
    fields:{records:[{id:12,fields:{parentId:11,colRef:2,widgetOptions:raw,rules:null}}]}});
  assert.deepEqual(inspectFieldPresentation(metadata(""),"Items","Value",11,20,inspectFormatColumn),
    {source:"column",status:"observed",type:"Date",format:{dateFormat:"YYYY"}});
  assert.throws(()=>readFieldPresentation(metadata(""),"Items","Value",11,20,readFormatColumnState),/separate/);
  const state=readFieldPresentation(metadata('{"dateFormat":"YYYY-MM-DD","opaque":true}'),"Items","Value",11,20,readFormatColumnState);
  assert.equal(state.fieldRef,12);
  assert.deepEqual(planFormatUpdate(state,{dateFormat:"DD/MM/YYYY"}).options,
    {dateFormat:"DD/MM/YYYY",isCustomDateFormat:false,opaque:true});
  assert.equal(col.widgetOptions,'{"dateFormat":"YYYY"}');
});


test("explicit field ownership copies common options, refuses hidden helper effects and confirms discard",()=>{
  const col={parentId:1,colId:"Value",type:"Numeric",isFormula:false,formula:"",
    widgetOptions:'{"numMode":"percent","opaque":true}',rules:null,displayCol:0,visibleCol:0};
  const metadata=(raw:string,extra:Record<string,unknown>={},column:Record<string,unknown>={})=>({
    tables:{records:[{id:1,fields:{tableId:"Items",rawViewSectionRef:10}}]},
    columns:{records:[{id:2,fields:{...col,...column}}]},
    sections:{records:[{id:11,fields:{tableRef:1,parentId:3,parentKey:"record"}}]},
    fields:{records:[{id:12,fields:{parentId:11,colRef:2,widgetOptions:raw,rules:null,displayCol:0,visibleCol:0,...extra}}]}});
  const read=(raw:string,extra:Record<string,unknown>={},column:Record<string,unknown>={})=>
    readFieldOwnership(metadata(raw,extra,column),"Items","Value",11,20);
  const before=read("");
  assert.deepEqual(inspectFieldOwnership(before),{source:"column",status:"observed",transitionSupported:true});
  assert.deepEqual(planFieldOwnership(before,{source:"field"}),{changed:true,widgetOptions:col.widgetOptions});
  const local=read('{"numMode":"decimal"}');
  assert.equal(planFieldOwnership(local,{source:"field"}).changed,false);
  assert.deepEqual(planFieldOwnership(local,{source:"column",confirmDiscardLocal:true}),{changed:true,widgetOptions:""});
  assert.equal(planFieldOwnership(before,{source:"column",confirmDiscardLocal:true}).changed,false);
  assert.throws(()=>planFieldOwnership(local,{source:"column"} as never),/confirm/);
  for(const protectedState of [read("",{displayCol:9}),read("",{rules:["L",9]}),
    read("",{widgetOptions:"not-json"}),read("",{},{rules:["L",8]}),
    read("",{},{type:"Ref:People"}),read("",{},{widgetOptions:'{"rulesOptions":[{}]}'})]){
    assert.equal(inspectFieldOwnership(protectedState).transitionSupported,false);
    assert.throws(()=>planFieldOwnership(protectedState,{source:"field"}),/protected/);
  }
  assert.equal(planFieldOwnership(read("",{},{widgetOptions:""}),{source:"field"}).widgetOptions,"{}");
});


test("verified inherited style detachment is explicit and preserves every other common option",()=>{
  const col={parentId:1,colId:"Value",type:"Numeric",isFormula:false,formula:"",
    widgetOptions:'{"numMode":"percent","opaque":true,"rulesOptions":[{"fontBold":true}]}',
    rules:["L",3],displayCol:0,visibleCol:0};
  const helper={parentId:1,colId:"gristHelper_ConditionalRule",type:"Any",isFormula:true,formula:"$Value > 0"};
  const metadata=(raw:string,rules:unknown=null,extra:Record<string,unknown>={})=>({
    tables:{records:[{id:1,fields:{tableId:"Items",rawViewSectionRef:10}}]},
    columns:{records:[{id:2,fields:col},{id:3,fields:{...helper,...extra}}]},
    sections:{records:[{id:11,fields:{tableRef:1,parentId:3,parentKey:"record"}}]},
    fields:{records:[{id:12,fields:{parentId:11,colRef:2,widgetOptions:raw,rules,displayCol:0,visibleCol:0}}]}});
  const read=(raw:string,rules:unknown=null,extra:Record<string,unknown>={})=>
    readFieldOwnership(metadata(raw,rules,extra),"Items","Value",11,20);
  const before=read("");
  assert.deepEqual(inspectFieldOwnership(before),{source:"column",status:"observed",transitionSupported:true,
    commonRuleCount:1,separationRequiresExcludeInheritedRules:true});
  assert.throws(()=>planFieldOwnership(before,{source:"field"}),/excluding inherited/);
  const plan=planFieldOwnership(before,{source:"field",confirmExcludeInheritedRules:true});
  assert.deepEqual(JSON.parse(plan.widgetOptions),{numMode:"percent",opaque:true});
  assert.equal(before.commonRuleSequence?.rules[0]?.formula,"$Value > 0");
  assert.deepEqual(col.rules,["L",3]);
  const local=read(plan.widgetOptions);
  assert.equal(planFieldOwnership(local,{source:"field",confirmExcludeInheritedRules:true}).changed,false);
  assert.deepEqual(planFieldOwnership(local,{source:"column",confirmDiscardLocal:true}),{changed:true,widgetOptions:""});
  assert.throws(()=>planFieldOwnership(read(plan.widgetOptions,["L",5]),{source:"column",confirmDiscardLocal:true}),/protected/);
  assert.throws(()=>planFieldOwnership(read("",null,{isFormula:false}),{source:"field",confirmExcludeInheritedRules:true}),/protected/);
});


test("base appearance is independently projected and patched without touching formats or conditional rules",()=>{
  const options={textColor:"#ABCDEF",fillColor:"private-invalid",fontBold:true,headerFontItalic:false,wrap:true,
    alignment:"left",numMode:"percent",rulesOptions:[{fontBold:true}],opaque:{keep:true}};
  assert.deepEqual(inspectAppearanceColumn(snapshot("Numeric",options),"Value",10),
    {status:"protected",type:"Numeric",appearance:{textColor:"#ABCDEF",fontBold:true,headerFontItalic:false,wrap:true,alignment:"left"},protectedKeys:["fillColor"]});
  const before=readAppearanceColumnState(snapshot("Numeric",options),"Value",10);
  const plan=planAppearanceUpdate(before,{fontBold:false,headerFillColor:"#123456",fillColor:null,alignment:"center"});
  assert.deepEqual(plan.options,{textColor:"#ABCDEF",fontBold:false,headerFontItalic:false,wrap:true,
    alignment:"center",numMode:"percent",rulesOptions:[{fontBold:true}],opaque:{keep:true},headerFillColor:"#123456"});
  assert.equal(planAppearanceUpdate(readAppearanceColumnState(snapshot("Numeric",plan.options),"Value",10),
    {fontBold:false,headerFillColor:"#123456",fillColor:null,alignment:"center"}).changed,false);
  assert.throws(()=>planAppearanceUpdate(before,{alignment:"justify"} as never),/supported/);
  assert.throws(()=>planAppearanceUpdate(before,{rulesOptions:[]} as never),/supported/);
  assert.deepEqual(inspectAppearanceColumn(snapshot("Attachments",{}),"Value",10),{status:"unsupported"});
});
