import { isDeepStrictEqual } from "node:util";
import { PUBLIC_FORMULA_COLUMN_ID } from "./columnFormulaReplacement.js";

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
