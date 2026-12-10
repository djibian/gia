type Fields = Record<string, unknown>;
export type VisibleColumn = {id:string;fields:Fields & {colRef:number}};
export type VisibleTable = {id:string;fields:Fields & {tableRef:number};columns:VisibleColumn[]};

function object(value:unknown):Fields|undefined {
  return value!==null&&typeof value==="object"&&!Array.isArray(value)?value as Fields:undefined;
}

function identity(value:unknown):value is number {
  return typeof value==="number"&&Number.isSafeInteger(value)&&value>0;
}

/** Validate the expanded visible inventory once, preserving native fields and
 * ordering. Names are unique per table for columns; refs are document-wide
 * within their own identity domain. Flat and hidden metadata are not this
 * projection and must retain their own visibility/completeness checks.
 * maxTables retains the caller's existing table-count budget. */
export function readVisibleSchema(response:unknown,maxTables=1000):VisibleTable[] {
  const tables=object(response)?.tables;
  if(!Array.isArray(tables)||tables.length>maxTables)
    throw Error("Native visible table inventory metadata unavailable or excessive.");
  const ids=new Set<string>(),tableRefs=new Set<number>(),columnRefs=new Set<number>();
  const result:VisibleTable[]=[];
  for(const raw of tables){
    const row=object(raw),fields=object(row?.fields),id=row?.id;
    const tableRef=fields?.tableRef;
    if(typeof id!=="string"||!id.trim()||ids.has(id)||!fields||!identity(tableRef)||
      tableRefs.has(tableRef)||!Array.isArray(row?.columns))
      throw Error("Native visible table inventory identity ambiguous.");
    ids.add(id);tableRefs.add(tableRef);
    const columns:VisibleColumn[]=[],columnIds=new Set<string>();
    for(const entry of row.columns){
      const col=object(entry),cf=object(col?.fields),cid=col?.id,colRef=cf?.colRef;
      if(typeof cid!=="string"||!cid.trim()||columnIds.has(cid)||!cf||!identity(colRef)||
        columnRefs.has(colRef)||columnRefs.size>=5000)
        throw Error("Native visible column inventory identity ambiguous or excessive.");
      columnRefs.add(colRef);columnIds.add(cid);
      columns.push({id:cid,fields:cf as VisibleColumn["fields"]});
    }
    result.push({id,fields:fields as VisibleTable["fields"],columns});
  }
  return result;
}

/** Bind an ordinary unpaired reference to its stable visible destination. */
export function ordinaryUnpairedReferenceTarget(tables:readonly VisibleTable[],column:VisibleColumn,targetId:string):VisibleTable {
  const target=tables.find(t=>t.id===targetId);
  if(!target||target.fields.summarySourceTable!==0||target.fields.onDemand!==false||
    (target.fields.locked!==undefined&&target.fields.locked!==false)||column.fields.reverseCol!==0)
    throw Error("Record reconciliation requires an ordinary visible unpaired reference destination.");
  return target;
}
