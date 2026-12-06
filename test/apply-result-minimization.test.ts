import assert from "node:assert/strict";
import test from "node:test";

import type { AccessPolicy } from "../src/grist/accessPolicy.js";
import type { GristClient } from "../src/grist/client.js";
import { GristService, SchemaWriteVerificationError } from "../src/grist/service.js";

function harness() {
  const observed: unknown[] = [];
  let reads = 0;
  let tableReads = 0;
  const client = {
    queryRecords: async () => ({ records: ++tableReads <= 2
      ? [{ id: 8, fields: { tableId: "OldTable" } }] : [] }),
    listColumns: async () => ({
      columns: [
        { id: ++reads <= 2 ? "FullName" : "Name_2", fields: { colRef: 4 } },
        { id: "Name", fields: { colRef: 5 } }
      ]
    }),
    applyUserActions: async (documentId: string, actions: unknown) => {
      observed.push({ documentId, actions });
      return {
        actionNum: 481,
        retValues: ["Name_2"],
        stored: ["must-not-be-forwarded"]
      };
    }
  } as unknown as GristClient;
  const accessPolicy = {
    assertDocumentAllowed: async (documentId: string) => documentId
  } as unknown as AccessPolicy;

  return {
    grist: new GristService(client, accessPolicy, {
      maxReadRecords: 1000,
      maxWriteRecords: 100,
      writeBatchRecords: 20,
      maxSchemaItems: 100
    }),
    observed,
    readCount: () => reads
  };
}

test("rename_column returns the native resulting stable identifier", async () => {
  const { grist, observed, readCount } = harness();

  assert.deepEqual(
    await grist.renameColumn("doc-1", "People", "FullName", "Name"),
    {
      tableId: "People",
      oldColumnId: "FullName",
      newColumnId: "Name_2",
      renamed: true,
      persistedIdentityVerified: true
    }
  );
  assert.equal(readCount(), 3);
  assert.deepEqual(observed, [
    {
      documentId: "doc-1",
      actions: [["RenameColumn", "People", "FullName", "Name"]]
    }
  ]);
});

test("rename_column fails with no-retry verification semantics when native result identity is unusable", async () => {
  const observed: unknown[] = [];
  let reads = 0;
  const client = {
    listColumns: async () => {
      reads++;
      return { columns: [{ id: "FullName", fields: { colRef: 4 } }] };
    },
    applyUserActions: async (documentId: string, actions: unknown) => {
      observed.push({ documentId, actions });
      return { actionNum: 1, retValues: [null] };
    }
  } as unknown as GristClient;
  const accessPolicy = {
    assertDocumentAllowed: async (documentId: string) => documentId
  } as unknown as AccessPolicy;
  const grist = new GristService(client, accessPolicy, {
    maxReadRecords: 1000,
    maxWriteRecords: 100,
    writeBatchRecords: 20,
    maxSchemaItems: 100
  });

  await assert.rejects(
    () => grist.renameColumn("doc-1", "People", "FullName", "Name"),
    (error: unknown) => {
      assert(error instanceof SchemaWriteVerificationError);
      assert.equal(error.effectState, "APPLIED");
      assert.equal(error.operation, "rename_column");
      assert.match(error.message, /may already have succeeded.*do not retry/i);
      return true;
    }
  );
  assert.equal(reads, 2);
  assert.deepEqual(observed, [{
    documentId: "doc-1",
    actions: [["RenameColumn", "People", "FullName", "Name"]]
  }]);
});

test("delete_table returns verified identity absence without Grist action internals", async () => {
  const { grist, observed } = harness();

  const result = await grist.deleteTable("doc-1", "OldTable");
  assert.deepEqual(result, { tableId: "OldTable", deleted: true, persistedIdentityVerified: true });
  assert.equal(JSON.stringify(result).includes("actionNum"), false);
  assert.equal(JSON.stringify(result).includes("retValues"), false);
  assert.equal(JSON.stringify(result).includes("stored"), false);
  assert.deepEqual(observed, [
    {
      documentId: "doc-1",
      actions: [["RemoveTable", "OldTable"]]
    }
  ]);
});
