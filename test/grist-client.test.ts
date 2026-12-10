import assert from "node:assert/strict";
import test from "node:test";

import {
  GristClient,
  GristTransportError,
  type NewGristRecord,
  type UpdateGristRecord
} from "../src/grist/client.js";

type CapturedRequest = {
  url: string;
  init: RequestInit;
};

function mockFetch(
  responseBody: unknown,
  status = 200
): { requests: CapturedRequest[]; restore: () => void } {
  const original = globalThis.fetch;
  const requests: CapturedRequest[] = [];

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    requests.push({
      url: input instanceof Request ? input.url : String(input),
      init: init ?? {}
    });

    const body = responseBody === null ? null : JSON.stringify(responseBody);
    return new Response(body, {
      status,
      headers: body === null ? undefined : { "Content-Type": "application/json" }
    });
  }) as typeof fetch;

  return {
    requests,
    restore: () => {
      globalThis.fetch = original;
    }
  };
}

function client(): GristClient {
  return new GristClient({
    baseUrl: "https://grist.example.org",
    apiKey: "test-secret-never-sent"
  });
}

test("lists orgs and workspaces for discovery", async () => {
  const mock = mockFetch([]);
  try {
    await client().listOrgs();
    await client().listWorkspaces(42);
    assert.equal(mock.requests[0]?.url, "https://grist.example.org/api/orgs");
    assert.equal(
      mock.requests[1]?.url,
      "https://grist.example.org/api/orgs/42/workspaces"
    );
  } finally {
    mock.restore();
  }
});

test("listTables builds the expected Grist REST URL", async () => {
  const mock = mockFetch({ tables: [] });
  try {
    await client().listTables("doc123", { expandColumns: true });
    assert.equal(
      mock.requests[0]?.url,
      "https://grist.example.org/api/docs/doc123/tables?expand=column"
    );
    assert.equal(
      new Headers(mock.requests[0]?.init.headers).get("Authorization"),
      "Bearer test-secret-never-sent"
    );
  } finally {
    mock.restore();
  }
});

test("listTables accepts a DINUM-style Grist document URL", async () => {
  const mock = mockFetch({ tables: [] });
  try {
    await client().listTables(
      "https://grist.example.org/o/docs/aGUygEv64sRs/Test-ChatGPT-MCP"
    );
    assert.equal(
      mock.requests[0]?.url,
      "https://grist.example.org/api/docs/aGUygEv64sRs/tables"
    );
  } finally {
    mock.restore();
  }
});

test("document URLs from another origin are rejected before fetch", async () => {
  const mock = mockFetch({ tables: [] });
  try {
    await assert.rejects(
      () => client().listTables("https://attacker.example/doc/aGUygEv64sRs/Test"),
      /same origin/
    );
    assert.equal(mock.requests.length, 0);
  } finally {
    mock.restore();
  }
});

test("queryRecords forwards filter, sort, limit and format options", async () => {
  const mock = mockFetch({ records: [] });
  try {
    await client().queryRecords("doc123", "MCP_Test", {
      filter: { Statut: ["Initial"] },
      sort: "Nom,-Nombre",
      limit: 1000,
      hidden: true,
      cellFormat: "typed"
    });

    const url = new URL(mock.requests[0]!.url);
    assert.equal(url.pathname, "/api/docs/doc123/tables/MCP_Test/records");
    assert.equal(url.searchParams.get("limit"), "1000");
    assert.equal(url.searchParams.get("sort"), "Nom,-Nombre");
    assert.equal(url.searchParams.get("hidden"), "true");
    assert.equal(url.searchParams.get("cellFormat"), "typed");
    assert.deepEqual(JSON.parse(url.searchParams.get("filter") ?? "{}"), {
      Statut: ["Initial"]
    });
  } finally {
    mock.restore();
  }
});

test("createRecords uses POST with Grist record payload", async () => {
  const mock = mockFetch({ records: [{ id: 3 }] });
  try {
    const records: NewGristRecord[] = [
      { fields: { Nom: "Gamma", Nombre: 3 } }
    ];
    await client().createRecords("doc123", "MCP_Test", records);

    assert.equal(mock.requests[0]?.init.method, "POST");
    assert.deepEqual(JSON.parse(String(mock.requests[0]?.init.body)), { records });
  } finally {
    mock.restore();
  }
});

test("updateRecords accepts an empty successful Grist response", async () => {
  const mock = mockFetch(null, 200);
  try {
    const records: UpdateGristRecord[] = [
      { id: 3, fields: { Nombre: 30, Statut: "Modifié par MCP" } }
    ];
    const result = await client().updateRecords("doc123", "MCP_Test", records);

    assert.equal(result, null);
    assert.equal(mock.requests[0]?.init.method, "PATCH");
    assert.deepEqual(JSON.parse(String(mock.requests[0]?.init.body)), { records });
  } finally {
    mock.restore();
  }
});

test("deleteRecords uses Grist records/delete with a raw ID array", async () => {
  const mock = mockFetch(null, 200);
  try {
    await client().deleteRecords("doc123", "MCP_Test", [4, 7]);
    assert.equal(
      mock.requests[0]?.url,
      "https://grist.example.org/api/docs/doc123/tables/MCP_Test/records/delete"
    );
    assert.equal(mock.requests[0]?.init.method, "POST");
    assert.deepEqual(JSON.parse(String(mock.requests[0]?.init.body)), [4, 7]);
  } finally {
    mock.restore();
  }
});

test("table schema methods use the official tables endpoint", async () => {
  const mock = mockFetch({ tables: [] });
  try {
    await client().createTables("doc123", [
      { id: "People", columns: [{ id: "Name", fields: { type: "Text" } }] }
    ]);
    await client().updateTables("doc123", [
      { id: "People", fields: { tableId: "Persons" } }
    ]);

    assert.equal(mock.requests[0]?.init.method, "POST");
    assert.equal(mock.requests[1]?.init.method, "PATCH");
    assert.equal(
      mock.requests[0]?.url,
      "https://grist.example.org/api/docs/doc123/tables"
    );
    assert.equal(mock.requests[1]?.url, mock.requests[0]?.url);
  } finally {
    mock.restore();
  }
});

test("column schema methods use the expected Grist REST contracts", async () => {
  const mock = mockFetch({ columns: [] });
  try {
    await client().listColumns("doc123", "People", { hidden: true });
    await client().createColumns("doc123", "People", [
      { id: "Age", fields: { type: "Int" } }
    ]);
    await client().updateColumns("doc123", "People", [
      { id: "Age", fields: { label: "Âge" } }
    ]);
    await client().deleteColumn("doc123", "People", "Age");

    const base = "https://grist.example.org/api/docs/doc123/tables/People/columns";
    assert.equal(mock.requests[0]?.url, `${base}?hidden=true`);
    assert.equal(mock.requests[1]?.url, base);
    assert.equal(mock.requests[1]?.init.method, "POST");
    assert.equal(mock.requests[2]?.url, base);
    assert.equal(mock.requests[2]?.init.method, "PATCH");
    assert.equal(mock.requests[3]?.url, `${base}/Age`);
    assert.equal(mock.requests[3]?.init.method, "DELETE");
  } finally {
    mock.restore();
  }
});

test("applyUserActions posts only the action array supplied by the service", async () => {
  const mock = mockFetch({ actionNum: 1 });
  try {
    const actions = [["RenameColumn", "People", "Name", "FullName"]];
    await client().applyUserActions("doc123", actions);
    assert.equal(
      mock.requests[0]?.url,
      "https://grist.example.org/api/docs/doc123/apply"
    );
    assert.equal(mock.requests[0]?.init.method, "POST");
    assert.deepEqual(JSON.parse(String(mock.requests[0]?.init.body)), actions);
  } finally {
    mock.restore();
  }
});


test("document bootstrap uses native empty-create and fixed template-copy contracts", async () => {
  const original = globalThis.fetch;
  const requests: CapturedRequest[] = [];
  const responses: unknown[] = [{ data: "new-empty" }, "new-template", "new-full"];

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    requests.push({
      url: input instanceof Request ? input.url : String(input),
      init: init ?? {}
    });
    return new Response(JSON.stringify(responses.shift()), {
      status: 200,
      headers: { "Content-Type": "application/json" }
    });
  }) as typeof fetch;

  try {
    const grist = client();
    assert.equal(await grist.createDocument(42, "Fresh app"), "new-empty");
    assert.equal(
      await grist.copyDocumentAsTemplate("source-doc", 42, "Template app"),
      "new-template"
    );
    assert.equal(
      await grist.copyDocument("source-doc", 42, "Full app"),
      "new-full"
    );

    assert.equal(
      requests[0]?.url,
      "https://grist.example.org/api/workspaces/42/docs"
    );
    assert.equal(requests[0]?.init.method, "POST");
    assert.deepEqual(JSON.parse(String(requests[0]?.init.body)), {
      name: "Fresh app"
    });

    assert.equal(requests[1]?.url, "https://grist.example.org/api/docs");
    assert.equal(requests[1]?.init.method, "POST");
    assert.deepEqual(JSON.parse(String(requests[1]?.init.body)), {
      sourceDocumentId: "source-doc",
      workspaceId: 42,
      documentName: "Template app",
      asTemplate: true
    });
    assert.equal(requests[2]?.url, "https://grist.example.org/api/docs");
    assert.equal(requests[2]?.init.method, "POST");
    assert.deepEqual(JSON.parse(String(requests[2]?.init.body)), {
      sourceDocumentId: "source-doc",
      workspaceId: 42,
      documentName: "Full app",
      asTemplate: false
    });
  } finally {
    globalThis.fetch = original;
  }
});

test("successful document creation without a usable ID is uncertain and not replay-safe", async () => {
  const mock = mockFetch({ unexpected: true });
  try {
    await assert.rejects(
      () => client().createDocument(42, "Fresh app"),
      (error: unknown) => {
        assert.ok(error instanceof GristTransportError);
        assert.equal(error.effectKnowledge, "UNCERTAIN");
        assert.match(error.message, /Do not retry the operation blindly/);
        return true;
      }
    );
  } finally {
    mock.restore();
  }
});

test("fixed create-only PUT never exposes a generic upsert request",async()=>{
  const mock=mockFetch({recordIds:[[3],[]],addRecordIds:[3],updateRecordIds:[]});
  try{
    await client().createMissingKeyedRecords("doc","Items","Name",[
      {fields:{Name:"001",Qty:1}},{fields:{Name:" A",Qty:2}}
    ]);
    const request=mock.requests[0]!;
    assert.equal(request.init.method,"PUT");
    assert.equal(request.url,"https://grist.example.org/api/docs/doc/tables/Items/records?noupdate=true&onmany=none");
    assert.deepEqual(JSON.parse(String(request.init.body)),{records:[
      {require:{Name:"001"},fields:{Qty:1}},{require:{Name:" A"},fields:{Qty:2}}
    ]});
    await client().createMissingKeyedRecords("doc","Items",["Name","GroupCode"],[
      {fields:{Name:"a|b",GroupCode:"c",Qty:1}},{fields:{Name:"a",GroupCode:"b|c",Qty:2}}
    ]);
    assert.deepEqual(JSON.parse(String(mock.requests[1]!.init.body)),{records:[
      {require:{Name:"a|b",GroupCode:"c"},fields:{Qty:1}},
      {require:{Name:"a",GroupCode:"b|c"},fields:{Qty:2}}
    ]});
    await client().createMissingKeyedRecords("doc","Items",["Name","Target"],[
      {fields:{Name:"A",Target:["R","Targets",7],Qty:1,Supervisor:["R","Staff",9],Status:"Pending"}}
    ]);
    assert.deepEqual(JSON.parse(String(mock.requests[2]!.init.body)),{records:[
      {require:{Name:"A",Target:7},fields:{Qty:1,Supervisor:9,Status:"Pending"}}
    ]});
  }finally{mock.restore();}
});

// Verified deletion must distinguish an explicit JSON null from no response body.
test("verified deletion requires explicit JSON acknowledgement without changing ordinary deletion", async () => {
  for (const status of [200, 204]) {
    const mock = mockFetch(null, status);
    try {
      assert.equal(await client().deleteRecords("doc123", "Items", [7]), null);
      await assert.rejects(client().deleteRecords("doc123", "Items", [7], true), error => {
        assert.ok(error instanceof GristTransportError);
        assert.equal(error.effectKnowledge, "UNCERTAIN");
        return true;
      });
      assert.equal(mock.requests.length, 2);
    } finally { mock.restore(); }
  }
  const original = globalThis.fetch;
  try {
    globalThis.fetch = (async () => new Response("null", {
      status: 200, headers: { "Content-Type": "application/json" }
    })) as typeof fetch;
    assert.equal(await client().deleteRecords("doc123", "Items", [7], true), null);
  } finally { globalThis.fetch = original; }
});

test("long encoded record filters use only the fixed native JSON read route",async()=>{
  const mock=mockFetch({records:[]});
  try {
    const filter={Name:Array.from({length:16},(_,i)=>"漢".repeat(126)+String(i).padStart(2,"0"))};
    await client().queryRecords("doc123","Items",{filter,sort:"Name,-Qty",limit:33,hidden:false,cellFormat:"typed"});
    const request=mock.requests[0]!;
    assert.equal(request.url,"https://grist.example.org/api/docs/doc123/tables/Items/records/list");
    assert.equal(request.init.method,"POST");
    assert.deepEqual(JSON.parse(String(request.init.body)),{filter,sort:["Name","-Qty"],limit:33,hidden:false,cellFormat:"typed"});
    assert.equal(new Headers(request.init.headers).get("Authorization"),"Bearer test-secret-never-sent");
    assert.equal(mock.requests.length,1);
  }finally{mock.restore();}
});

test("native JSON read failures never masquerade as uncertain mutations or retry via GET",async()=>{
  const original=globalThis.fetch;
  try {
    for(const mode of ["transport","body","http","invalid","empty"] as const){
      let calls=0;
      globalThis.fetch=(async()=>{
        calls++;
        if(mode==="transport")throw Error("synthetic transport");
        if(mode==="body")return {ok:true,status:200,text:async()=>{throw Error("synthetic body");}} as Response;
        return new Response(mode==="empty"?null:mode==="invalid"?"invalid":"{}",{status:mode==="http"?403:200});
      }) as typeof fetch;
      await assert.rejects(client().queryRecords("doc123","Items",{filter:{Name:["漢".repeat(500)]}}),error=>{
        assert.equal((error as {effectKnowledge?:string}).effectKnowledge,"NOT_APPLIED");
        return true;
      });
      assert.equal(calls,1);
    }
  }finally{globalThis.fetch=original;}
});
