import { readVisibleSchema } from "./visibleSchema.js";

export function tableColumnMaps(
  widget: { tableRef: number; tableId?: string | undefined },
  tableResponse: unknown
): { byRef: Map<number, string>; byId: Map<string, number>; fieldsById: Map<string, Record<string,unknown>> } | null {
  try {
    // The existing widget projection has a document-wide column budget but
    // no separate table-count limit. Preserve that boundary.
    const table=readVisibleSchema(tableResponse,Infinity).find(t=>t.fields.tableRef===widget.tableRef);
    if(!table||(widget.tableId!==undefined&&table.id!==widget.tableId))return null;
    return {
      byRef:new Map(table.columns.map(c=>[c.fields.colRef,c.id])),
      byId:new Map(table.columns.map(c=>[c.id,c.fields.colRef])),
      fieldsById:new Map(table.columns.map(c=>[c.id,c.fields]))
    };
  } catch { return null; }
}
