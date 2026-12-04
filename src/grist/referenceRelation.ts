import { isDeepStrictEqual } from "node:util";
import { PUBLIC_FORMULA_COLUMN_ID } from "./columnFormulaReplacement.js";
import { assertCalculationRecordIds, selectNativeRows } from "./nativeCalculation.js";

type Fields=Record<string,unknown>;
type Column={id:string;fields:Fields};
type Table={id:string;fields:Fields;columns:Column[]};
const publicId=PUBLIC_FORMULA_COLUMN_ID;
function object(value:unknown):Fields|undefined {
  return value!==null&&typeof value==="object"&&!Array.isArray(value)?value as Fields:undefined;
}
function ref(value:unknown):value is number {
  return typeof value==="number"&&Number.isSafeInteger(value)&&value>0;
}
function snapshot(response:unknown):Table[] {
  const tables=object(response)?.tables;
  if(!Array.isArray(tables)||tables.length>1000)throw Error("Native reference table inventory unavailable or excessive.");
  const ids=new Set<string>(),tableRefs=new Set<number>(),columnRefs=new Set<number>();
  const result:Table[]=[];
  for(const raw of tables){
    const row=object(raw),fields=object(row?.fields),id=row?.id;
    if(typeof id!=="string"||!id||ids.has(id)||!fields||!ref(fields.tableRef)||tableRefs.has(fields.tableRef)||!Array.isArray(row?.columns))
      throw Error("Native reference table inventory ambiguous.");
    ids.add(id);tableRefs.add(fields.tableRef);
    const columns:Column[]=[],columnIds=new Set<string>();
    for(const entry of row.columns){
      const col=object(entry),cf=object(col?.fields),cid=col?.id;
      if(typeof cid!=="string"||!cid||columnIds.has(cid)||!cf||!ref(cf.colRef)||columnRefs.has(cf.colRef)||columnRefs.size>=5000)
        throw Error("Native reference column inventory ambiguous or excessive.");
      columnRefs.add(cf.colRef);columnIds.add(cid);columns.push({id:cid,fields:cf});
    }
    result.push({id,fields,columns});
  }
  return result;
}
function ordinary(table:Table|undefined):table is Table {
  return !!table&&publicId.test(table.id)&&table.fields.summarySourceTable===0&&table.fields.onDemand===false&&
    (table.fields.locked===false||table.fields.locked===undefined);
}
function storedReference(col:Column|undefined,target:string):col is Column {
  return !!col&&publicId.test(col.id)&&col.fields.isFormula===false&&col.fields.formula===""&&
    (col.fields.type==="Ref:"+target||col.fields.type==="RefList:"+target);
}
export function readReferenceRelation(response:unknown,tableId:string,columnId:string) {
  const tables=snapshot(response);
  const source=tables.find(t=>t.id===tableId),col=source?.columns.find(c=>c.id===columnId);
  const targetId=typeof col?.fields.type==="string"?/^(?:Ref|RefList):(.+)$/.exec(col.fields.type)?.[1]:undefined;
  const target=tables.find(t=>t.id===targetId);
  if(!ordinary(source)||!ordinary(target)||source.id===target.id||!storedReference(col,target.id))
    return {status:"unsupported" as const};
  const sourceType=col.fields.type==="Ref:"+target.id?"Ref" as const:"RefList" as const;
  const reverse=col.fields.reverseCol;
  const base={targetTableId:target.id,sourceType};
  if(reverse===0)return {status:"unbound" as const,...base};
  if(!ref(reverse))return {status:"incomplete" as const};
  const peer=target.columns.find(c=>c.fields.colRef===reverse);
  if(!storedReference(peer,source.id)||peer.fields.reverseCol!==col.fields.colRef)
    return {status:"incomplete" as const};
  return {status:"paired" as const,...base,reverseColumnId:peer.id,
    reverseType:peer.fields.type==="Ref:"+source.id?"Ref" as const:"RefList" as const};
}
export function verifyCreatedReferenceRelation(before:unknown,after:unknown,tableId:string,columnId:string,targetTableId:string){
  const pair=readReferenceRelation(after,tableId,columnId);
  if(pair.status!=="paired"||pair.targetTableId!==targetTableId||pair.reverseType!=="RefList")
    throw Error("Native reciprocal reference postcondition not met.");
  const old=snapshot(before),next=snapshot(after);
  // AddVisibleColumn may add a hidden native display helper; expanded visible
  // schema must differ only by the new reverse column and source link.
  const source=next.find(t=>t.id===tableId)?.columns.find(c=>c.id===columnId);
  if(!source)throw Error("Native source column disappeared.");
  const restored=next.map(t=>({...t,columns:t.columns.filter(c=>!(t.id===targetTableId&&c.id===pair.reverseColumnId))
    .map(c=>t.id===tableId&&c.id===columnId?{...c,fields:{...c.fields,reverseCol:0}}:c)}));
  if(!isDeepStrictEqual(old,restored))throw Error("Native reciprocal reference changed untargeted visible schema.");
  return pair;
}
export const MAX_RECIPROCAL_EXISTING_ROWS=100;
type NativeRows=Map<number,Fields>;

/** Full, bounded visible row inventory; no limit-hit, guessed or censored cells. */
export function readReferenceCreationRows(response:unknown,schema:unknown,tableId:string,limit:number):NativeRows {
  const table=snapshot(schema).find(t=>t.id===tableId),rows=object(response)?.records;
  if(!ordinary(table)||!Array.isArray(rows)||rows.length>=limit||rows.length>MAX_RECIPROCAL_EXISTING_ROWS)
    throw Error("Complete bounded native reciprocal row inventory required.");
  const columns=table.columns.map(c=>c.id);
  if(columns.length>100||columns.some(id=>!publicId.test(id)))
    throw Error("Native reciprocal visible column inventory unsupported.");
  const result:NativeRows=new Map();
  for(const raw of rows){
    const row=object(raw),id=row?.id,fields=object(row?.fields);
    if(!ref(id)||result.has(id)||!fields||Object.keys(fields).length!==columns.length||
        columns.some(key=>!Object.hasOwn(fields,key)||
          (Array.isArray(fields[key])&&["C","E"].includes((fields[key] as unknown[])[0] as string))))
      throw Error("Native reciprocal row identity or visible cells incomplete.");
    result.set(id,fields);
  }
  return result;
}

function nativeReferenceIds(value:unknown,type:"Ref"|"RefList",targetTableId:string):number[]|undefined {
  if(!Array.isArray(value)||value.length!==3||value[1]!==targetTableId)return undefined;
  if(type==="Ref"&&value[0]==="R"&&(value[2]===0||ref(value[2])))return value[2]===0?[]:[value[2]];
  if(type==="RefList"&&value[0]==="r"&&Array.isArray(value[2])&&
      value[2].every(ref)&&new Set(value[2]).size===value[2].length)return value[2] as number[];
  return undefined;
}

/** Expected membership is only a comparison witness; Grist performs all initialization. */
export function expectedReverseMembership(source:NativeRows,target:NativeRows,columnId:string,
    type:"Ref"|"RefList",targetTableId:string) {
  const expected=new Map<number,Set<number>>([...target.keys()].map(id=>[id,new Set<number>()]));
  for(const [id,fields] of source){
    const ids=nativeReferenceIds(fields[columnId],type,targetTableId);
    if(!ids||ids.some(targetId=>!expected.has(targetId)))
      throw Error("Native reciprocal initialization requires valid non-dangling stored references.");
    for(const targetId of ids)expected.get(targetId)!.add(id);
  }
  return expected;
}

export function verifyReferenceCreationRows(before:{source:NativeRows;target:NativeRows},
    after:{source:NativeRows;target:NativeRows},expected:Map<number,Set<number>>,sourceTableId:string,reverseColumnId:string) {
  if(!isDeepStrictEqual(before.source,after.source)||after.target.size!==before.target.size)
    throw Error("Native reciprocal initialization changed preexisting visible rows.");
  for(const [id,fields] of after.target){
    const {[reverseColumnId]:value,...rest}=fields;
    const ids=nativeReferenceIds(value,"RefList",sourceTableId);
    if(!before.target.has(id)||!isDeepStrictEqual(before.target.get(id),rest)||
        !ids||!isDeepStrictEqual(expected.get(id),new Set(ids)))
      throw Error("Native reciprocal initialization membership or visible row preservation differs.");
  }
}

export function emptyNativeRows(response:unknown):boolean {
  const rows=object(response)?.records;
  return Array.isArray(rows)&&rows.length===0;
}


/** Only the native empty-document legacy ACL seed (or absent rows) is accepted.
 * A zero-row user-table read must not be mistaken for emptiness under policy.
 */
export function bootstrapPolicyUnrestricted(resources:unknown,rules:unknown,shares:unknown):boolean {
  const res=object(resources)?.records,rs=object(rules)?.records;
  if(!Array.isArray(res)||!Array.isArray(rs)||!emptyNativeRows(shares))return false;
  if(res.length===0&&rs.length===0)return true;
  if(res.length!==1||rs.length!==1)return false;
  const resource=object(res[0]),rule=object(rs[0]);
  const rf=object(resource?.fields),af=object(rule?.fields);
  return !!rf&&!!af&&resource?.id===1&&rule?.id===1&&rf.tableId===""&&rf.colIds===""&&
    af.resource===1&&af.permissions===63&&af.principals==="[1]"&&af.aclColumn===0&&
    af.aclFormula===""&&af.aclFormulaParsed===""&&af.permissionsText===""&&af.userAttributes===""&&af.memo===""&&
    (af.rulePos===null||af.rulePos===undefined);
}

export type ReferenceRowPair={sourceRecordId:number;targetRecordId:number};
type PairedRelation=Extract<ReturnType<typeof readReferenceRelation>,{status:"paired"}>;

export function referencePairRecordIds(pairs:readonly ReferenceRowPair[],limit:number){
  if(!Array.isArray(pairs)||pairs.length<1||pairs.length>8||
      pairs.some(pair=>!pair||!ref(pair.sourceRecordId)||!ref(pair.targetRecordId))||
      new Set(pairs.map(pair=>pair.sourceRecordId+":"+pair.targetRecordId)).size!==pairs.length)
    throw Error("Provide one to eight distinct positive record pairs.");
  const sourceIds=[...new Set(pairs.map(pair=>pair.sourceRecordId))];
  const targetIds=[...new Set(pairs.map(pair=>pair.targetRecordId))];
  assertCalculationRecordIds(sourceIds,limit);
  assertCalculationRecordIds(targetIds,limit);
  return {sourceIds,targetIds};
}

export function classifyNativeReferenceMembership(rows:Map<number,Fields|undefined>,recordId:number,columnId:string,
    type:"Ref"|"RefList",targetTableId:string,targetId:number){
  if(!rows.has(recordId))return "not_returned";
  const fields=rows.get(recordId);
  if(!fields||!Object.hasOwn(fields,columnId))return "unknown";
  const value=fields[columnId];
  if(!Array.isArray(value))return "unknown";
  if(value[0]==="C"&&value.length===1)return "censored";
  if(value[0]==="E")return "error";
  const ids=nativeReferenceIds(value,type,targetTableId);
  return ids===undefined?"unknown":ids.includes(targetId)?"member":"not_member";
}

/** Current-credential typed cells only; never return another relation or raw value. */
export function classifyReferencePairs(source:unknown,target:unknown,tableId:string,columnId:string,
    relation:PairedRelation,pairs:readonly ReferenceRowPair[],limit:number){
  const {sourceIds,targetIds}=referencePairRecordIds(pairs,limit);
  const a=selectNativeRows(source,sourceIds),b=selectNativeRows(target,targetIds);
  if(!a||!b)return undefined;
  return pairs.map(({sourceRecordId,targetRecordId})=>({sourceRecordId,targetRecordId,
    forward:classifyNativeReferenceMembership(a,sourceRecordId,columnId,relation.sourceType,relation.targetTableId,targetRecordId),
    reverse:classifyNativeReferenceMembership(b,targetRecordId,relation.reverseColumnId,relation.reverseType,tableId,sourceRecordId)}));
}
