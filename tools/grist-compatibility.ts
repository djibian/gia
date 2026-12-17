import { createServer } from "node:http";
import { spawn, type ChildProcess } from "node:child_process";
import { isDeepStrictEqual } from "node:util";
import { leanToolHelp } from "../src/mcp/leanRegistry.js";
import { createTestApiKey, gristStatus, qualifyAnonymousFormRedirect } from "./grist-harness.js";
import { readOwnerFormShareKey } from "../src/grist/formShareLookup.js";
import { makeReadinessRequest, matchReadinessSchemas, READINESS_PROTOCOL_VERSION } from "./mcp-readiness-schema.js";

const STATIC_BEARER = "test-static-bearer-0123456789abcdef0123456789abcdef0123456789abcdef";
const TABLE_ID = "Compat_Items";
const ACL_TABLE_ID = "Compat_Acl";
const PAGE_NAME = "Compatibility";
const COMPAT_TOOL_LIMITS = { maxReadRecords: 100, maxWriteRecords: 50, maxSchemaItems: 50, writeBatchRecords: 25 };

interface McpResponse {
  status: number;
  body: unknown;
}

interface GristOrg {
  id: number | string;
}

interface GristWorkspace {
  id: number;
}

interface CompatibilityTarget {
  documentId: string;
  workspaceId: number;
}

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`missing_${name.toLowerCase()}`);
  return value;
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

async function listen(server: ReturnType<typeof createServer>): Promise<number> {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("listen_failed");
  return address.port;
}

async function freePort(): Promise<number> {
  const server = createServer();
  const port = await listen(server);
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

async function waitForUrl(url: string, attempts = 120): Promise<void> {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(750) });
      if (response.status < 500) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`service_not_ready:${url}`);
}

async function readJson(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`http_${response.status}:${text.slice(0, 500)}`);
  }
  if (!text) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

function cookieHeader(response: Response): string {
  const headers = response.headers as Headers & { getSetCookie?: () => string[] };
  const values = headers.getSetCookie?.() ?? [];
  const fallback = response.headers.get("set-cookie");
  const source = values.length > 0 ? values : fallback ? [fallback] : [];
  const cookies = source
    .map((value) => value.split(";", 1)[0]?.trim())
    .filter((value): value is string => Boolean(value));
  if (cookies.length === 0) throw new Error("test_login_cookie_missing");
  return cookies.join("; ");
}

async function createEphemeralApiKey(baseUrl: string): Promise<string> {
  const loginUrl = new URL("/test/login", baseUrl);
  loginUrl.searchParams.set("username", "test-compatibility@getgrist.com");
  loginUrl.searchParams.set("name", "Compatibility");

  const login = await fetch(loginUrl, {
    redirect: "manual",
    signal: AbortSignal.timeout(10_000)
  });
  assert(login.status >= 200 && login.status < 400, `test_login_failed:${login.status}`);
  const cookie = cookieHeader(login);

  const response = await fetch(new URL("/api/profile/apikey", baseUrl), {
    method: "POST",
    headers: {
      cookie,
      "content-type": "application/json"
    },
    body: JSON.stringify({ force: true }),
    signal: AbortSignal.timeout(10_000)
  });
  const value = await readJson(response);
  assert(typeof value === "string" && value.length > 0, "api_key_missing");
  return value;
}

async function gristApi(
  baseUrl: string,
  apiKey: string,
  path: string,
  init: RequestInit = {}
): Promise<unknown> {
  const headers = new Headers(init.headers);
  headers.set("Authorization", `Bearer ${apiKey}`);
  if (init.body !== undefined && !headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }
  const response = await fetch(new URL(path, baseUrl), {
    ...init,
    headers,
    signal: AbortSignal.timeout(20_000)
  });
  return readJson(response);
}

async function createIsolatedDeniedTarget(
  baseUrl: string,
  apiKey: string
): Promise<CompatibilityTarget> {
  const orgs = await gristApi(baseUrl, apiKey, "/api/orgs");
  assert(Array.isArray(orgs) && orgs.length > 0, "no_test_org_for_denied_target");
  const org = orgs[0] as GristOrg;
  assert(org.id !== undefined, "denied_target_org_missing_id");

  const createdWorkspace = await gristApi(
    baseUrl,
    apiKey,
    `/api/orgs/${encodeURIComponent(String(org.id))}/workspaces`,
    {
      method: "POST",
      body: JSON.stringify({ name: "Denied Compatibility" })
    }
  );
  assert(typeof createdWorkspace === "number", "denied_workspace_create_invalid");

  const createdDoc = await gristApi(
    baseUrl,
    apiKey,
    `/api/workspaces/${createdWorkspace}/docs`,
    {
      method: "POST",
      body: JSON.stringify({ name: "Denied Source" })
    }
  );
  const id =
    typeof createdDoc === "string" || typeof createdDoc === "number"
      ? createdDoc
      : createdDoc && typeof createdDoc === "object"
        ? (createdDoc as { id?: unknown; urlId?: unknown }).id ??
          (createdDoc as { urlId?: unknown }).urlId
        : undefined;
  assert(
    (typeof id === "string" || typeof id === "number") && String(id).length > 0,
    "denied_document_create_invalid"
  );
  return { documentId: String(id), workspaceId: createdWorkspace };
}

async function createCompatibilityDocument(
  baseUrl: string,
  apiKey: string
): Promise<CompatibilityTarget> {
  const orgs = await gristApi(baseUrl, apiKey, "/api/orgs");
  assert(Array.isArray(orgs) && orgs.length > 0, "no_test_org");
  const org = orgs[0] as GristOrg;
  assert(org.id !== undefined, "test_org_missing_id");

  let workspaces = await gristApi(
    baseUrl,
    apiKey,
    `/api/orgs/${encodeURIComponent(String(org.id))}/workspaces`
  );
  assert(Array.isArray(workspaces), "workspace_list_invalid");

  if (workspaces.length === 0) {
    const created = await gristApi(
      baseUrl,
      apiKey,
      `/api/orgs/${encodeURIComponent(String(org.id))}/workspaces`,
      {
        method: "POST",
        body: JSON.stringify({ name: "Compatibility" })
      }
    );
    assert(typeof created === "number", "workspace_create_invalid");
    workspaces = [{ id: created }];
  }

  const workspace = (workspaces as GristWorkspace[])[0]!;
  assert(Number.isInteger(workspace.id), "workspace_missing_id");

  const createdDoc = await gristApi(
    baseUrl,
    apiKey,
    `/api/workspaces/${workspace.id}/docs`,
    {
      method: "POST",
      body: JSON.stringify({ name: "Compatibility Probe" })
    }
  );

  if (typeof createdDoc === "string" && createdDoc.length > 0) {
    return { documentId: createdDoc, workspaceId: workspace.id };
  }
  if (createdDoc && typeof createdDoc === "object") {
    const id = (createdDoc as { id?: unknown; urlId?: unknown }).id ??
      (createdDoc as { urlId?: unknown }).urlId;
    if ((typeof id === "string" || typeof id === "number") && String(id).length > 0) {
      return { documentId: String(id), workspaceId: workspace.id };
    }
  }
  throw new Error("document_create_invalid");
}

function bridgeEnvironment(options: {
  gristBaseUrl: string;
  apiKey: string;
  documentId: string;
  workspaceId: number;
  port: number;
}): NodeJS.ProcessEnv {
  return {
    ...process.env,
    GRIST_BASE_URL: options.gristBaseUrl,
    GRIST_API_KEY: options.apiKey,
    GRIST_ALLOWED_DOCUMENT_IDS: options.documentId,
    GRIST_ALLOWED_WORKSPACE_IDS: String(options.workspaceId),
    GRIST_MAX_READ_RECORDS: String(COMPAT_TOOL_LIMITS.maxReadRecords),
    GRIST_MAX_WRITE_RECORDS: String(COMPAT_TOOL_LIMITS.maxWriteRecords),
    GRIST_WRITE_BATCH_RECORDS: String(COMPAT_TOOL_LIMITS.writeBatchRecords),
    GRIST_NATIVE_LOOKUP_VERSION: required("GRIST_COMPAT_VERSION"),
    GRIST_MAX_SCHEMA_ITEMS: String(COMPAT_TOOL_LIMITS.maxSchemaItems),
    // Disposable comprehensive native matrix now exceeds 1000 requests in
    // one minute on fast runners. Keep a finite fixture-only budget; dedicated
    // rate limiter tests verify enforcement and the production default is unchanged.
    MCP_PRINCIPAL_RATE_LIMIT_PER_MINUTE: "2000",
    MCP_AUTH_MODE: "static",
    // Synthetic compatibility fixture explicitly opts into the sensitive source scope.
    MCP_CAPABILITIES: "doc:read,doc:write,doc.schema:write,doc:download",
    MCP_BEARER_TOKEN: STATIC_BEARER,
    MCP_ALLOWED_HOSTS: "127.0.0.1,localhost",
    HOST: "127.0.0.1",
    PORT: String(options.port)
  };
}

function startBridge(env: NodeJS.ProcessEnv): ChildProcess {
  return spawn(process.execPath, ["--import", "tsx", "src/server.ts"], {
    cwd: process.cwd(),
    env,
    stdio: ["ignore", "inherit", "inherit"]
  });
}

async function stopBridge(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null) return;
  child.kill("SIGTERM");
  const exited = await Promise.race([
    new Promise<boolean>((resolve) => child.once("exit", () => resolve(true))),
    new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 2_000))
  ]);
  if (!exited && child.exitCode === null) child.kill("SIGKILL");
}

function requestMeta(): Record<string, unknown> {
  return {
    "io.modelcontextprotocol/protocolVersion": READINESS_PROTOCOL_VERSION,
    "io.modelcontextprotocol/clientInfo": {
      name: "gia-test-compatibility",
      version: "1.0.0"
    },
    "io.modelcontextprotocol/clientCapabilities": {}
  };
}

async function postMcp(options: {
  baseUrl: string;
  method: string;
  params?: Record<string, unknown>;
  name?: string;
}): Promise<McpResponse> {
  const headers: Record<string, string> = {
    accept: "application/json, text/event-stream",
    authorization: `Bearer ${STATIC_BEARER}`,
    "content-type": "application/json",
    "MCP-Protocol-Version": READINESS_PROTOCOL_VERSION,
    "Mcp-Method": options.method
  };
  if (options.name) headers["Mcp-Name"] = options.name;

  const response = await fetch(`${options.baseUrl}/mcp`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: options.method,
      params: {
        ...(options.params ?? {}),
        _meta: requestMeta()
      }
    }),
    signal: AbortSignal.timeout(30_000)
  });

  const text = await response.text();
  let body: unknown;
  try {
    body = text ? JSON.parse(text) : undefined;
  } catch {
    body = text;
  }
  return { status: response.status, body };
}

function jsonRpcResult(response: McpResponse): Record<string, unknown> {
  assert(response.status === 200, `mcp_http_${response.status}:${JSON.stringify(response.body)}`);
  assert(response.body !== null && typeof response.body === "object", "mcp_body_invalid");
  const body = response.body as { result?: unknown; error?: unknown };
  assert(body.error === undefined, `mcp_jsonrpc_error:${JSON.stringify(body.error)}`);
  assert(body.result !== null && typeof body.result === "object", "mcp_result_missing");
  return body.result as Record<string, unknown>;
}

function assertToolSuccess(response: McpResponse, label: string): Record<string, unknown> {
  const result = jsonRpcResult(response);
  assert(result.isError !== true, `${label}_tool_error:${JSON.stringify(result)}`);
  return result;
}

function resultText(result: Record<string, unknown>): string {
  const content = result.content;
  if (!Array.isArray(content)) return JSON.stringify(result);
  return content
    .map((entry) => {
      if (entry && typeof entry === "object" && typeof (entry as { text?: unknown }).text === "string") {
        return (entry as { text: string }).text;
      }
      return JSON.stringify(entry);
    })
    .join("\n");
}

function resultJson(result: Record<string, unknown>, label: string): Record<string, unknown> {
  const text = resultText(result);
  try {
    const parsed: unknown = JSON.parse(text);
    assert(parsed !== null && typeof parsed === "object" && !Array.isArray(parsed), `${label}_result_not_object`);
    return parsed as Record<string, unknown>;
  } catch (error) {
    if (error instanceof Error && error.message.endsWith("_result_not_object")) throw error;
    throw new Error(`${label}_result_not_json:${text.slice(0, 500)}`);
  }
}

function positiveResultId(value: unknown, label: string): number {
  assert(typeof value === "number" && Number.isInteger(value) && value > 0, `${label}_missing`);
  return value;
}

function createdDocumentId(result: Record<string, unknown>, label: string): string {
  const value = result.documentId ?? result.createdDocumentId;
  assert(
    (typeof value === "string" || typeof value === "number") && String(value).length > 0,
    `${label}_document_id_missing`
  );
  return String(value);
}

async function callTool(
  bridgeBaseUrl: string,
  name: string,
  args: Record<string, unknown>
): Promise<Record<string, unknown>> {
  return assertToolSuccess(
    await postMcp({
      baseUrl: bridgeBaseUrl,
      method: "tools/call",
      name,
      params: { name, arguments: args }
    }),
    name
  );
}

async function callToolExpectError(
  bridgeBaseUrl: string,
  name: string,
  args: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const result = jsonRpcResult(
    await postMcp({
      baseUrl: bridgeBaseUrl,
      method: "tools/call",
      name,
      params: { name, arguments: args }
    })
  );
  assert(result.isError === true, `${name}_expected_tool_error`);
  return result;
}


async function run(): Promise<void> {
  const gristBaseUrl = required("GRIST_COMPAT_BASE_URL").replace(/\/$/, "");
  const version = required("GRIST_COMPAT_VERSION");
  const lookupRefutations:string[]=[];
  const qualifiedLookup=["1.7.18","1.7.19","1.7.20"].includes(version);
  const refutedLookup=["1.7.16","1.7.17"].includes(version);
  const toolSettings={...COMPAT_TOOL_LIMITS,nativeLookupQualified:qualifiedLookup};

  await waitForUrl(`${gristBaseUrl}/`);
  const apiKey = await createEphemeralApiKey(gristBaseUrl);
  const target = await createCompatibilityDocument(gristBaseUrl, apiKey);
  const deniedTarget = await createIsolatedDeniedTarget(gristBaseUrl, apiKey);
  const { documentId, workspaceId } = target;

  const port = await freePort();
  const bridgeBaseUrl = `http://127.0.0.1:${port}`;
  const bridge = startBridge({
    ...bridgeEnvironment({ gristBaseUrl, apiKey, documentId, workspaceId, port }),
    GIA_TRUSTED_CUSTOM_WIDGETS_JSON: JSON.stringify([{
      key: "compat", name: "Compatibility widget", widgetId: "@test/compat#compact",
      revision: "v1.0.0", url: "https://widgets.example.org/compat/v1.0.0/index.html"
    },{
      key: "compat-v2", name: "Compatibility widget", widgetId: "@test/compat#compact",
      revision: "v1.0.1", url: "https://widgets.example.org/compat/v1.0.1/index.html",
      referenceOption: { key: "fixtureConfig", version: 2,
        tableSlots: ["items", "customers"],
        columnSlots: { display: "customers", quantity: "items" },
        defaults: { layout: { compact: true } } }
    },{
      key: "compat-direct", name: "Compatibility direct widget", widgetId: "@test/compat",
      url: "https://widgets.example.org/compat/index.html",
      directUrl: true, allowSelectBy: true
    },{
      key: "compat-cursor", name: "Compatibility cursor widget", widgetId: "@test/cursor",
      revision: "v1.0.0", url: "https://widgets.example.org/cursor/v1.0.0/index.html",
      directUrl: true, allowSelectBy: true, allowReciprocalCursor: true
    }])
  });

  try {
    await waitForUrl(`${bridgeBaseUrl}/healthz`);

    const tools = jsonRpcResult(
      await postMcp({ baseUrl: bridgeBaseUrl, method: "tools/list" })
    );
    assert(Array.isArray(tools.tools), "tools_list_invalid");
    assert(await matchReadinessSchemas(tools.tools, toolSettings), "current_wire_schemas_mismatch");
    const discover = jsonRpcResult(await postMcp({ baseUrl: bridgeBaseUrl, method: "server/discover" }));
    assert(JSON.stringify(discover.supportedVersions) === JSON.stringify([READINESS_PROTOCOL_VERSION]),
      "current_transport_version_mismatch");
    const legacy = await fetch(makeReadinessRequest({
      resourceUri: `${bridgeBaseUrl}/mcp`, method: "server/discover", protocol: "2025-11-25", bearer: STATIC_BEARER
    }));
    assert(legacy.status === 400 && (await legacy.json()).error?.code === -32022,
      "legacy_transport_not_refused");

    // Measure what the actual MCP HTTP server advertises, not a mocked
    // registerTool call. A compact ACL schema still declares every finite
    // condition but shares its depth definitions using local JSON Schema refs.
    const changeTool = (tools.tools as Array<{ name: string; inputSchema?: unknown }>)
      .find((entry) => entry.name === "grist_change_structure");
    assert(changeTool?.inputSchema !== undefined, "change_structure_schema_missing");
    const wireSchema = changeTool.inputSchema as Record<string, unknown>;
    const schemaBytes = Buffer.byteLength(JSON.stringify(wireSchema), "utf8");
    assert(schemaBytes < 60_000, `acl_schema_too_large:${schemaBytes}`);
    const defs = wireSchema.$defs;
    assert(defs !== null && typeof defs === "object" && !Array.isArray(defs),
      "acl_schema_local_definitions_missing");
    const refs: string[] = [];
    const walkRefs = (node: unknown): void => {
      if (Array.isArray(node)) { for (const item of node) walkRefs(item); return; }
      if (node === null || typeof node !== "object") return;
      for (const [key, value] of Object.entries(node)) {
        if (key === "$ref") {
          assert(typeof value === "string" && value.startsWith("#/$defs/"),
            "acl_schema_invalid_reference");
          refs.push(value as string);
        } else walkRefs(value);
      }
    };
    walkRefs(wireSchema);
    assert(refs.length >= 2, "acl_schema_reuse_not_advertised");
    for (const reference of refs) {
      const name = reference.slice("#/$defs/".length).replace(/~1/g, "/").replace(/~0/g, "~");
      assert(Object.hasOwn(defs, name), "acl_schema_unresolved_reference");
    }

    // Discoverability is a real authenticated MCP round trip, not only
    // an in-process registry snapshot. Selected help must explain usable
    // ACL inspection shapes without exposing any real policy values.
    const selectedHelp = resultJson(
      await callTool(bridgeBaseUrl, "grist_help", {
        tools: ["grist_inspect", "grist_change_structure"]
      }), "selected_help"
    );
    assert(isDeepStrictEqual(selectedHelp, leanToolHelp(["grist_inspect", "grist_change_structure"], toolSettings)),
      "selected_help_current_wire_mismatch");
    assert((selectedHelp.configuredLimits as {writeBatchRecords?:number}).writeBatchRecords===25&&
      (selectedHelp.deploymentQualification as {nativeLookupWrites?:string}).nativeLookupWrites===
        (qualifiedLookup?"operator_attested":"disabled"),"native_lookup_help_deployment_mismatch");
    const guides = selectedHelp.tools as Array<{
      name: string;
      guide?: { request?: string[]; examples?: Array<{ arguments: Record<string, unknown> }> };
    }>;
    assert(guides.length === 2, "selected_help_tool_count");
    assert(guides[0]?.name === "grist_inspect" &&
      guides[0]?.guide?.request?.some((shape) => shape.includes("schemaImpact")),
      "selected_help_acl_inspection_missing");
    assert(guides[0]?.guide?.examples?.some((example) => example.arguments.policyCoverage),
      "selected_help_policy_coverage_missing");
    assert(guides[1]?.name === "grist_change_structure" &&
      guides[1]?.guide?.request?.some((shape) => shape.includes("match_link_key")),
      "selected_help_acl_mutation_missing");

    const discovered = resultText(
      await callTool(bridgeBaseUrl, "grist_discover", { action: "documents" })
    );
    assert(discovered.includes(documentId), "created_document_not_discovered");

    const grantRecipient = "gia-synthetic-reader@example.invalid";
    // Grist creates an account when the native share delta names an unknown
    // email. Gia must refuse it before any account/invitation side effect.
    const absentBefore = await gristApi(gristBaseUrl, apiKey,
      `/api/docs/${encodeURIComponent(documentId)}/access`) as {
        users: Array<{email?: string;id?: number;access?: string | null;isMember?: boolean}>;
      };
    assert(!absentBefore.users.some(row => row.email === grantRecipient),
      "native_unknown_grant_recipient_must_be_absent");
    await callToolExpectError(bridgeBaseUrl, "grist_change_structure", {
      action: "grant_document_user", documentId, email: grantRecipient, role: "viewers"
    });
    const stillAbsent = await gristApi(gristBaseUrl, apiKey,
      `/api/docs/${encodeURIComponent(documentId)}/access`) as {
        users: Array<{email?: string}>;
      };
    assert(!stillAbsent.users.some(row => row.email === grantRecipient),
      "native_unknown_grant_created_unexpected_user");
    const nativeDoc = await gristApi(gristBaseUrl, apiKey,
      `/api/docs/${encodeURIComponent(documentId)}`) as {
        workspace?: {org?: {id?: number}};
      };
    const orgId = nativeDoc.workspace?.org?.id;
    assert(Number.isSafeInteger(orgId) && (orgId ?? 0) > 0,
      "native_doc_org_not_available");
    // Disposable upstream fixture ONLY: make the recipient a genuine existing
    // Grist organization member before Gia is allowed to grant doc access.
    await gristApi(gristBaseUrl, apiKey, `/api/orgs/${orgId}/access`, {
      method: "PATCH", body: JSON.stringify({delta:{users:{[grantRecipient]:"members"}}})
    });
    const knownBefore = await gristApi(gristBaseUrl, apiKey,
      `/api/docs/${encodeURIComponent(documentId)}/access`) as {
        users: Array<{email?:string;id?:number;access?:string|null;isMember?:boolean;parentAccess?:string|null}>;
      };
    assert(knownBefore.users.some(row => row.email === grantRecipient &&
      Number.isSafeInteger(row.id) && (row.id ?? 0) > 0 &&
      row.access === null && row.isMember === true && row.parentAccess == null),
      "native_existing_org_member_not_owner_visible");
    const firstGrant = resultJson(await callTool(bridgeBaseUrl, "grist_change_structure", {
      action: "grant_document_user", documentId, email: grantRecipient, role: "viewers"
    }), "native_grant_single_viewer");
    assert(firstGrant.changed === true && firstGrant.persistedGrantVerified === true &&
      firstGrant.effectiveAclVerified === false, "native_grant_not_verified");
    const nativeGrant = await gristApi(gristBaseUrl, apiKey,
      `/api/docs/${encodeURIComponent(documentId)}/access`) as {
        users: Array<{email?: string;access?: string}>;
      };
    assert(nativeGrant.users.some(row => row.email === grantRecipient && row.access === "viewers"),
      "native_grant_role_not_persisted");
    const repeatedGrant = resultJson(await callTool(bridgeBaseUrl, "grist_change_structure", {
      action: "grant_document_user", documentId, email: grantRecipient, role: "viewers"
    }), "native_grant_repeated");
    assert(repeatedGrant.changed === false, "native_grant_repeat_not_idempotent");
    await callToolExpectError(bridgeBaseUrl, "grist_change_structure", {
      action: "grant_document_user", documentId, email: grantRecipient, role: "editors"
    });

    // Change an already verified existing direct grant, without inviting a user
    // or rewriting any other direct/inherited share. Test both directions.
    await callToolExpectError(bridgeBaseUrl, "grist_change_structure", {
      action: "change_document_user_role", documentId, email: grantRecipient,
      expectedRole: "viewers", role: "viewers", confirmRoleChange: true
    });
    await callToolExpectError(bridgeBaseUrl, "grist_change_structure", {
      action: "change_document_user_role", documentId, email: grantRecipient,
      expectedRole: "viewers", role: "editors", confirmRoleChange: false
    });
    const beforeRoleChange = await gristApi(gristBaseUrl, apiKey,
      `/api/docs/${encodeURIComponent(documentId)}/access`) as {
        users: Array<{email?:string;access?:string|null;id?:number;parentAccess?:string|null}>;
        maxInheritedRole?:string|null;
      };
    const roleChanged = resultJson(await callTool(bridgeBaseUrl, "grist_change_structure", {
      action: "change_document_user_role", documentId, email: grantRecipient,
      expectedRole: "viewers", role: "editors", confirmRoleChange: true
    }), "native_document_user_role_change") as {
      changed:boolean;persistedRoleVerified:boolean;effectiveAclVerified:boolean
    };
    assert(roleChanged.changed && roleChanged.persistedRoleVerified &&
      roleChanged.effectiveAclVerified === false,"native_role_change_not_verified");
    const afterRoleChange = await gristApi(gristBaseUrl, apiKey,
      `/api/docs/${encodeURIComponent(documentId)}/access`) as {
        users: Array<{email?:string;access?:string|null;id?:number;parentAccess?:string|null}>;
        maxInheritedRole?:string|null;
      };
    const originalTarget = beforeRoleChange.users.find(u=>u.email===grantRecipient);
    const changedTarget = afterRoleChange.users.find(u=>u.email===grantRecipient);
    assert(changedTarget && changedTarget.id===originalTarget?.id &&
      changedTarget.access==="editors" &&
      changedTarget.parentAccess===originalTarget?.parentAccess,
      "native_role_change_target_identity_or_role_changed");
    assert(beforeRoleChange.maxInheritedRole===afterRoleChange.maxInheritedRole &&
      isDeepStrictEqual(beforeRoleChange.users.filter(u=>u.email!==grantRecipient),
        afterRoleChange.users.filter(u=>u.email!==grantRecipient)),
      "native_role_change_unrelated_access_changed");
    const repeatedRole = resultJson(await callTool(bridgeBaseUrl, "grist_change_structure", {
      action: "change_document_user_role", documentId, email: grantRecipient,
      expectedRole: "viewers", role: "editors", confirmRoleChange: true
    }), "native_document_user_role_replay") as {changed:boolean};
    assert(!repeatedRole.changed,"native_role_change_replay_mutated");
    const restoredRole = resultJson(await callTool(bridgeBaseUrl, "grist_change_structure", {
      action: "change_document_user_role", documentId, email: grantRecipient,
      expectedRole: "editors", role: "viewers", confirmRoleChange: true
    }), "native_document_user_role_restore") as {changed:boolean;persistedRoleVerified:boolean};
    assert(restoredRole.changed && restoredRole.persistedRoleVerified,
      "native_role_change_restore_failed");

    // Revoke only the existing direct document grant. Never delete the user,
    // broaden inherited access or touch other document recipients.
    await callToolExpectError(bridgeBaseUrl, "grist_change_structure", {
      action: "revoke_document_user", documentId, email: grantRecipient,
      expectedRole: "editors", confirmRevocation: true
    });
    await callToolExpectError(bridgeBaseUrl, "grist_change_structure", {
      action: "revoke_document_user", documentId, email: grantRecipient,
      expectedRole: "viewers", confirmRevocation: false
    });
    const beforeRevocation = await gristApi(gristBaseUrl, apiKey,
      `/api/docs/${encodeURIComponent(documentId)}/access`) as {
        users: Array<{email?:string;access?:string|null;id?:number}>;
        maxInheritedRole?: string|null;
      };
    const grantUserId = beforeRevocation.users.find(u=>u.email===grantRecipient)?.id;
    const revoked = resultJson(await callTool(bridgeBaseUrl, "grist_change_structure", {
      action: "revoke_document_user", documentId, email: grantRecipient,
      expectedRole: "viewers", confirmRevocation: true
    }), "native_document_user_revoke") as {
      changed:boolean; persistedRevocationVerified:boolean; effectiveAclVerified:boolean
    };
    assert(revoked.changed && revoked.persistedRevocationVerified &&
      revoked.effectiveAclVerified === false,"native_revoke_not_verified");
    const afterRevocation = await gristApi(gristBaseUrl, apiKey,
      `/api/docs/${encodeURIComponent(documentId)}/access`) as {
        users: Array<{email?:string;access?:string|null;id?:number}>;
        maxInheritedRole?: string|null;
      };
    const revokedUser = afterRevocation.users.find(u=>u.email===grantRecipient);
    assert(!revokedUser || (revokedUser.access===null && revokedUser.id===grantUserId),
      "native_revoke_left_direct_access");
    assert(beforeRevocation.maxInheritedRole===afterRevocation.maxInheritedRole,
      "native_revoke_changed_inherited_ceiling");
    assert(isDeepStrictEqual(beforeRevocation.users.filter(u=>u.email!==grantRecipient),
      afterRevocation.users.filter(u=>u.email!==grantRecipient)),
      "native_revoke_changed_unrelated_access");

    const metadataPath=`/api/docs/${encodeURIComponent(documentId)}`;
    const metadataSnapshot=async()=>{
      const doc=await gristApi(gristBaseUrl,apiKey,metadataPath) as {name:unknown;type:unknown};
      return {name:doc.name,type:doc.type};
    };
    const templatePreviewRequest={action:"update_document",documentId,preview:true,
      update:{name:"Compatibility Probe Renamed",type:"template"}};
    const beforeTemplatePreview=await metadataSnapshot();
    const templatePreview=resultJson(await callTool(bridgeBaseUrl,"grist_change_structure",templatePreviewRequest),
      "native_document_metadata_preview");
    assert(isDeepStrictEqual(templatePreview,{documentId,preview:true,pendingNativeDispatch:true})&&
      isDeepStrictEqual(await metadataSnapshot(),beforeTemplatePreview),"native_document_metadata_preview_changed");
    const templateMetadata = resultJson(
      await callTool(bridgeBaseUrl, "grist_change_structure", {
        action: "update_document",
        documentId,
        update: { name: "Compatibility Probe Renamed", type: "template" }
      }),
      "document_metadata_template"
    );
    const templateDocument =
      templateMetadata.document &&
      typeof templateMetadata.document === "object" &&
      !Array.isArray(templateMetadata.document)
        ? (templateMetadata.document as Record<string, unknown>)
        : undefined;
    assert(templateDocument?.name === "Compatibility Probe Renamed", "document_rename_not_persisted");
    assert(templateDocument?.type === "template", "document_template_type_not_persisted");
    const beforeTemplateReplay=await metadataSnapshot();
    const templateReplay=resultJson(await callTool(bridgeBaseUrl,"grist_change_structure",templatePreviewRequest),
      "native_document_metadata_preview_replay");
    assert(isDeepStrictEqual(templateReplay,{documentId,preview:true,pendingNativeDispatch:false})&&
      isDeepStrictEqual(await metadataSnapshot(),beforeTemplateReplay),"native_document_metadata_preview_replay_changed");

    const tutorialMetadata = resultJson(
      await callTool(bridgeBaseUrl, "grist_change_structure", {
        action: "update_document",
        documentId,
        update: { name: "Compatibility Probe Renamed", type: "tutorial" }
      }),
      "document_metadata_tutorial"
    );
    const tutorialDocument =
      tutorialMetadata.document &&
      typeof tutorialMetadata.document === "object" &&
      !Array.isArray(tutorialMetadata.document)
        ? (tutorialMetadata.document as Record<string, unknown>)
        : undefined;
    assert(tutorialDocument?.name === "Compatibility Probe Renamed", "document_rename_not_persisted");
    assert(tutorialDocument?.type === "tutorial", "document_tutorial_type_not_persisted");

    const tutorialInspection = resultJson(
      await callTool(bridgeBaseUrl, "grist_inspect", {
        action: "document",
        documentId
      }),
      "document_metadata_inspection"
    );
    const inspectedDocument =
      tutorialInspection.document &&
      typeof tutorialInspection.document === "object" &&
      !Array.isArray(tutorialInspection.document)
        ? (tutorialInspection.document as Record<string, unknown>)
        : undefined;
    assert(inspectedDocument?.type === "tutorial", "document_tutorial_type_not_inspected");

    await callTool(bridgeBaseUrl, "grist_change_structure", {
      action: "update_document",
      documentId,
      update: { type: "normal" }
    });
    const normalInspection = resultJson(
      await callTool(bridgeBaseUrl, "grist_inspect", {
        action: "document",
        documentId
      }),
      "document_metadata_normal_inspection"
    );
    const normalDocument =
      normalInspection.document &&
      typeof normalInspection.document === "object" &&
      !Array.isArray(normalInspection.document)
        ? (normalInspection.document as Record<string, unknown>)
        : undefined;
    assert(normalDocument?.type === "normal", "document_normal_type_not_inspected");
    const nativeNormalDocument = await gristApi(
      gristBaseUrl,
      apiKey,
      `/api/docs/${encodeURIComponent(documentId)}`
    );
    assert(
      nativeNormalDocument !== null &&
      typeof nativeNormalDocument === "object" &&
      !Array.isArray(nativeNormalDocument),
      "document_native_metadata_missing"
    );
    assert(
      (nativeNormalDocument as Record<string, unknown>).type === null ||
      (nativeNormalDocument as Record<string, unknown>).type === undefined,
      "document_native_normal_type_not_null"
    );

    await callTool(bridgeBaseUrl, "grist_add_structure", {
      action: "create_tables",
      documentId,
      tables: [
        {
          id: TABLE_ID,
          columns: [
            { id: "Name", fields: { type: "Text" } },
            { id: "Qty", fields: { type: "Int" } }
          ]
        }
      ]
    });


    // #295: Owner-only single-row seed reconciles identity after a restart.
    const keyed = { fields: { Name: "Gia-Unique-Seed-295", Qty: 7 } };
    const seededRecord = resultJson(await callTool(bridgeBaseUrl, "grist_add_records", {
      action: "ensure_record", documentId, tableId: TABLE_ID,
      keyColumnId: "Name", record: keyed
    }), "native_ensure_record_create") as { changed:boolean; recordId:number; persistedRecordVerified:boolean };
    assert(seededRecord.changed && seededRecord.persistedRecordVerified &&
      Number.isSafeInteger(seededRecord.recordId) && seededRecord.recordId > 0,
      "native_ensure_record_first_create");
    const nativeKeyedRows = await gristApi(gristBaseUrl,apiKey,
      `/api/docs/${encodeURIComponent(documentId)}/tables/${TABLE_ID}/records`) as {
        records:Array<{id:number;fields:{Name?:string;Qty?:number}}>
      };
    assert(nativeKeyedRows.records.filter(row=>row.fields.Name===keyed.fields.Name).length===1&&
      nativeKeyedRows.records.some(row=>row.id===seededRecord.recordId&&
        row.fields.Name===keyed.fields.Name&&row.fields.Qty===keyed.fields.Qty),
      "native_ensure_record_identity_not_observed");
    const repeatedRecord = resultJson(await callTool(bridgeBaseUrl, "grist_add_records", {
      action: "ensure_record", documentId, tableId: TABLE_ID,
      keyColumnId: "Name", record: keyed
    }), "native_ensure_record_repeat") as { changed:boolean; recordId:number };
    assert(!repeatedRecord.changed && repeatedRecord.recordId === seededRecord.recordId,
      "native_ensure_record_duplicate_on_restart");
    await callToolExpectError(bridgeBaseUrl, "grist_add_records", {
      action: "ensure_record", documentId, tableId: TABLE_ID,
      keyColumnId: "Name", record: { fields: {Name:"Gia-Unique-Seed-295", Qty:8} }
    });
    await callToolExpectError(bridgeBaseUrl, "grist_add_records", {
      action: "ensure_record", documentId, tableId: TABLE_ID,
      keyColumnId: "Qty", record: {fields:{Qty:"Not a Text key"}}
    });
    await callTool(bridgeBaseUrl, "grist_add_records", {
      documentId, tableId: TABLE_ID,
      records: [{ fields: { Name:"Gia-Unique-Seed-295", Qty:7 } }]
    });
    await callToolExpectError(bridgeBaseUrl, "grist_add_records", {
      action: "ensure_record", documentId, tableId: TABLE_ID,
      keyColumnId: "Name", record: keyed
    });


    // #295: bounded restart-safe synthetic data seed with one native write for missing keys.
    const batchRecords = [
      {fields:{Name:"Gia-Batch-A-295",Qty:11}},
      {fields:{Name:"Gia-Batch-B-295",Qty:12}}
    ];
    const batchPath=`/api/docs/${encodeURIComponent(documentId)}/tables/${TABLE_ID}/records`;
    const beforeBatchPreview=await gristApi(gristBaseUrl,apiKey,batchPath);
    const batchPreview=resultJson(await callTool(bridgeBaseUrl,"grist_add_records",{
      action:"ensure_records",documentId,tableId:TABLE_ID,keyColumnId:"Name",records:batchRecords,preview:true
    }),"native_ensure_records_preview");
    assert(isDeepStrictEqual(batchPreview,{documentId,tableId:TABLE_ID,preview:true,
      recordIds:[null,null],pendingCreationIndices:[0,1]})&&
      isDeepStrictEqual(await gristApi(gristBaseUrl,apiKey,batchPath),beforeBatchPreview),"native_seed_preview_preservation");
    const batchCreated=resultJson(await callTool(bridgeBaseUrl,"grist_add_records",{
      action:"ensure_records",documentId,tableId:TABLE_ID,
      keyColumnId:"Name",records:batchRecords
    }),"native_ensure_records") as {changed:boolean;recordIds:number[];
      createdIndices:number[];persistedRecordsVerified:boolean};
    assert(batchCreated.changed && batchCreated.persistedRecordsVerified &&
      batchCreated.recordIds.length===2 &&
      batchCreated.recordIds.every(id=>Number.isSafeInteger(id)&&id>0) &&
      batchCreated.createdIndices.join(",")==="0,1","native_batch_reconciliation_failed");
    const batchAgain=resultJson(await callTool(bridgeBaseUrl,"grist_add_records",{
      action:"ensure_records",documentId,tableId:TABLE_ID,
      keyColumnId:"Name",records:batchRecords
    }),"native_ensure_records_repeat") as {changed:boolean;recordIds:number[]};
    assert(!batchAgain.changed &&
      batchAgain.recordIds.join(",")===batchCreated.recordIds.join(","),
      "native_batch_reconciliation_repeated_write");
    const afterBatchPreview=await gristApi(gristBaseUrl,apiKey,batchPath);
    const repeatedPreview=resultJson(await callTool(bridgeBaseUrl,"grist_add_records",{
      action:"ensure_records",documentId,tableId:TABLE_ID,keyColumnId:"Name",records:batchRecords,preview:true
    }),"native_ensure_records_preview_replay");
    assert(isDeepStrictEqual(repeatedPreview,{documentId,tableId:TABLE_ID,preview:true,
      recordIds:batchCreated.recordIds,pendingCreationIndices:[]})&&
      isDeepStrictEqual(await gristApi(gristBaseUrl,apiKey,batchPath),afterBatchPreview),"native_seed_preview_noop");
    await callToolExpectError(bridgeBaseUrl,"grist_add_records",{
      action:"ensure_records",documentId,tableId:TABLE_ID,keyColumnId:"Name",
      records:[{fields:{Name:"Gia-Batch-A-295",Qty:99}},
        {fields:{Name:"Gia-Batch-C-MustNotExist-295",Qty:13}}]
    });
    await callToolExpectError(bridgeBaseUrl,"grist_add_records",{
      action:"ensure_records",documentId,tableId:TABLE_ID,keyColumnId:"Name",
      records:[batchRecords[0],batchRecords[0]]
    });
    const afterBatch=await gristApi(gristBaseUrl,apiKey,
      `/api/docs/${encodeURIComponent(documentId)}/tables/${TABLE_ID}/records`) as {
        records:Array<{id:number;fields:{Name?:string}}>
      };
    assert(batchRecords.every((record,index)=>
      afterBatch.records.filter(row=>row.fields.Name===record.fields.Name).length===1&&
      afterBatch.records.some(row=>row.id===batchCreated.recordIds[index]&&row.fields.Name===record.fields.Name)),
      "native_ensure_records_ordered_identity_not_observed");
    assert(!afterBatch.records.some(row=>
      row.fields.Name==="Gia-Batch-C-MustNotExist-295"),
      "native_batch_wrote_despite_preflight_conflict");

    // Native create-only matching regression; disposable synthetic document.
    {
      const documentId=createdDocumentId(resultJson(await callTool(bridgeBaseUrl,"grist_add_structure",{
        action:"create_document",workspaceId,name:"Compatibility Native Key Seeds"}),"native_key_seed_doc"),"create_document");
      const table="Compat_CreateOnly";
      const root="/api/docs/"+encodeURIComponent(documentId);
      const path=root+"/tables/"+table+"/records";
      const apply=(actions:unknown[][])=>gristApi(gristBaseUrl,apiKey,root+"/apply",
        {method:"POST",body:JSON.stringify(actions)});
      const read=async()=>(await gristApi(gristBaseUrl,apiKey,path) as MetaRecords).records;
      const put=(records:{require:Record<string,string>;fields:Record<string,unknown>}[],key=apiKey)=>
        gristApi(gristBaseUrl,key,path+"?noupdate=true&onmany=none",
          {method:"PUT",body:JSON.stringify({records})}) as Promise<{
            recordIds:number[][];addRecordIds:number[];updateRecordIds:number[]
          }>;
      const seed=(name:string,qty:number)=>({require:{Name:name},fields:{Qty:qty}});
      const ack=(result:Awaited<ReturnType<typeof put>>,count:number)=>{
        assert(Array.isArray(result.recordIds)&&result.recordIds.length===count&&
          result.recordIds.every(ids=>Array.isArray(ids)&&ids.length<=1&&
            ids.every(id=>Number.isSafeInteger(id)&&id>0))&&
          isDeepStrictEqual(result.updateRecordIds,[])&&
          isDeepStrictEqual([...result.addRecordIds].sort((a,b)=>a-b),
            result.recordIds.flat().sort((a,b)=>a-b))&&
          new Set(result.addRecordIds).size===result.addRecordIds.length,
          "native_create_only_ack_shape");
        return result.recordIds;
      };
      await apply([["AddTable",table,[
        {id:"Name",type:"Text"},{id:"Qty",type:"Int"}
      ]]]);
      try {
        const keys=["A","a"," A","A ","é","e\u0301","001","1","true"];
        const first=ack(await put(keys.map((key,i)=>seed(key,i+1))),keys.length);
        const initial=await read();
        assert(initial.length===keys.length&&keys.every((key,i)=>
          initial.some(row=>row.id===first[i]![0]&&row.fields.Name===key&&row.fields.Qty===i+1)),
          "native_create_only_exact_text");
        const repeated=ack(await put(keys.map(key=>seed(key,999))),keys.length);
        assert(repeated.every(ids=>ids.length===0)&&isDeepStrictEqual(await read(),initial),
          "native_create_only_no_update");
        const mixed=ack(await put([seed("A",999),seed("new",55),seed("a",999)]),3);
        assert(mixed[0]!.length===0&&mixed[1]!.length===1&&mixed[2]!.length===0,
          "native_create_only_mixed_ack");
        const afterMixed=await read();
        assert(afterMixed.length===initial.length+1&&initial.every(row=>
          afterMixed.some(item=>isDeepStrictEqual(item,row)))&&
          afterMixed.some(row=>row.id===mixed[1]![0]&&row.fields.Name==="new"&&row.fields.Qty===55),
          "native_create_only_mixed_preservation");
        for(let i=0;i<4;i++){
          const a="race-A-"+i,b="race-B-"+i,c="race-C-"+i;
          const [left,right]=await Promise.all([
            put([seed(a,10),seed(b,11)]),put([seed(b,21),seed(c,22)])
          ]);
          const l=ack(left,2),r=ack(right,2);
          const rows=await read(), shared=rows.filter(row=>row.fields.Name===b);
          assert(l[0]!.length===1&&r[1]!.length===1&&l[1]!.length+r[0]!.length===1&&
            shared.length===1&&shared[0]!.id===(l[1]![0]??r[0]![0])&&
            shared[0]!.fields.Qty===(l[1]!.length?11:21)&&
            rows.filter(row=>row.fields.Name===a&&row.id===l[0]![0]&&row.fields.Qty===10).length===1&&
            rows.filter(row=>row.fields.Name===c&&row.id===r[1]![0]&&row.fields.Qty===22).length===1,
            "native_create_only_concurrent_overlap");
        }
        await gristApi(gristBaseUrl,apiKey,path,{method:"POST",body:JSON.stringify({records:[
          {fields:{Name:"duplicate",Qty:31}},{fields:{Name:"duplicate",Qty:32}}
        ]})});
        const duplicatesBefore=await read();
        const duplicate=ack(await put([seed("duplicate",99)]),1);
        assert(duplicate[0]!.length===0&&isDeepStrictEqual(await read(),duplicatesBefore),
          "native_create_only_duplicate_existing");
        // The same lookup-index error can refute create-only as well as
        // no-add. Prime the actual native key, then make its cell erroneous.
        const cacheBefore=await read();
        const cachedKey="cache-create-only-refutation";
        const cached=ack(await put([seed(cachedKey,1)]),1);
        assert(cached[0]!.length===1,"native_create_only_cache_prime");
        const cachedId=cached[0]![0]!;
        await apply([["UpdateRecord",table,cachedId,{Name:["E","ValueError","synthetic key error"]}]]);
        const typed=async()=>(await gristApi(gristBaseUrl,apiKey,path+"?cellFormat=typed") as MetaRecords).records;
        const errorRows=await typed(),errorCell=errorRows.find(row=>row.id===cachedId)?.fields.Name;
        assert(Array.isArray(errorCell)&&errorCell[0]==="E","native_create_only_cache_error_baseline");
        const cachedResult=ack(await put([seed(cachedKey,2)]),1);
        const afterCached=await typed();
        if(refutedLookup){
          assert(cachedResult[0]!.length===0&&isDeepStrictEqual(afterCached,errorRows),
            "native_create_only_cached_refutation_changed");
          console.log("native create-only lookup REFUTED: absent key skipped after cached cell error");
        }else{
          assert(cachedResult[0]!.length===1&&afterCached.length===errorRows.length+1&&
            errorRows.every(row=>afterCached.some(item=>isDeepStrictEqual(row,item)))&&
            afterCached.some(row=>row.id===cachedResult[0]![0]&&row.fields.Name===cachedKey&&row.fields.Qty===2),
            "native_create_only_cached_error_match");
          await apply([["RemoveRecord",table,cachedResult[0]![0]]]);
        }
        await apply([["RemoveRecord",table,cachedId]]);
        assert(isDeepStrictEqual(await read(),cacheBefore),"native_create_only_cache_restore");
        const viewer="compat-create-only-viewer@example.invalid";
        const viewerKey=await createTestApiKey(gristBaseUrl,viewer,"Create-only viewer");
        const access=(role:string|null)=>gristApi(gristBaseUrl,apiKey,root+"/access",{
          method:"PATCH",body:JSON.stringify({delta:{users:{[viewer]:role}}})});
        await access("viewers");
        try {
          const before=await read();
          const denied=await gristStatus(gristBaseUrl,viewerKey,path+"?noupdate=true&onmany=none",{
            method:"PUT",body:JSON.stringify({records:[seed("viewer-must-not-create",1)]})
          });
          assert(denied===403&&isDeepStrictEqual(await read(),before),"native_create_only_viewer_refusal");
        } finally { await access(null); }
        console.log("native create-only regression: exact Text, mixed ack, no update, overlapping concurrent requests, duplicates and viewer refusal PASS");
        // Native tuple identity is a conjunction, not a concatenated synthetic key.
        const tupleTable="Compat_CompositeKey";
        const tuplePath=root+"/tables/"+tupleTable+"/records";
        const tupleRead=async(filter?:Record<string,string[]>,limit?:number)=>
          (await gristApi(gristBaseUrl,apiKey,tuplePath+
            (filter?"?filter="+encodeURIComponent(JSON.stringify(filter))+
              (limit===undefined?"":"&limit="+limit):"")) as MetaRecords).records;
        const tupleSeed=(name:string,group:string,qty:number)=>({require:{Name:name,GroupCode:group},fields:{Qty:qty}});
        const tuplePut=(records:ReturnType<typeof tupleSeed>[],key=apiKey)=>
          gristApi(gristBaseUrl,key,tuplePath+"?noupdate=true&onmany=none",
            {method:"PUT",body:JSON.stringify({records})}) as ReturnType<typeof put>;
        const exact=(name:string,group:string)=>tupleRead({Name:[name],GroupCode:[group]},2);
        await apply([["AddTable",tupleTable,[
          {id:"Name",type:"Text"},{id:"GroupCode",type:"Text"},{id:"Qty",type:"Int"}
        ]]]);
        try {
          const schema=await gristApi(gristBaseUrl,apiKey,tuplePath.replace(/\/records$/,"/columns"));
          const seeds=[tupleSeed("A","X",1),tupleSeed("A","Y",2),tupleSeed("a","X",3),
            tupleSeed("a","Y",4),tupleSeed("A"," X",5),tupleSeed("A","X ",6),
            tupleSeed("é","e\u0301",7),tupleSeed("e\u0301","é",8),
            tupleSeed("a|b","c",9),tupleSeed("a","b|c",10)];
          const slots=ack(await tuplePut(seeds),seeds.length);
          const baseline=await tupleRead();
          assert(baseline.length===seeds.length&&seeds.every((seed,i)=>
            slots[i]!.length===1&&baseline.some(row=>row.id===slots[i]![0]&&
              row.fields.Name===seed.require.Name&&row.fields.GroupCode===seed.require.GroupCode&&
              row.fields.Qty===seed.fields.Qty)),"native_tuple_seed_identity");
          for(const [i,seed] of seeds.entries()){
            const found=await exact(seed.require.Name,seed.require.GroupCode);
            assert(found.length===1&&found[0]!.id===slots[i]![0]&&
              isDeepStrictEqual(found[0],baseline.find(row=>row.id===slots[i]![0])),
              "native_tuple_exact_read");
          }
          assert((await exact("A","missing")).length===0&&(await exact("missing","X")).length===0,
            "native_tuple_missing_component");
          // A combined IN filter is a Cartesian candidate superset, not a
          // set of paired tuples. Demonstrate both extra pairs and saturation.
          const broad={Name:["A","a"],GroupCode:["X","Y"]};
          const candidates=await tupleRead(broad,5),saturated=await tupleRead(broad,2);
          assert(candidates.length===4&&
            isDeepStrictEqual(candidates.map(row=>row.id).sort((a,b)=>a-b),
              slots.slice(0,4).flat().sort((a,b)=>a-b))&&saturated.length===2&&
            saturated.every(row=>candidates.some(candidate=>isDeepStrictEqual(row,candidate))),
            "native_tuple_cross_product_limit");
          const replay=ack(await tuplePut(seeds.map(seed=>({...seed,fields:{Qty:999}}))),seeds.length);
          assert(replay.every(slot=>slot.length===0)&&isDeepStrictEqual(await tupleRead(),baseline),
            "native_tuple_no_update");
          const mixed=ack(await tuplePut([tupleSeed("A","X",999),tupleSeed("A","Z",11),
            tupleSeed("a","Y",999)]),3);
          const afterMixed=await tupleRead();
          assert(mixed[0]!.length===0&&mixed[1]!.length===1&&mixed[2]!.length===0&&
            afterMixed.length===baseline.length+1&&baseline.every(row=>
              afterMixed.some(item=>isDeepStrictEqual(item,row)))&&
            afterMixed.some(row=>row.id===mixed[1]![0]&&row.fields.Name==="A"&&
              row.fields.GroupCode==="Z"&&row.fields.Qty===11),"native_tuple_mixed_slots");
          const [left,right]=await Promise.all([
            tuplePut([tupleSeed("race","L",20),tupleSeed("race","shared",21)]),
            tuplePut([tupleSeed("race","shared",31),tupleSeed("other","shared",32)])
          ]);
          const l=ack(left,2),r=ack(right,2),shared=await exact("race","shared");
          const raceRows=await tupleRead();
          assert(l[0]!.length===1&&r[1]!.length===1&&l[1]!.length+r[0]!.length===1&&
            shared.length===1&&shared[0]!.id===(l[1]![0]??r[0]![0])&&
            shared[0]!.fields.Qty===(l[1]!.length?21:31)&&
            raceRows.length===afterMixed.length+3&&afterMixed.every(row=>
              raceRows.some(item=>isDeepStrictEqual(item,row)))&&
            raceRows.some(row=>row.id===l[0]![0]&&row.fields.Name==="race"&&row.fields.GroupCode==="L"&&row.fields.Qty===20)&&
            raceRows.some(row=>row.id===r[1]![0]&&row.fields.Name==="other"&&row.fields.GroupCode==="shared"&&row.fields.Qty===32),
            "native_tuple_concurrent_overlap");
          const compositeRequest={action:"ensure_records",documentId,tableId:tupleTable,
            keyColumnIds:["Name","GroupCode"],records:[
              {fields:{Name:"MCP",GroupCode:"X",Qty:40}},{fields:{Name:"MCP",GroupCode:"Y",Qty:41}}
            ]};
          if(qualifiedLookup){
            const compositeCreated=resultJson(await callTool(bridgeBaseUrl,"grist_add_records",compositeRequest),"native_tuple_mcp");
            const mcpRows=await tupleRead();
            assert(compositeCreated.changed===true&&compositeCreated.persistedRecordsVerified===true&&
              isDeepStrictEqual(compositeCreated.createdIndices,[0,1])&&mcpRows.length===raceRows.length+2&&
              raceRows.every(row=>mcpRows.some(item=>isDeepStrictEqual(item,row)))&&
              compositeRequest.records.every((record,index)=>mcpRows.some(row=>
                row.id===(compositeCreated.recordIds as number[])[index]&&
                Object.entries(record.fields).every(([key,value])=>row.fields[key]===value))),"native_tuple_mcp_verified");
            const replayMcp=resultJson(await callTool(bridgeBaseUrl,"grist_add_records",compositeRequest),"native_tuple_mcp_replay");
            assert(replayMcp.changed===false&&isDeepStrictEqual(replayMcp.recordIds,compositeCreated.recordIds)&&
              isDeepStrictEqual(await tupleRead(),mcpRows),"native_tuple_mcp_replay");
            const one=resultJson(await callTool(bridgeBaseUrl,"grist_add_records",{action:"ensure_record",documentId,
              tableId:tupleTable,keyColumnIds:["Name","GroupCode"],record:compositeRequest.records[0]}),"native_tuple_mcp_single");
            assert(one.changed===false&&one.recordId===(compositeCreated.recordIds as number[])[0],"native_tuple_mcp_single");
            await callToolExpectError(bridgeBaseUrl,"grist_add_records",{...compositeRequest,records:[
              {fields:{Name:"MCP",GroupCode:"X",Qty:999}},{fields:{Name:"MCP",GroupCode:"Z",Qty:42}}]});
            assert(isDeepStrictEqual(await tupleRead(),mcpRows),"native_tuple_mcp_conflict_preservation");
          }else{
            const unavailable=resultJson(await callToolExpectError(bridgeBaseUrl,"grist_add_records",compositeRequest),"native_tuple_unqualified");
            assert(unavailable.error==="Native lookup is not qualified for this deployment."&&
              isDeepStrictEqual(await tupleRead(),raceRows),"native_tuple_unqualified_preservation");
          }
          await gristApi(gristBaseUrl,apiKey,tuplePath,{method:"POST",body:JSON.stringify({
            records:[{fields:{Name:"A",GroupCode:"X",Qty:88}}]})});
          const duplicates=await exact("A","X"),beforeDuplicate=await tupleRead();
          const skipped=ack(await tuplePut([tupleSeed("A","X",999)]),1);
          assert(duplicates.length===2&&new Set(duplicates.map(row=>row.id)).size===2&&
            skipped[0]!.length===0&&isDeepStrictEqual(await tupleRead(),beforeDuplicate),
            "native_tuple_duplicate_existing");
          await callToolExpectError(bridgeBaseUrl,"grist_add_records",{action:"ensure_record",documentId,
            tableId:tupleTable,keyColumnIds:["Name","GroupCode"],record:{fields:{Name:"A",GroupCode:"X",Qty:1}}});
          assert(isDeepStrictEqual(await tupleRead(),beforeDuplicate),"native_tuple_mcp_duplicate_refusal");
          await access("viewers");
          try{
            const before=await tupleRead();
            const denied=await gristStatus(gristBaseUrl,viewerKey,tuplePath+"?noupdate=true&onmany=none",{
              method:"PUT",body:JSON.stringify({records:[tupleSeed("viewer","forbidden",1)]})});
            assert(denied===403&&isDeepStrictEqual(await tupleRead(),before),"native_tuple_viewer_refusal");
          }finally{await access(null);}
          // A direct viewer grant is not the native ACL/share metadata gate.
          // Exercise a real restricted application policy separately.
          const policy=await apply([["AddRecord","_grist_ACLResources",-1,{tableId:tupleTable,colIds:"*"}],
            ["AddRecord","_grist_ACLRules",null,{resource:-1,aclFormula:"user.Access != OWNER",permissionsText:"-R"}]]) as {retValues:number[]};
          const [resourceId,ruleId]=policy.retValues;
          assert(Number.isSafeInteger(resourceId)&&Number.isSafeInteger(ruleId),"native_tuple_policy_ids");
          try{
            const before=await tupleRead();
            await callToolExpectError(bridgeBaseUrl,"grist_add_records",compositeRequest);
            await callToolExpectError(bridgeBaseUrl,"grist_add_records",{...compositeRequest,records:[
              {fields:{Name:"Restricted",GroupCode:"X",Qty:1}},{fields:{Name:"Restricted",GroupCode:"Y",Qty:2}}]});
            assert(isDeepStrictEqual(await tupleRead(),before),"native_tuple_mcp_restricted_policy");
          }finally{await apply([["RemoveRecord","_grist_ACLRules",ruleId],["RemoveRecord","_grist_ACLResources",resourceId]]);}
          assert(isDeepStrictEqual(await gristApi(gristBaseUrl,apiKey,tuplePath.replace(/\/records$/,"/columns")),schema),
            "native_tuple_schema_preservation");
          console.log("native composite-key evidence: exact tuple reads, cross-product limit, create-only slots, race, duplicates and viewer refusal PASS");
        }finally{await apply([["RemoveTable",tupleTable]]);}
        // Native Ref identity uses row IDs, never the displayed label. Two
        // target tables intentionally share row IDs and labels.
        const leftTable="Compat_KeyLeft",rightTable="Compat_KeyRight",linkTable="Compat_KeyLinks";
        const refPath=root+"/tables/"+linkTable+"/records";
        const typedRead=async(filter?:Record<string,(string|number)[]>,limit?:number)=>
          (await gristApi(gristBaseUrl,apiKey,refPath+"?cellFormat=typed"+
            (filter?"&filter="+encodeURIComponent(JSON.stringify(filter)):"")+
            (limit===undefined?"":"&limit="+limit)) as MetaRecords).records;
        const refSeed=(left:number,right:number,code:string,qty:number)=>({
          require:{Left:left,Right:right,Code:code},fields:{Qty:qty}});
        const refPut=(records:ReturnType<typeof refSeed>[])=>
          gristApi(gristBaseUrl,apiKey,refPath+"?noupdate=true&onmany=none",
            {method:"PUT",body:JSON.stringify({records})}) as ReturnType<typeof put>;
        const typedRef=(target:string,id:number)=>["R",target,id];
        const exactRef=(left:number,right:number,code:string)=>
          typedRead({Left:[left],Right:[right],Code:[code]},2);
        const schemas=async()=>Promise.all([leftTable,rightTable,linkTable].map(tableId=>
          gristApi(gristBaseUrl,apiKey,root+"/tables/"+tableId+"/columns?hidden=true")));
        const targetRows=async()=>Promise.all([leftTable,rightTable].map(tableId=>
          gristApi(gristBaseUrl,apiKey,root+"/tables/"+tableId+"/records?cellFormat=typed")));
        await apply([["AddTable",leftTable,[{id:"Label",type:"Text"}]],
          ["AddTable",rightTable,[{id:"Label",type:"Text"}]],
          ...[leftTable,rightTable].flatMap(tableId=>[1,2,3].map(id=>
            ["AddRecord",tableId,id,{Label:"same label"}])),
          ["AddTable",linkTable,[{id:"Left",type:"Ref:"+leftTable},{id:"Right",type:"Ref:"+rightTable},
            {id:"Code",type:"Text"},{id:"Qty",type:"Int"},
            {id:"Supervisor",type:"Ref:"+rightTable},{id:"Status",type:"Choice"}]]]);
        try{
          const schema=await schemas(),targets=await targetRows();
          const seedRows=[refSeed(1,1,"A",1),refSeed(2,1,"A",2),refSeed(1,2,"A",3),refSeed(1,1,"a",4)];
          const slots=ack(await refPut(seedRows),seedRows.length),baseline=await typedRead();
          assert(baseline.length===seedRows.length&&seedRows.every((seed,index)=>
            slots[index]!.length===1&&baseline.some(row=>row.id===slots[index]![0]&&
              isDeepStrictEqual(row.fields.Left,typedRef(leftTable,seed.require.Left))&&
              isDeepStrictEqual(row.fields.Right,typedRef(rightTable,seed.require.Right))&&
              row.fields.Code===seed.require.Code&&row.fields.Qty===seed.fields.Qty)),
            "native_ref_tuple_baseline");
          for(const [index,seed] of seedRows.entries()){
            const rows=await exactRef(seed.require.Left,seed.require.Right,seed.require.Code);
            assert(rows.length===1&&rows[0]!.id===slots[index]![0]&&
              isDeepStrictEqual(rows[0],baseline.find(row=>row.id===slots[index]![0])),
              "native_ref_tuple_exact_read");
          }
          assert((await exactRef(1,3,"A")).length===0&&(await exactRef(3,1,"A")).length===0&&
            (await exactRef(1,1,"missing")).length===0,"native_ref_tuple_missing_component");
          const replay=ack(await refPut(seedRows.map(seed=>({...seed,fields:{Qty:999}}))),seedRows.length);
          assert(replay.every(slot=>slot.length===0)&&isDeepStrictEqual(await typedRead(),baseline),
            "native_ref_tuple_no_update");
          const rowId=slots[0]![0]!;
          const guard=async(expected:Record<string,string|number>,fields:Record<string,string|number>)=>{
            const result=await apply([["BulkAddOrUpdateRecord",linkTable,
              {id:[rowId],...Object.fromEntries(Object.entries(expected).map(([key,value])=>[key,[value]]))},
              Object.fromEntries(Object.entries(fields).map(([key,value])=>[key,[value]])),
              {add:false,update:true,on_many:"none"}]]) as {retValues:unknown[]};
            const slot=result.retValues?.[0] as {recordIds:number[][];addRecordIds:unknown;updateRecordIds:unknown};
            const matched=isDeepStrictEqual(slot?.recordIds,[[rowId]]);
            assert(result.retValues.length===1&&(matched||isDeepStrictEqual(slot?.recordIds,[[]]))&&
              isDeepStrictEqual(slot.addRecordIds,[])&&isDeepStrictEqual(slot.updateRecordIds,matched?[[rowId]]:[]),
              "native_ref_guard_ack");
            return matched;
          };
          const expected={Left:1,Right:1,Code:"A"};
          for(const wrong of [{...expected,Left:2},{...expected,Right:2},{...expected,Code:"a"}]){
            assert(!await guard(wrong,{Qty:99})&&isDeepStrictEqual(await typedRead(),baseline),
              "native_ref_guard_wrong_component");
          }
          const update=async(fields:Record<string,unknown>)=>
            apply([["UpdateRecord",linkTable,rowId,fields]]);
          for(const value of [0,"invalid-ref-sentinel",["E","ValueError","synthetic reference error"]]){
            await update({Left:value});
            const changed=await typedRead(),cell=changed.find(row=>row.id===rowId)?.fields.Left;
            const expectedCell=value===0?typedRef(leftTable,0):value;
            assert(Array.isArray(value)?Array.isArray(cell)&&cell[0]==="E":
              isDeepStrictEqual(cell,expectedCell),"native_ref_guard_adversarial_baseline");
            const matched=await guard(expected,{Qty:99}),after=await typedRead();
            const kind=value===0?"empty":Array.isArray(value)?"error":"invalid";
            // Do not hide the failure, but finish the independent scalar
            // probes to establish whether it is a shared lookup-index defect.
            if(matched||!isDeepStrictEqual(after,changed)){
              lookupRefutations.push("Ref:"+kind);
              console.log("native cached lookup REFUTED Ref:"+kind+
                " matched="+matched+" changed="+!isDeepStrictEqual(after,changed));
            }
            await update({Left:1,Qty:1});
            assert(isDeepStrictEqual(await typedRead(),baseline),"native_ref_guard_adversarial_restore");
          }
          const [leftWon,rightWon]=await Promise.all([
            guard(expected,{Left:3}),guard(expected,{Right:3})
          ]);
          assert(Number(leftWon)+Number(rightWon)===1&&isDeepStrictEqual(await typedRead(),
            baseline.map(row=>row.id===rowId?{...row,fields:{...row.fields,
              ...(leftWon?{Left:typedRef(leftTable,3)}:{Right:typedRef(rightTable,3)})}}:row)),
            "native_ref_guard_race");
          await update({Left:1,Right:1});
          assert(isDeepStrictEqual(await typedRead(),baseline),"native_ref_guard_restore");
          // Exercise the new bounded MCP path on the same native Ref witness.
          const request={action:"reconcile_record",documentId,tableId:linkTable,recordId:rowId,
            expected:{Left:typedRef(leftTable,1),Right:typedRef(rightTable,1),Code:"A"},
            fields:{Left:typedRef(leftTable,3),Right:typedRef(rightTable,1),Code:"A"},requireNativeMatch:true};
          if(qualifiedLookup){
            const preview=resultJson(await callTool(bridgeBaseUrl,"grist_change_records",{...request,preview:true}),"native_ref_mcp_preview");
            assert(preview.preview===true&&isDeepStrictEqual(preview.pendingChanges,[{recordId:rowId,columnIds:["Left"]}])&&
              isDeepStrictEqual(await typedRead(),baseline),"native_ref_mcp_preview");
            const changed=resultJson(await callTool(bridgeBaseUrl,"grist_change_records",request),"native_ref_mcp");
            const after=baseline.map(row=>row.id===rowId?{...row,fields:{...row.fields,Left:typedRef(leftTable,3)}}:row);
            assert(changed.nativeMatch==="matched"&&changed.persistedRecordVerified===true&&
              isDeepStrictEqual(await typedRead(),after),"native_ref_mcp_verified");
            const noop=resultJson(await callTool(bridgeBaseUrl,"grist_change_records",request),"native_ref_mcp_noop");
            assert(noop.changed===false&&noop.nativeMatch==="not_dispatched","native_ref_mcp_noop");
            for(const bad of [typedRef(rightTable,2),typedRef(leftTable,0),typedRef(leftTable,2147483648),2]){
              await callToolExpectError(bridgeBaseUrl,"grist_change_records",{...request,fields:{...request.fields,Left:bad}});
              assert(isDeepStrictEqual(await typedRead(),after),"native_ref_mcp_bad_target_preservation");
            }
            const secondId=slots[1]![0]!;
            const batch={action:"reconcile_records",documentId,tableId:linkTable,requireNativeMatch:true,records:[
              {recordId:secondId,expected:{Left:typedRef(leftTable,2),Qty:2},fields:{Left:typedRef(leftTable,2),Qty:12}},
              {recordId:rowId,expected:{Left:typedRef(leftTable,3)},fields:{Left:typedRef(leftTable,1)}}]};
            const result=resultJson(await callTool(bridgeBaseUrl,"grist_change_records",batch),"native_ref_batch_mcp");
            assert(result.nativeMatch==="matched"&&result.persistedRecordsVerified===true&&
              isDeepStrictEqual(result.updatedRecordIds,[secondId,rowId])&&
              isDeepStrictEqual(await typedRead(),baseline.map(row=>row.id===secondId?{...row,fields:{...row.fields,Qty:12}}:row)),
              "native_ref_batch_mcp_verified");
            await apply([["UpdateRecord",linkTable,secondId,{Qty:2}]]);
          }else{
            const unavailable=resultJson(await callToolExpectError(bridgeBaseUrl,"grist_change_records",request),"native_ref_mcp_unqualified");
            assert(unavailable.error==="Native lookup is not qualified for this deployment.","native_ref_mcp_unqualified_reason");
          }
          assert(isDeepStrictEqual(await typedRead(),baseline)&&isDeepStrictEqual(await schemas(),schema)&&
            isDeepStrictEqual(await targetRows(),targets),"native_ref_mcp_preservation");
          const composite={action:"ensure_records",documentId,tableId:linkTable,keyColumnIds:["Left","Right","Code"],records:[
            {fields:{Left:typedRef(leftTable,1),Right:typedRef(rightTable,3),Code:"mcp",Qty:31,
              Supervisor:typedRef(rightTable,2),Status:"Pending"}},
            {fields:{Left:typedRef(leftTable,3),Right:typedRef(rightTable,1),Code:"mcp",Qty:32,
              Supervisor:typedRef(rightTable,3),Status:"Done"}}
          ]};
          if(qualifiedLookup){
            const preview=resultJson(await callTool(bridgeBaseUrl,"grist_add_records",{...composite,preview:true}),"native_ref_seed_preview");
            assert(isDeepStrictEqual(preview,{documentId,tableId:linkTable,preview:true,
              recordIds:[null,null],pendingCreationIndices:[0,1]})&&
              isDeepStrictEqual(await typedRead(),baseline),"native_ref_seed_preview_preservation");
            const created=resultJson(await callTool(bridgeBaseUrl,"grist_add_records",composite),"native_ref_seed_mcp");
            const after=await typedRead();
            assert(created.changed===true&&created.persistedRecordsVerified===true&&
              isDeepStrictEqual(created.createdIndices,[0,1])&&after.length===baseline.length+2&&
              baseline.every(row=>after.some(candidate=>isDeepStrictEqual(row,candidate)))&&
              composite.records.every((record,index)=>after.some(row=>row.id===(created.recordIds as number[])[index]&&
                Object.entries(record.fields).every(([key,value])=>isDeepStrictEqual(row.fields[key],value)))),"native_ref_seed_mcp_verified");
            const repeat=resultJson(await callTool(bridgeBaseUrl,"grist_add_records",composite),"native_ref_seed_mcp_repeat");
            assert(repeat.changed===false&&isDeepStrictEqual(repeat.recordIds,created.recordIds),"native_ref_seed_mcp_repeat");
            for(const bad of [typedRef(rightTable,1),typedRef(leftTable,0),typedRef(leftTable,2147483648),1]){
              await callToolExpectError(bridgeBaseUrl,"grist_add_records",{...composite,records:[
                {...composite.records[0],fields:{...composite.records[0]!.fields,Left:bad}},composite.records[1]]});
            }
            for(const bad of [typedRef(leftTable,2),typedRef(rightTable,0),typedRef(rightTable,2147483648),2]){
              await callToolExpectError(bridgeBaseUrl,"grist_add_records",{...composite,records:[
                {...composite.records[0],fields:{...composite.records[0]!.fields,Code:"invalid-payload",Supervisor:bad}},
                composite.records[1]]});
            }
            for(const fields of [{Qty:99},{Status:"Other"},{Supervisor:typedRef(rightTable,1)}]){
              await callToolExpectError(bridgeBaseUrl,"grist_add_records",{...composite,records:[
                {...composite.records[0],fields:{...composite.records[0]!.fields,...fields}},composite.records[1]]});
            }
            await callToolExpectError(bridgeBaseUrl,"grist_add_records",{...composite,records:[
              {...composite.records[0],fields:{...composite.records[0]!.fields,Code:"invalid-status",Status:1}},
              composite.records[1]]});
            assert(isDeepStrictEqual(await typedRead(),after),"native_ref_seed_mcp_refusal_preservation");
            await apply([["BulkRemoveRecord",linkTable,created.recordIds]]);
          }else{
            for(const input of [composite,{...composite,preview:true}]){
              const unavailable=resultJson(await callToolExpectError(bridgeBaseUrl,"grist_add_records",input),"native_ref_seed_mcp_unqualified");
              assert(unavailable.error==="Native lookup is not qualified for this deployment.","native_ref_seed_mcp_unqualified_reason");
            }
          }
          assert(isDeepStrictEqual(await typedRead(),baseline)&&isDeepStrictEqual(await schemas(),schema)&&
            isDeepStrictEqual(await targetRows(),targets),"native_ref_seed_mcp_preservation");
          const [lResult,rResult]=await Promise.all([
            refPut([refSeed(3,1,"race",10),refSeed(3,3,"race",11)]),
            refPut([refSeed(3,3,"race",21),refSeed(1,3,"race",22)])
          ]);
          const l=ack(lResult,2),r=ack(rResult,2),shared=await exactRef(3,3,"race"),afterRace=await typedRead();
          assert(l[0]!.length===1&&r[1]!.length===1&&l[1]!.length+r[0]!.length===1&&
            shared.length===1&&shared[0]!.id===(l[1]![0]??r[0]![0])&&
            shared[0]!.fields.Qty===(l[1]!.length?11:21)&&
            afterRace.length===baseline.length+3&&baseline.every(row=>
              afterRace.some(candidate=>isDeepStrictEqual(row,candidate)))&&
            (await exactRef(3,1,"race"))[0]?.id===l[0]![0]&&
            (await exactRef(1,3,"race"))[0]?.id===r[1]![0],
            "native_ref_tuple_race");
          await apply([["AddRecord",linkTable,null,{Left:1,Right:1,Code:"A",Qty:88}]]);
          const duplicates=await exactRef(1,1,"A"),beforeDuplicate=await typedRead();
          const skip=ack(await refPut([refSeed(1,1,"A",999)]),1);
          assert(duplicates.length===2&&new Set(duplicates.map(row=>row.id)).size===2&&
            skip[0]!.length===0&&isDeepStrictEqual(await typedRead(),beforeDuplicate),
            "native_ref_tuple_duplicate");
          assert(isDeepStrictEqual(await targetRows(),targets)&&isDeepStrictEqual(await schemas(),schema),
            "native_ref_target_and_schema_preservation");
          console.log("native Ref identity evidence: typed tuple reads, exact guards, invalid/error/empty skips, no-add and create-only races, duplicates and target preservation PASS");
        }finally{await apply([["RemoveTable",linkTable],["RemoveTable",leftTable],["RemoveTable",rightTable]]);}


      } finally { await apply([["RemoveTable",table]]); }
    }

    // Bounded Text conjunction: native exact matching and the actual MCP path.
    {
      const matchDoc=createdDocumentId(resultJson(await callTool(bridgeBaseUrl,"grist_add_structure",{
        action:"create_document",workspaceId,name:"Compatibility Native Text Match"}),"native_text_match_doc"),"create_document");
      const table="Compat_NativeTextMatch";
      const root="/api/docs/"+encodeURIComponent(matchDoc),path=root+"/tables/"+table+"/records";
      const apply=(actions:unknown[][])=>gristApi(gristBaseUrl,apiKey,root+"/apply",
        {method:"POST",body:JSON.stringify(actions)});
      const read=async()=>(await gristApi(gristBaseUrl,apiKey,path+"?cellFormat=typed") as MetaRecords).records;
      const columns=()=>gristApi(gristBaseUrl,apiKey,path.replace(/\/records$/,"/columns"));
      const action=(ids:number[],old:string[],desired:string[])=>["BulkAddOrUpdateRecord",table,
        {id:ids,Value:old},{Value:desired},{add:false,update:true,on_many:"none"}];
      const runActions=async(entries:{ids:number[];action:unknown[]}[])=>{
        const native=await apply(entries.map(entry=>entry.action)) as {retValues:unknown[]};
        assert(Array.isArray(native.retValues)&&native.retValues.length===entries.length,"native_text_match_ack");
        return entries.map(({ids},index)=>{
          const ack=native.retValues[index] as {recordIds:number[][];addRecordIds:unknown;updateRecordIds:number[][]};
          assert(Array.isArray(ack?.recordIds)&&ack.recordIds.length===ids.length&&
            ack.recordIds.every((slot,i)=>Array.isArray(slot)&&(slot.length===0||slot.length===1&&slot[0]===ids[i]))&&
            isDeepStrictEqual(ack.addRecordIds,[])&&
            isDeepStrictEqual(ack.updateRecordIds,ack.recordIds.filter(slot=>slot.length===1)),"native_text_match_slots");
          return ack.recordIds;
        });
      };
      const run=async(ids:number[],old:string[],desired:string[])=>
        (await runActions([{ids,action:action(ids,old,desired)}]))[0]!;
      const request=(recordId:number,old:string,desired:string)=>({action:"reconcile_record",documentId:matchDoc,
        tableId:table,recordId,expected:{Value:old},fields:{Value:desired},requireNativeMatch:true});
      const keys=["A","a"," A","A ","é","e\u0301","001","1","true",""," "],ids=keys.map((_k,i)=>i+1);
      const next=ids.map(i=>i%2===0?" 00"+i:"é-"+i);
      await apply([["AddTable",table,[{id:"Value",type:"Text"},{id:"Untouched",type:"Text"}]],
        ...keys.map((key,i)=>["AddRecord",table,i+1,{Value:key,Untouched:"sentinel-"+i}])]);
      try{
        const before=await read(),schema=await columns();
        assert(before.length===ids.length&&before.every(row=>row.fields.Value===keys[row.id-1]),"native_text_match_fixture");
        const wrong=keys.map((_key,i)=>keys[(i+1)%keys.length]!);
        assert((await run(ids,wrong,next)).every(slot=>slot.length===0)&&
          isDeepStrictEqual(await read(),before),"native_text_match_wrong_text");
        assert(isDeepStrictEqual(await run(ids,keys,next),ids.map(id=>[id]))&&
          isDeepStrictEqual(await read(),before.map(row=>({...row,fields:{...row.fields,Value:next[row.id-1]}}))),
          "native_text_match_exact");
        const afterExact=await read();
        assert(isDeepStrictEqual(await run([999],["absent"],["must-not-add"]),[[]])&&
          isDeepStrictEqual(await read(),afterExact),"native_text_match_no_add");
        await apply([["UpdateRecord",table,1,{Value:""}]]);
        const empty=await read();
        assert(empty.find(row=>row.id===1)?.fields.Value==="","native_text_match_empty_fixture");
        const [one,two]=await Promise.all([run([1],[""],["left"]),run([1],[""],["right"])]);
        assert(one[0]!.length+two[0]!.length===1&&isDeepStrictEqual(await read(),
          empty.map(row=>row.id===1?{...row,fields:{...row.fields,Value:one[0]!.length?"left":"right"}}:row)),
          "native_text_match_single_winner");
        await apply([["UpdateRecord",table,1,{Value:null}]]);
        const nullState=await read();
        assert(nullState.find(row=>row.id===1)?.fields.Value===null&&
          isDeepStrictEqual(await run([1],[""],["must-not-write"]),[[]])&&
          isDeepStrictEqual(await read(),nullState),"native_text_match_null_not_empty");
        // Prime the exact native row-ID + Text lookup before the error.
        await apply([["UpdateRecord",table,1,{Value:"cache-prime"}]]);
        assert(isDeepStrictEqual(await run([1],["cache-prime"],["cache-prime"]),[[1]]),"native_text_cache_prime");
        await apply([["UpdateRecord",table,1,{Value:["E","ValueError","synthetic error"]}]]);
        const cachedErrorState=await read();
        const cachedSlots=await run([1],["cache-prime"],["cache-must-not-write"]);
        const cachedAfter=await read();
        if(!isDeepStrictEqual(cachedSlots,[[]])||!isDeepStrictEqual(cachedAfter,cachedErrorState)){
          lookupRefutations.push("Text:error");
          console.log("native cached lookup REFUTED Text:error matched="+
            isDeepStrictEqual(cachedSlots,[[1]])+" changed="+!isDeepStrictEqual(cachedAfter,cachedErrorState));
        }
        // Restore the error for the original negative control below.
        await apply([["UpdateRecord",table,1,{Value:["E","ValueError","synthetic error"]}]]);
        const errorState=await read(),errorValue=errorState.find(row=>row.id===1)?.fields.Value;
        assert(Array.isArray(errorValue)&&errorValue[0]==="E"&&
          isDeepStrictEqual(await run([1],["synthetic error"],["must-not-write"]),[[]])&&
          isDeepStrictEqual(await read(),errorState),"native_text_match_error_not_string");
        await apply([["UpdateRecord",table,1,{Value:"restored"}]]);
        const snapshot=await read();
        if(qualifiedLookup){
          const changed=resultJson(await callTool(bridgeBaseUrl,"grist_change_records",request(1,"restored","done")),"native_text_match_mcp");
          assert(changed.changed===true&&changed.persistedRecordVerified===true&&changed.nativeMatch==="matched"&&
            isDeepStrictEqual(await read(),snapshot.map(row=>row.id===1?{...row,fields:{...row.fields,Value:"done"}}:row)),
            "native_text_match_mcp_changed");
          const noop=resultJson(await callTool(bridgeBaseUrl,"grist_change_records",request(1,"restored","done")),"native_text_match_noop");
          assert(noop.changed===false&&noop.nativeMatch==="not_dispatched"&&noop.persistedRecordVerified===true,"native_text_match_mcp_noop");
        }else{
          for(const preview of [false,true]){
            const unavailable=resultJson(await callToolExpectError(bridgeBaseUrl,"grist_change_records",
              {...request(1,"restored","done"),...(preview?{preview:true}:{})}),"native_text_unqualified");
            assert(unavailable.error==="Native lookup is not qualified for this deployment."&&
              isDeepStrictEqual(await read(),snapshot),"native_text_unqualified_preservation");
          }
          // Establish the subsequent direct-native fixture baseline without Gia.
          await apply([["UpdateRecord",table,1,{Value:"done"}]]);
        }
        const desired=await read();
        await callToolExpectError(bridgeBaseUrl,"grist_change_records",request(1,"restored","different"));
        assert(isDeepStrictEqual(await read(),desired),"native_text_match_mcp_conflict_preservation");
        // Mixed matching must retain explicit request-slot identity, including a
        // skipped middle slot and non-sorted matched row IDs. No row is added.
        assert(isDeepStrictEqual(await run([3,1,2],[next[2]!,"wrong",next[1]!],
          ["batch-3","must-not-write","batch-2"]),[[3],[],[2]])&&
          isDeepStrictEqual(await read(),desired.map(row=>row.id===2||row.id===3?
            {...row,fields:{...row.fields,Value:"batch-"+row.id}}:row)),
          "native_text_match_mixed_slots");
        await apply([["BulkUpdateRecord",table,[2,3],{Value:[next[1]!,next[2]!]}]]);
        assert(isDeepStrictEqual(await read(),desired),"native_text_match_mixed_restore");

        // One native request can contain different guard/changed-field shapes.
        // Observe match, skip, match and exact untouched values across actions.
        const mixedBundle=await runActions([
          {ids:[1],action:action([1],["done"],["bundle-1"])},
          {ids:[2],action:["BulkAddOrUpdateRecord",table,{id:[2],Value:[next[1]!],Untouched:["wrong"]},
            {Value:["must-not-write"]},{add:false,update:true,on_many:"none"}]},
          {ids:[3],action:["BulkAddOrUpdateRecord",table,{id:[3],Value:[next[2]!],Untouched:["sentinel-2"]},
            {Untouched:["bundle-3"]},{add:false,update:true,on_many:"none"}]}
        ]);
        assert(isDeepStrictEqual(mixedBundle,[[[1]],[[]],[[3]]])&&
          isDeepStrictEqual(await read(),desired.map(row=>row.id===1?{...row,fields:{...row.fields,Value:"bundle-1"}}:
            row.id===3?{...row,fields:{...row.fields,Untouched:"bundle-3"}}:row))&&
          isDeepStrictEqual(await columns(),schema),"native_text_match_heterogeneous_bundle");
        await apply([["UpdateRecord",table,1,{Value:"done"}],["UpdateRecord",table,3,{Untouched:"sentinel-2"}]]);
        assert(isDeepStrictEqual(await read(),desired),"native_text_match_bundle_restore");

        // Exercise the real grouped MCP path, including a no-op row and replay.
        const conditionalBatch={action:"reconcile_records",documentId:matchDoc,tableId:table,requireNativeMatch:true,
          records:[
            {recordId:2,expected:{Value:next[1]!,Untouched:"sentinel-1"},fields:{Value:"mcp-batch-2",Untouched:"sentinel-1"}},
            {recordId:1,expected:{Value:"done",Untouched:"sentinel-0"},fields:{Value:"done",Untouched:"mcp-batch-1"}},
            {recordId:3,expected:{Value:next[2]!},fields:{Value:next[2]!}}
          ]};
        if(qualifiedLookup){
          const preview=resultJson(await callTool(bridgeBaseUrl,"grist_change_records",{...conditionalBatch,preview:true}),"native_conditional_batch_preview");
          assert(preview.preview===true&&isDeepStrictEqual(preview.pendingChanges,[
            {recordId:2,columnIds:["Value"]},{recordId:1,columnIds:["Untouched"]}])&&
            isDeepStrictEqual(await read(),desired),"native_conditional_batch_preview");
          const batchResult=resultJson(await callTool(bridgeBaseUrl,"grist_change_records",conditionalBatch),"native_conditional_batch_mcp");
          assert(batchResult.changed===true&&batchResult.nativeMatch==="matched"&&batchResult.persistedRecordsVerified===true&&
            isDeepStrictEqual(batchResult.updatedRecordIds,[2,1])&&isDeepStrictEqual(batchResult.recordIds,[2,1,3])&&
            isDeepStrictEqual(await read(),desired.map(row=>row.id===1?{...row,fields:{...row.fields,Untouched:"mcp-batch-1"}}:
              row.id===2?{...row,fields:{...row.fields,Value:"mcp-batch-2"}}:row))&&
            isDeepStrictEqual(await columns(),schema),"native_conditional_batch_mcp_verified");
          const batchNoop=resultJson(await callTool(bridgeBaseUrl,"grist_change_records",conditionalBatch),"native_conditional_batch_replay");
          assert(batchNoop.changed===false&&batchNoop.nativeMatch==="not_dispatched"&&
            isDeepStrictEqual(batchNoop.updatedRecordIds,[]),"native_conditional_batch_replay");
          await apply([["UpdateRecord",table,1,{Untouched:"sentinel-0"}],["UpdateRecord",table,2,{Value:next[1]!}]]);
          assert(isDeepStrictEqual(await read(),desired),"native_conditional_batch_mcp_restore");

        }else{
          for(const preview of [false,true]){
            const unavailable=resultJson(await callToolExpectError(bridgeBaseUrl,"grist_change_records",
              {...conditionalBatch,...(preview?{preview:true}:{})}),"native_batch_unqualified");
            assert(unavailable.error==="Native lookup is not qualified for this deployment."&&
              isDeepStrictEqual(await read(),desired),"native_batch_unqualified_preservation");
          }
        }
        // Row 1 was seeded at zero-based index 0. Check the baseline before testing the guard.
        assert(desired.find(row=>row.id===1)?.fields.Untouched==="sentinel-0","native_text_conjunction_baseline");
        // A guard that is already desired must still be a native condition.
        const conjunctive=async(required:Record<string,string>,patch:Record<string,string>)=>{
          const [slots]=await runActions([{ids:[1],action:["BulkAddOrUpdateRecord",table,
            {id:[1],...Object.fromEntries(Object.entries(required).map(([key,value])=>[key,[value]]))},
            Object.fromEntries(Object.entries(patch).map(([key,value])=>[key,[value]])),
            {add:false,update:true,on_many:"none"}]}]);
          return slots![0]!.length===1;
        };
        assert(!await conjunctive({Value:"done",Untouched:"wrong"},{Value:"must-not-write"})&&
          !await conjunctive({Value:"wrong",Untouched:"sentinel-0"},{Value:"must-not-write"})&&
          isDeepStrictEqual(await read(),desired),"native_text_conjunction_mismatch");
        const required={Value:"done",Untouched:"sentinel-0"};
        const [valueWon,guardWon]=await Promise.all([
          conjunctive(required,{Value:"race-value"}),conjunctive(required,{Untouched:"race-guard"})
        ]);
        assert(Number(valueWon)+Number(guardWon)===1&&
          isDeepStrictEqual(await read(),desired.map(row=>row.id===1?{...row,fields:{...row.fields,
            ...(valueWon?{Value:"race-value"}:{Untouched:"race-guard"})}}:row)),
          "native_text_conjunction_race");
        await apply([["UpdateRecord",table,1,required]]);
        const matrixRequest={...request(1,"done","conjunctive"),expected:{Value:"done",Untouched:"old-guard"},
          fields:{Value:"conjunctive",Untouched:"sentinel-0"}};
        if(qualifiedLookup){
          const matrix=resultJson(await callTool(bridgeBaseUrl,"grist_change_records",matrixRequest),"native_text_conjunction_mcp");
          assert(matrix.changed===true&&matrix.nativeMatch==="matched"&&matrix.persistedRecordVerified===true&&
            isDeepStrictEqual(await read(),desired.map(row=>row.id===1?{...row,fields:{...row.fields,Value:"conjunctive"}}:row)),
            "native_text_conjunction_mcp_verified");
          const matrixNoop=resultJson(await callTool(bridgeBaseUrl,"grist_change_records",matrixRequest),"native_text_conjunction_noop");
          assert(matrixNoop.changed===false&&matrixNoop.nativeMatch==="not_dispatched","native_text_conjunction_noop_wrong");
        }else{
          await callToolExpectError(bridgeBaseUrl,"grist_change_records",matrixRequest);
          assert(isDeepStrictEqual(await read(),desired),"native_matrix_unqualified_preservation");
        }
        await apply([["UpdateRecord",table,1,required]]);
        assert(isDeepStrictEqual(await read(),desired),"native_text_conjunction_fixture_restore");
        const last=ids[ids.length-1]!;
        await apply([["RemoveRecord",table,last],["AddRecord",table,last,{Value:"replacement",Untouched:"replacement"}]]);
        const replacement=await read();
        assert(isDeepStrictEqual(await run([last],[next[last-1]!],["must-not-write"]),[[]])&&
          isDeepStrictEqual(await read(),replacement),"native_text_match_reused_id");
        const added=await apply([["AddRecord","_grist_ACLResources",-1,{tableId:table,colIds:"*"}],
          ["AddRecord","_grist_ACLRules",null,{resource:-1,aclFormula:"user.Access != OWNER",permissionsText:"-R"}]]) as {retValues:number[]};
        const [resourceId,ruleId]=added.retValues;
        assert(Number.isSafeInteger(resourceId)&&Number.isSafeInteger(ruleId),"native_text_match_acl_ids");
        try{
          await callToolExpectError(bridgeBaseUrl,"grist_change_records",request(1,"done","denied-by-gia"));
          await callToolExpectError(bridgeBaseUrl,"grist_change_records",conditionalBatch);
          assert(isDeepStrictEqual(await read(),replacement),"native_text_match_protected_policy");
        }finally{await apply([["RemoveRecord","_grist_ACLRules",ruleId],["RemoveRecord","_grist_ACLResources",resourceId]]);}
        const viewer="compat-native-text-match-viewer@example.invalid";
        const viewerKey=await createTestApiKey(gristBaseUrl,viewer,"Native text match viewer");
        const access=(role:string|null)=>gristApi(gristBaseUrl,apiKey,root+"/access",{
          method:"PATCH",body:JSON.stringify({delta:{users:{[viewer]:role}}})});
        await access("viewers");
        try{
          const denied=await gristStatus(gristBaseUrl,viewerKey,root+"/apply",{
            method:"POST",body:JSON.stringify([action([1],["done"],["denied"])])});
          assert(denied===403&&isDeepStrictEqual(await read(),replacement),"native_text_match_viewer_refusal");
        }finally{await access(null);}
        assert(isDeepStrictEqual(await columns(),schema),"native_text_match_schema_preservation");
        // Qualify native scalar predicates independently of the MCP adapter.
        // Grist lookup converts inputs to native column types; exact typed
        // readback and adversarial stored values are the oracle, not JS coercion.
        const scalarTable="Compat_NativeScalarMatch";
        const scalarPath=root+"/tables/"+scalarTable;
        const scalarRead=async()=>(await gristApi(gristBaseUrl,apiKey,
          scalarPath+"/records?cellFormat=typed") as MetaRecords).records;
        const scalarColumns=()=>gristApi(gristBaseUrl,apiKey,scalarPath+"/columns");
        const initial={Status:"Ready",Flag:false,Count:-2147483648,Amount:1.25,Payload:"keep"};
        const changes=[
          {columnId:"Status",type:"Choice",old:initial.Status,next:"Done",wrong:"ready"},
          {columnId:"Flag",type:"Bool",old:initial.Flag,next:true,wrong:true},
          {columnId:"Count",type:"Int",old:initial.Count,next:2147483647,wrong:-2147483647},
          {columnId:"Amount",type:"Numeric",old:initial.Amount,next:-2.5,wrong:1.2500000000000002}
        ];
        await apply([["AddTable",scalarTable,[...changes.map(c=>({id:c.columnId,type:c.type})),
          {id:"Payload",type:"Text"}]],["AddRecord",scalarTable,1,initial]]);
        try {
          const scalarSchema=await scalarColumns(),baseline=await scalarRead();
          assert(baseline.length===1&&baseline[0]!.id===1&&Object.entries(initial).every(
            ([key,value])=>isDeepStrictEqual(baseline[0]!.fields[key],value)),"native_scalar_match_baseline");
          const update=async(fields:Record<string,unknown>)=>apply([["UpdateRecord",scalarTable,1,fields]]);
          const scalarMatch=async(expected:Record<string,unknown>,patch:Record<string,unknown>)=>{
            const slots=(await runActions([{ids:[1],action:["BulkAddOrUpdateRecord",scalarTable,
              {id:[1],...Object.fromEntries(Object.entries(expected).map(([key,value])=>[key,[value]]))},
              Object.fromEntries(Object.entries(patch).map(([key,value])=>[key,[value]])),
              {add:false,update:true,on_many:"none"}]}]))[0]!;
            return slots[0]!.length===1;
          };
          const expectedRow=(patch:Record<string,unknown>)=>baseline.map(row=>
            ({...row,fields:{...row.fields,...patch}}));
          for(const {columnId,type,old,next,wrong} of changes){
            assert(!await scalarMatch({[columnId]:wrong,Payload:"keep"},{Payload:"must-not-write"})&&
              isDeepStrictEqual(await scalarRead(),baseline),"native_scalar_wrong_"+type);
            assert(await scalarMatch({[columnId]:old,Payload:"keep"},{[columnId]:next})&&
              isDeepStrictEqual(await scalarRead(),expectedRow({[columnId]:next})),"native_scalar_match_"+type);
            assert(await scalarMatch({[columnId]:next,Payload:"keep"},{[columnId]:old})&&
              isDeepStrictEqual(await scalarRead(),baseline),"native_scalar_reverse_"+type);
            // Use the identical cached lookup shape before and after the
            // transition to an error. A new lookup shape misses stale indexes.
            const cached={[columnId]:old,Payload:"keep"};
            assert(await scalarMatch(cached,{Payload:"keep"})&&
              isDeepStrictEqual(await scalarRead(),baseline),"native_scalar_cache_prime_"+type);
            await update({[columnId]:["E","ValueError","synthetic scalar error"]});
            const errorState=await scalarRead(),errorCell=errorState[0]?.fields[columnId];
            assert(Array.isArray(errorCell)&&errorCell[0]==="E","native_scalar_error_baseline_"+type);
            const matched=await scalarMatch(cached,{Payload:"must-not-write"}),afterError=await scalarRead();
            if(matched||!isDeepStrictEqual(afterError,errorState)){
              lookupRefutations.push(type+":error");
              console.log("native cached lookup REFUTED "+type+":error"+
                " matched="+matched+" changed="+!isDeepStrictEqual(afterError,errorState));
            }
            // Retain the prior independently shaped negative control.
            assert(!await scalarMatch({[columnId]:old},{Payload:"must-not-write"})&&
              isDeepStrictEqual(await scalarRead(),afterError),"native_scalar_error_"+type);
            await update({[columnId]:old,Payload:"keep"});
            // Choice accepts arbitrary text; the other scalar types have
            // genuinely invalid textual values in native storage.
            if(type!=="Choice"){
              await update({[columnId]:"invalid-scalar-sentinel"});
              const invalid=await scalarRead();
              assert(invalid[0]?.fields[columnId]==="invalid-scalar-sentinel"&&
                !await scalarMatch({[columnId]:old},{Payload:"must-not-write"})&&
                isDeepStrictEqual(await scalarRead(),invalid),"native_scalar_invalid_"+type);
              await update({[columnId]:old});
            }
            // Native Bool input conversion maps null to false, not a null
            // stored value. Do not treat that conversion as a negative control.
            if(type!=="Bool"){
              await update({[columnId]:null});
              const empty=await scalarRead();
              assert(empty[0]?.fields[columnId]===null&&
                !await scalarMatch({[columnId]:old},{Payload:"must-not-write"})&&
                isDeepStrictEqual(await scalarRead(),empty),"native_scalar_null_"+type);
              await update({[columnId]:old});
            }
            assert(isDeepStrictEqual(await scalarRead(),baseline),"native_scalar_restore_"+type);
          }
          // A single conjunction includes differently typed guards. Two
          // competing changes to guarded fields cannot both match it.
          const [flagWon,countWon]=await Promise.all([
            scalarMatch(initial,{Flag:true}),scalarMatch(initial,{Count:42})
          ]);
          assert(Number(flagWon)+Number(countWon)===1&&
            isDeepStrictEqual(await scalarRead(),expectedRow(flagWon?{Flag:true}:{Count:42})),
            "native_scalar_conjunction_race");
          await update(initial);
          assert(isDeepStrictEqual(await scalarRead(),baseline)&&
            isDeepStrictEqual(await scalarColumns(),scalarSchema),"native_scalar_schema_restore");
          // The same native scalar domains through the actual MCP path.
          const singleRequest={action:"reconcile_record",documentId:matchDoc,tableId:scalarTable,
            recordId:1,expected:initial,fields:{...initial,Status:"Done",Flag:true,Count:2147483647,Amount:-2.5},
            requireNativeMatch:true};
          if(qualifiedLookup){
            const scalarPreview=resultJson(await callTool(bridgeBaseUrl,"grist_change_records",{...singleRequest,preview:true}),"native_scalar_mcp_preview");
            assert(scalarPreview.preview===true&&isDeepStrictEqual(scalarPreview.pendingChanges,[
              {recordId:1,columnIds:["Amount","Count","Flag","Status"]}])&&
              isDeepStrictEqual(await scalarRead(),baseline),"native_scalar_mcp_preview");
            const scalarResult=resultJson(await callTool(bridgeBaseUrl,"grist_change_records",singleRequest),"native_scalar_mcp");
            assert(scalarResult.changed===true&&scalarResult.nativeMatch==="matched"&&scalarResult.persistedRecordVerified===true&&
              isDeepStrictEqual(await scalarRead(),expectedRow(singleRequest.fields)),"native_scalar_mcp_verified");
            const scalarNoop=resultJson(await callTool(bridgeBaseUrl,"grist_change_records",singleRequest),"native_scalar_mcp_replay");
            assert(scalarNoop.changed===false&&scalarNoop.nativeMatch==="not_dispatched","native_scalar_mcp_replay");
            await callToolExpectError(bridgeBaseUrl,"grist_change_records",{...singleRequest,expected:singleRequest.fields,
              fields:{...singleRequest.fields,Count:2147483648}});
            assert(isDeepStrictEqual(await scalarRead(),expectedRow(singleRequest.fields)),"native_scalar_mcp_int_bound");
            // Two independently shaped sparse rows, including a mixed guard and
            // an already-desired field. Keep native request order non-sorted.
            await apply([["AddRecord",scalarTable,2,{...initial,Payload:"second"}]]);
            const batchBefore=await scalarRead();
            const scalarBatch={action:"reconcile_records",documentId:matchDoc,tableId:scalarTable,requireNativeMatch:true,
              records:[{recordId:2,expected:{Flag:false,Amount:1.25},fields:{Flag:true,Amount:1.25}},
                {recordId:1,expected:{Status:"Done",Count:2147483647},fields:{Status:"Ready",Count:-2147483648}}]};
            const scalarBatchResult=resultJson(await callTool(bridgeBaseUrl,"grist_change_records",scalarBatch),"native_scalar_batch_mcp");
            assert(scalarBatchResult.nativeMatch==="matched"&&scalarBatchResult.persistedRecordsVerified===true&&
              isDeepStrictEqual(scalarBatchResult.updatedRecordIds,[2,1])&&
              isDeepStrictEqual(await scalarRead(),batchBefore.map(row=>({...row,fields:{...row.fields,
                ...(row.id===2?{Flag:true}:{Status:"Ready",Count:-2147483648})}}))),"native_scalar_batch_mcp_verified");
            const scalarBatchNoop=resultJson(await callTool(bridgeBaseUrl,"grist_change_records",scalarBatch),"native_scalar_batch_mcp_replay");
            assert(scalarBatchNoop.changed===false&&scalarBatchNoop.nativeMatch==="not_dispatched","native_scalar_batch_mcp_replay");
            await apply([["RemoveRecord",scalarTable,2],["UpdateRecord",scalarTable,1,initial]]);
            assert(isDeepStrictEqual(await scalarRead(),baseline)&&isDeepStrictEqual(await scalarColumns(),scalarSchema),
              "native_scalar_mcp_restore");
            console.log("native conditional scalar evidence: Choice/Bool/Int/Numeric exact matching, invalid/error/null controls, sparse writes, mixed conjunction and MCP single/batch PASS");
          }else{
            for(const preview of [false,true]){
              const unavailable=resultJson(await callToolExpectError(bridgeBaseUrl,"grist_change_records",
                {...singleRequest,...(preview?{preview:true}:{})}),"native_scalar_unqualified");
              assert(unavailable.error==="Native lookup is not qualified for this deployment."&&
                isDeepStrictEqual(await scalarRead(),baseline),"native_scalar_unqualified_preservation");
            }
          }
        }finally{await apply([["RemoveTable",scalarTable]]);}

        // Keep the refutation as a regression, not a qualification of these
        // engine versions. Every explicit native MCP write is blocked above.
        const expectedRefutations=refutedLookup?["Ref:error","Text:error","Choice:error","Bool:error","Int:error","Numeric:error"]:[];
        assert(isDeepStrictEqual(lookupRefutations,expectedRefutations),
          "native_cached_lookup_evidence_changed:"+lookupRefutations.join(","));
        console.log(refutedLookup?"native lookup REFUTED; MCP fail-closed refusal verified":
          "native conditional lookup: cached error transitions and MCP verified/no-op PASS");
      }finally{await apply([["RemoveTable",table]]);}
    }

    // Long valid Unicode seed keys exceed ordinary HTTP request-target budgets.
    // Exercise the actual MCP path, native read equivalence and ACL visibility.
    {
      const table="Compat_LongRecordFilters";
      const root="/api/docs/"+encodeURIComponent(documentId);
      const path=root+"/tables/"+table+"/records";
      const apply=(actions:unknown[][])=>gristApi(gristBaseUrl,apiKey,root+"/apply",
        {method:"POST",body:JSON.stringify(actions)});
      const keys=Array.from({length:16},(_,i)=>"漢".repeat(126)+String(i).padStart(2,"0"));
      const filter={Name:keys};
      assert(encodeURIComponent(JSON.stringify(filter)).length>16000,"native_long_filter_fixture_size");
      const records=keys.map((Name,i)=>({fields:{Name,Qty:i,Mask:i%2===0}}));
      const seed={action:"ensure_records",documentId,tableId:table,keyColumnId:"Name",records};
      const post=(body:unknown,key=apiKey)=>gristApi(gristBaseUrl,key,path+"/list",{
        method:"POST",body:JSON.stringify(body)});
      const get=(selected:string[],key=apiKey)=>gristApi(gristBaseUrl,key,path+
        "?filter="+encodeURIComponent(JSON.stringify({Name:selected}))+"&sort=-Qty,Name&limit=2&hidden=false&cellFormat=typed");
      await apply([["AddTable",table,[{id:"Name",type:"Text"},{id:"Qty",type:"Int"},{id:"Mask",type:"Bool"}]]]);
      try{
        const first=resultJson(await callTool(bridgeBaseUrl,"grist_add_records",seed),"native_long_seed_create");
        assert(first.changed===true&&first.persistedRecordsVerified===true&&
          Array.isArray(first.recordIds)&&first.recordIds.length===16,"native_long_seed_first");
        const repeated=resultJson(await callTool(bridgeBaseUrl,"grist_add_records",seed),"native_long_seed_replay");
        assert(repeated.changed===false&&isDeepStrictEqual(repeated.recordIds,first.recordIds),"native_long_seed_identity");
        const body={filter,sort:["-Qty","Name"],limit:2,hidden:false,cellFormat:"typed"};
        const expected=await post(body) as MetaRecords;
        assert(expected.records.length===2&&expected.records[0]?.fields.Qty===15&&expected.records[1]?.fields.Qty===14,
          "native_long_filter_sort_limit");
        const observed=resultJson(await callTool(bridgeBaseUrl,"grist_query",{
          documentId,tableId:table,filter,sort:"-Qty,Name",limit:2,hidden:false,cellFormat:"typed"
        }),"native_long_filter_mcp");
        assert(isDeepStrictEqual(observed,expected),"native_long_filter_mcp_equivalence");
        const selected=keys.slice(12);
        assert(isDeepStrictEqual(await get(selected),await post({...body,filter:{Name:selected}})),
          "native_long_filter_get_post_equivalence");
        const viewer="compat-long-filter-viewer@example.invalid";
        const viewerKey=await createTestApiKey(gristBaseUrl,viewer,"Long filter viewer");
        const access=(role:string|null)=>gristApi(gristBaseUrl,apiKey,root+"/access",{
          method:"PATCH",body:JSON.stringify({delta:{users:{[viewer]:role}}})});
        const added=await apply([
          ["AddRecord","_grist_ACLResources",-1,{tableId:table,colIds:"*"}],
          ["AddRecord","_grist_ACLRules",null,{resource:-1,aclFormula:"user.Access != OWNER and rec.Mask == True",permissionsText:"-R"}]
        ]) as {retValues:number[]};
        const [resourceId,ruleId]=added.retValues;
        assert(Number.isSafeInteger(resourceId)&&Number.isSafeInteger(ruleId),"native_long_filter_acl_ids");
        try{
          await access("viewers");
          const visible=await post({...body,limit:16},viewerKey) as MetaRecords;
          assert(visible.records.length===8&&visible.records.every(row=>row.fields.Mask===false),
            "native_long_filter_acl_visibility");
          assert(isDeepStrictEqual(await get(selected,viewerKey),await post({...body,filter:{Name:selected}},viewerKey)),
            "native_long_filter_acl_equivalence");
        }finally{
          await access(null);
          await apply([["RemoveRecord","_grist_ACLRules",ruleId],["RemoveRecord","_grist_ACLResources",resourceId]]);
        }
        assert(isDeepStrictEqual(await post(body),expected),"native_long_filter_read_preservation");
        console.log("native long-filter read: 16 Unicode keyed seeds, replay, sort/limit, GET/POST equivalence and ACL visibility PASS");
      }finally{await apply([["RemoveTable",table]]);}
    }

    // Qualify all advertised scalar types, mixed desired state, conflict
    // refusal and unrelated data preservation in an isolated native fixture.
    {
      const scalarTable="Compat_ScalarReconciliation";
      const targetTable="Compat_ReconciliationTargets";
      const applyPath=`/api/docs/${encodeURIComponent(documentId)}/apply`;
      const scalarPath=`/api/docs/${encodeURIComponent(documentId)}/tables/${scalarTable}/records`;
      await gristApi(gristBaseUrl,apiKey,applyPath,{method:"POST",body:JSON.stringify([
        ["AddTable",targetTable,[{id:"Name",type:"Text"}]],
        ["AddRecord",targetTable,1,{Name:"one"}],["AddRecord",targetTable,2,{Name:"two"}],
        ["AddTable",scalarTable,[
          {id:"Name",type:"Text"},{id:"Qty",type:"Int"},{id:"Ratio",type:"Numeric"},
          {id:"Flag",type:"Bool"},{id:"Ready",type:"Text"},{id:"Untouched",type:"Text"},
          {id:"Status",type:"Choice"},{id:"Tags",type:"ChoiceList"},
          {id:"Target",type:"Ref:"+targetTable},{id:"Targets",type:"RefList:"+targetTable},
          {id:"Day",type:"Date"},{id:"When",type:"DateTime:Europe/Paris"},{id:"UTC",type:"DateTime:UTC"}
        ]],
        ["AddRecord",scalarTable,1,{Name:"A",Qty:11,Ratio:1.25,Flag:false,Ready:"yes",Untouched:"sentinel",
          Status:"Open",Tags:["L","A","B"],Target:1,Targets:["L",1,2],Day:-86400,When:1774744200,UTC:0}],
        ["AddRecord",scalarTable,2,{Name:"Control",Qty:5,Ratio:0.75,Flag:true,Ready:"no",Untouched:"control",
          Status:"Closed",Tags:null,Target:2,Targets:["L",2],Day:null,When:null,UTC:null}]
      ])});
      for(const [columnId,values] of [["Status",["Open","Closed"]],["Tags",["A","B"]]] as const){
        await callTool(bridgeBaseUrl,"grist_change_structure",{
          action:"append_choice_options",documentId,tableId:scalarTable,columnId,values});
      }
      const choiceColumnPath=scalarPath.replace(/\/records$/,"/columns");
      const readChoiceColumns=()=>gristApi(gristBaseUrl,apiKey,choiceColumnPath);
      const choiceColumnsBefore=await readChoiceColumns();
      const readScalars=async()=>(await gristApi(gristBaseUrl,apiKey,scalarPath+"?cellFormat=typed") as {
        records:Array<{id:number;fields:Record<string,unknown>}>
      }).records;
      const scalarBefore=await readScalars();
      const scalarRequest={action:"reconcile_record",documentId,tableId:scalarTable,recordId:1,
        expected:{Name:"A",Qty:11,Ratio:1.25,Flag:false,Ready:"pending"},
        fields:{Name:"B",Qty:21,Ratio:2.5,Flag:true,Ready:"yes"}};
      const scalarResult=resultJson(await callTool(bridgeBaseUrl,"grist_change_records",scalarRequest),
        "native_reconcile_record") as {changed:boolean;persistedRecordVerified:boolean;recordId:number};
      assert(scalarResult.changed&&scalarResult.persistedRecordVerified&&scalarResult.recordId===1,
        "native_reconcile_record_identity");
      const scalarAfter=await readScalars();
      assert(scalarBefore.length===2&&isDeepStrictEqual(scalarAfter,scalarBefore.map(row=>
        row.id===1?{...row,fields:{...row.fields,...scalarRequest.fields}}:row)),
        "native_reconcile_record_values_or_preservation");
      const scalarReplay=resultJson(await callTool(bridgeBaseUrl,"grist_change_records",scalarRequest),
        "native_reconcile_record_replay") as {changed:boolean;persistedRecordVerified:boolean};
      assert(!scalarReplay.changed&&scalarReplay.persistedRecordVerified,"native_reconcile_record_noop");
      await callToolExpectError(bridgeBaseUrl,"grist_change_records",{
        ...scalarRequest,expected:{...scalarRequest.expected,Name:"B"},
        fields:{...scalarRequest.fields,Name:"C",Qty:22}
      });
      assert(isDeepStrictEqual(await readScalars(),scalarAfter),"native_reconcile_record_conflict_wrote");
      const scalarBatch={action:"reconcile_records",documentId,tableId:scalarTable,
        records:[
          {recordId:2,expected:{Qty:5,Name:"Control"},fields:{Qty:6,Name:"Control"}},
          {recordId:1,expected:{Qty:21,Name:"B"},fields:{Qty:22,Name:"B"}}
        ]};
      const previewBatch={...scalarBatch,preview:true};
      const scalarPreview=resultJson(await callTool(bridgeBaseUrl,"grist_change_records",previewBatch),
        "native_reconcile_records_preview");
      assert(isDeepStrictEqual(scalarPreview,{documentId,tableId:scalarTable,preview:true,recordIds:[2,1],
        pendingChanges:[{recordId:2,columnIds:["Qty"]},{recordId:1,columnIds:["Qty"]}]}),
        "native_reconcile_records_preview_plan");
      assert(isDeepStrictEqual(await readScalars(),scalarAfter),"native_reconcile_records_preview_wrote");
      const scalarBatchResult=resultJson(await callTool(bridgeBaseUrl,"grist_change_records",scalarBatch),
        "native_reconcile_records") as {changed:boolean;persistedRecordsVerified:boolean;recordIds:number[];updatedRecordIds:number[]};
      assert(scalarBatchResult.changed&&scalarBatchResult.persistedRecordsVerified&&
        isDeepStrictEqual(scalarBatchResult.recordIds,[2,1])&&isDeepStrictEqual(scalarBatchResult.updatedRecordIds,[2,1]),
        "native_reconcile_records_order");
      const scalarBatchAfter=await readScalars();
      assert(isDeepStrictEqual(scalarBatchAfter,scalarAfter.map(row=>({...row,fields:{
        ...row.fields,Qty:row.id===1?22:6}}))),"native_reconcile_records_preservation");
      const scalarBatchReplay=resultJson(await callTool(bridgeBaseUrl,"grist_change_records",scalarBatch),
        "native_reconcile_records_replay");
      assert(scalarBatchReplay.changed===false&&isDeepStrictEqual(scalarBatchReplay.updatedRecordIds,[]),
        "native_reconcile_records_noop");
      const appliedPreview=resultJson(await callTool(bridgeBaseUrl,"grist_change_records",previewBatch),
        "native_reconcile_records_applied_preview");
      assert(isDeepStrictEqual(appliedPreview,{documentId,tableId:scalarTable,preview:true,recordIds:[2,1],
        pendingChanges:[]}),"native_reconcile_records_applied_preview_plan");
      const heteroBatch={...scalarBatch,records:[
        {recordId:2,expected:{Qty:6,Name:"Control"},fields:{Qty:7,Name:"Control"}},
        {recordId:1,expected:{Qty:22,Name:"B"},fields:{Qty:22,Name:"C"}}
      ]};
      const heteroResult=resultJson(await callTool(bridgeBaseUrl,"grist_change_records",heteroBatch),
        "native_reconcile_heterogeneous_bundle");
      assert(heteroResult.changed===true&&heteroResult.persistedRecordsVerified===true&&
        isDeepStrictEqual(heteroResult.updatedRecordIds,[2,1]),"native_reconcile_heterogeneous_verified");
      assert(isDeepStrictEqual(await readScalars(),scalarBatchAfter.map(row=>({...row,fields:{
        ...row.fields,...heteroBatch.records.find(item=>item.recordId===row.id)!.fields}}))),
        "native_reconcile_heterogeneous_preservation");
      const heteroReplay=resultJson(await callTool(bridgeBaseUrl,"grist_change_records",heteroBatch),
        "native_reconcile_heterogeneous_replay");
      assert(heteroReplay.changed===false,"native_reconcile_heterogeneous_repeated");
      const restoreHetero={...heteroBatch,records:heteroBatch.records.map(row=>({
        recordId:row.recordId,expected:row.fields,fields:row.expected}))};
      const heteroRestore=resultJson(await callTool(bridgeBaseUrl,"grist_change_records",restoreHetero),
        "native_reconcile_heterogeneous_restore");
      assert(heteroRestore.changed===true&&isDeepStrictEqual(await readScalars(),scalarBatchAfter),
        "native_reconcile_heterogeneous_restoration");
      const sparseBatch={...scalarBatch,records:[
        {recordId:2,expected:{Qty:6},fields:{Qty:7}},
        {recordId:1,expected:{Name:"B"},fields:{Name:"C"}}
      ]};
      const sparseResult=resultJson(await callTool(bridgeBaseUrl,"grist_change_records",sparseBatch),
        "native_reconcile_sparse_bundle");
      assert(sparseResult.changed===true&&sparseResult.persistedRecordsVerified===true&&
        isDeepStrictEqual(sparseResult.updatedRecordIds,[2,1]),"native_reconcile_sparse_verified");
      assert(isDeepStrictEqual(await readScalars(),scalarBatchAfter.map(row=>({...row,fields:{
        ...row.fields,...sparseBatch.records.find(item=>item.recordId===row.id)!.fields}}))),
        "native_reconcile_sparse_preservation");
      const sparseReplay=resultJson(await callTool(bridgeBaseUrl,"grist_change_records",sparseBatch),
        "native_reconcile_sparse_replay");
      assert(sparseReplay.changed===false,"native_reconcile_sparse_repeated");
      const sparseRestore=resultJson(await callTool(bridgeBaseUrl,"grist_change_records",{
        ...sparseBatch,records:sparseBatch.records.map(row=>({
          recordId:row.recordId,expected:row.fields,fields:row.expected}))}),
        "native_reconcile_sparse_restore");
      assert(sparseRestore.changed===true&&isDeepStrictEqual(await readScalars(),scalarBatchAfter),
        "native_reconcile_sparse_restoration");
      await callToolExpectError(bridgeBaseUrl,"grist_change_records",{...scalarBatch,records:[
        {recordId:2,expected:{Qty:6,Name:"Control"},fields:{Qty:7,Name:"Control"}},
        {recordId:1,expected:{Qty:21,Name:"B"},fields:{Qty:23,Name:"B"}}
      ]});
      assert(isDeepStrictEqual(await readScalars(),scalarBatchAfter),"native_reconcile_records_refused_plan_wrote");
      // Establish the exact native encodings before invoking Gia, including
      // the same filtered typed GET shape as the production reconciliation.
      const choiceFilter=new URLSearchParams({filter:JSON.stringify({id:[2,1]}),
        limit:"2",hidden:"false",cellFormat:"typed"});
      const filteredChoiceRows=(await gristApi(gristBaseUrl,apiKey,scalarPath+"?"+choiceFilter) as MetaRecords).records;
      const normalChoiceRows=(await gristApi(gristBaseUrl,apiKey,scalarPath) as MetaRecords).records;
      const projectChoices=(rows:MetaRecords["records"])=>[1,2].map(id=>{
        const row=rows.find(item=>item.id===id);
        return {id,status:row?.fields.Status,tags:row?.fields.Tags};
      });
      const typedChoiceProjection=projectChoices(filteredChoiceRows);
      const normalChoiceProjection=projectChoices(normalChoiceRows);
      // All values here are fixed synthetic fixture values, not application data.
      console.log("native ChoiceList encoding probe",JSON.stringify({
        normal:normalChoiceProjection,typed:typedChoiceProjection
      }));
      assert(filteredChoiceRows.length===2&&isDeepStrictEqual(typedChoiceProjection,[
        {id:1,status:"Open",tags:["L","A","B"]},{id:2,status:"Closed",tags:["L"]}
      ])&&isDeepStrictEqual(typedChoiceProjection,projectChoices(scalarBatchAfter)),
        "native_reconcile_choice_typed_encoding");
      assert(isDeepStrictEqual(normalChoiceProjection,[
        {id:1,status:"Open",tags:["L","A","B"]},{id:2,status:"Closed",tags:null}
      ]),"native_reconcile_choice_storage_encoding");
      // Both choice types use native persisted data, not presentation-domain validation.
      const choiceBatch={action:"reconcile_records",documentId,tableId:scalarTable,records:[
        {recordId:2,expected:{Status:"Closed",Tags:["L"]},fields:{Status:"Open",Tags:["L","A"]}},
        {recordId:1,expected:{Status:"Open",Tags:["L","A","B"]},fields:{Status:"Historical",Tags:["L","B","A"]}}
      ]};
      const choiceBatchResult=resultJson(await callTool(bridgeBaseUrl,"grist_change_records",choiceBatch),
        "native_reconcile_choice_batch");
      assert(choiceBatchResult.changed===true&&choiceBatchResult.persistedRecordsVerified===true&&
        isDeepStrictEqual(choiceBatchResult.updatedRecordIds,[2,1]),"native_reconcile_choice_batch_verified");
      const choiceBatchAfter=await readScalars();
      assert(isDeepStrictEqual(choiceBatchAfter,scalarBatchAfter.map(row=>({...row,fields:{
        ...row.fields,...choiceBatch.records.find(item=>item.recordId===row.id)!.fields}}))),
        "native_reconcile_choice_order_or_preservation");
      const choiceReplayResult=resultJson(await callTool(bridgeBaseUrl,"grist_change_records",choiceBatch),
        "native_reconcile_choice_replay");
      assert(choiceReplayResult.changed===false,"native_reconcile_choice_replay_wrote");
      const clearTags={action:"reconcile_record",documentId,tableId:scalarTable,recordId:1,
        expected:{Tags:["L","B","A"]},fields:{Tags:["L"]}};
      await callToolExpectError(bridgeBaseUrl,"grist_change_records",{...clearTags,expected:{Tags:["L","A","B"]}});
      assert(isDeepStrictEqual(await readScalars(),choiceBatchAfter),"native_reconcile_choice_conflict_wrote");
      const clearResult=resultJson(await callTool(bridgeBaseUrl,"grist_change_records",clearTags),
        "native_reconcile_choice_clear");
      const afterClear=await readScalars();
      assert(clearResult.changed===true&&clearResult.persistedRecordVerified===true&&
        isDeepStrictEqual(afterClear,choiceBatchAfter.map(row=>row.id===1?
          {...row,fields:{...row.fields,Tags:["L"]}}:row)),"native_reconcile_choice_empty");
      const normalAfterClear=(await gristApi(gristBaseUrl,apiKey,scalarPath) as MetaRecords).records;
      assert(normalAfterClear.find(row=>row.id===1)?.fields.Tags===null,"native_reconcile_choice_cleared_storage");
      const clearReplay=resultJson(await callTool(bridgeBaseUrl,"grist_change_records",clearTags),
        "native_reconcile_choice_clear_replay");
      assert(clearReplay.changed===false,"native_reconcile_choice_clear_repeated");
      const refillTags={...clearTags,expected:{Tags:["L"]},fields:{Tags:["L","A"]}};
      const refillResult=resultJson(await callTool(bridgeBaseUrl,"grist_change_records",refillTags),
        "native_reconcile_choice_refill");
      assert(refillResult.changed===true&&refillResult.persistedRecordVerified===true&&
        isDeepStrictEqual(await readScalars(),afterClear.map(row=>row.id===1?
          {...row,fields:{...row.fields,Tags:["L","A"]}}:row)),"native_reconcile_choice_refill_values");
      const refillReplay=resultJson(await callTool(bridgeBaseUrl,"grist_change_records",refillTags),
        "native_reconcile_choice_refill_replay");
      assert(refillReplay.changed===false,"native_reconcile_choice_refill_repeated");
      const refsBefore=await readScalars();
      const refBatch={action:"reconcile_records",documentId,tableId:scalarTable,records:[
        {recordId:1,expected:{Target:["R",targetTable,1],Targets:["r",targetTable,[1,2]]},
          fields:{Target:["R",targetTable,2],Targets:["r",targetTable,[2,1]]}},
        {recordId:2,expected:{Target:["R",targetTable,2],Targets:["r",targetTable,[2]]},
          fields:{Target:["R",targetTable,1],Targets:["r",targetTable,[1,2]]}}
      ]};
      const refsResult=resultJson(await callTool(bridgeBaseUrl,"grist_change_records",refBatch),
        "native_reconcile_reference_batch");
      assert(refsResult.changed===true&&refsResult.persistedRecordsVerified===true,"native_reconcile_reference_verified");
      const refsAfter=await readScalars();
      assert(isDeepStrictEqual(refsAfter,refsBefore.map(row=>({...row,fields:{
        ...row.fields,...refBatch.records.find(item=>item.recordId===row.id)!.fields}}))),
        "native_reconcile_reference_values_or_preservation");
      const refsReplay=resultJson(await callTool(bridgeBaseUrl,"grist_change_records",refBatch),"native_reconcile_reference_replay");
      assert(refsReplay.changed===false,"native_reconcile_reference_replay_wrote");
      await callToolExpectError(bridgeBaseUrl,"grist_change_records",{...refBatch,records:[
        {...refBatch.records[0],expected:{Target:["R",targetTable,1],Targets:["r",targetTable,[1,2]]},
          fields:{Target:["R",targetTable,0],Targets:["r",targetTable,[]]}},refBatch.records[1]
      ]});
      assert(isDeepStrictEqual(await readScalars(),refsAfter),"native_reconcile_reference_conflict_wrote");
      const clearRefs={action:"reconcile_record",documentId,tableId:scalarTable,recordId:1,
        expected:refBatch.records[0]!.fields,fields:{Target:["R",targetTable,0],Targets:["r",targetTable,[]]}};
      const cleared=resultJson(await callTool(bridgeBaseUrl,"grist_change_records",clearRefs),"native_reconcile_reference_clear");
      assert(cleared.changed===true&&cleared.persistedRecordVerified===true,"native_reconcile_reference_clear_verified");
      const clearReplayRefs=resultJson(await callTool(bridgeBaseUrl,"grist_change_records",clearRefs),"native_reconcile_reference_clear_replay");
      assert(clearReplayRefs.changed===false,"native_reconcile_reference_clear_repeated");
      const temporalBefore=await readScalars();
      const temporalBatch={action:"reconcile_records",documentId,tableId:scalarTable,records:[
        {recordId:2,expected:{Day:null,UTC:null},fields:{Day:["d",0],UTC:["D",-1,"UTC"]}},
        {recordId:1,expected:{Day:["d",-86400],When:["D",1774744200,"Europe/Paris"]},
          fields:{Day:null,When:["D",1774747800.25,"Europe/Paris"]}}
      ]};
      const temporalResult=resultJson(await callTool(bridgeBaseUrl,"grist_change_records",temporalBatch),
        "native_reconcile_temporal_bundle");
      assert(temporalResult.changed===true&&temporalResult.persistedRecordsVerified===true&&
        isDeepStrictEqual(temporalResult.updatedRecordIds,[2,1]),"native_reconcile_temporal_verified");
      const temporalAfter=await readScalars();
      assert(isDeepStrictEqual(temporalAfter,temporalBefore.map(row=>({...row,fields:{
        ...row.fields,...temporalBatch.records.find(item=>item.recordId===row.id)!.fields}}))),
        "native_reconcile_temporal_preservation");
      const temporalReplay=resultJson(await callTool(bridgeBaseUrl,"grist_change_records",temporalBatch),
        "native_reconcile_temporal_replay");
      assert(temporalReplay.changed===false,"native_reconcile_temporal_repeated");
      await callToolExpectError(bridgeBaseUrl,"grist_change_records",{
        action:"reconcile_record",documentId,tableId:scalarTable,recordId:1,
        expected:{When:["D",1774747800.25,"UTC"]},fields:{When:null}
      });
      assert(isDeepStrictEqual(await readScalars(),temporalAfter),"native_reconcile_temporal_wrong_timezone_wrote");
      const restoreTemporal=resultJson(await callTool(bridgeBaseUrl,"grist_change_records",{
        ...temporalBatch,records:temporalBatch.records.map(row=>({recordId:row.recordId,expected:row.fields,fields:row.expected}))
      }),"native_reconcile_temporal_restore");
      assert(restoreTemporal.changed===true&&isDeepStrictEqual(await readScalars(),temporalBefore),
        "native_reconcile_temporal_restoration");
      assert(isDeepStrictEqual(await readChoiceColumns(),choiceColumnsBefore),"native_reconcile_choice_changed_options");
      await gristApi(gristBaseUrl,apiKey,applyPath,{method:"POST",
        body:JSON.stringify([["RemoveTable",scalarTable],["RemoveTable",targetTable]])});
    }

    // Verified record deletion, including native absence/identity limits.
    {
      const deletionDoc=createdDocumentId(resultJson(await callTool(bridgeBaseUrl,"grist_add_structure",{
        action:"create_document",workspaceId,name:"Compatibility Verified Deletion"}),"native_record_deletion_doc"),"create_document");
      const table="Compat_RecordAbsence", neighbor="Compat_RecordAbsenceNeighbor";
      const root="/api/docs/"+encodeURIComponent(deletionDoc);
      const request=(records:{recordId:number;expected:Record<string,unknown>}[])=>({
        action:"delete_verified_records",documentId:deletionDoc,tableId:table,records
      });
      const path=root+"/tables/"+table+"/records";
      const apply=(actions:unknown[][])=>gristApi(gristBaseUrl,apiKey,root+"/apply",
        {method:"POST",body:JSON.stringify(actions)});
      const read=async(ids:number[],key=apiKey)=>(await gristApi(gristBaseUrl,key,
        path+"?cellFormat=typed&limit="+ids.length+"&filter="+encodeURIComponent(JSON.stringify({id:ids}))) as MetaRecords).records;
      const readNeighbor=async()=>(await gristApi(gristBaseUrl,apiKey,
        root+"/tables/"+neighbor+"/records?cellFormat=typed") as MetaRecords).records;
      const remove=(ids:number[])=>gristApi(gristBaseUrl,apiKey,path+"/delete",
        {method:"POST",body:JSON.stringify(ids)});
      await apply([
        ["AddTable",table,[{id:"Name",type:"Text"},{id:"Qty",type:"Int"},{id:"Mask",type:"Bool"}]],
        ["AddRecord",table,1,{Name:"control",Qty:11,Mask:false}],
        ["AddRecord",table,2,{Name:"middle",Qty:22,Mask:true}],
        ["AddRecord",table,3,{Name:"last",Qty:33,Mask:false}],
        ["AddTable",neighbor,[{id:"Target",type:"Ref:"+table},{id:"Targets",type:"RefList:"+table},{id:"Note",type:"Text"}]],
        ["AddRecord",neighbor,1,{Target:3,Targets:["L",1,3],Note:"sentinel"}]
      ]);
      try {
        const before=await read([1,2,3]), otherBefore=await readNeighbor();
        assert(before.length===3&&before.some(row=>row.id===3&&row.fields.Name==="last")&&
          isDeepStrictEqual(otherBefore[0]?.fields.Target,["R",table,3])&&
          isDeepStrictEqual(otherBefore[0]?.fields.Targets,["r",table,[1,3]]),"native_delete_probe_fixture");
        await callToolExpectError(bridgeBaseUrl,"grist_change_records",request([{recordId:3,expected:{Name:"wrong"}}]));
        assert(isDeepStrictEqual(await read([1,2,3]),before),"native_verified_delete_conflict_preservation");
        const pending=request([{recordId:3,expected:{Name:"last",Qty:33}}]);
        const preview=resultJson(await callTool(bridgeBaseUrl,"grist_change_records",{...pending,preview:true}),"native_verified_delete_preview");
        assert(isDeepStrictEqual(preview,{documentId:deletionDoc,tableId:table,preview:true,pendingDeletionRecordIds:[3]})&&
          isDeepStrictEqual(await read([1,2,3]),before)&&isDeepStrictEqual(await readNeighbor(),otherBefore),
          "native_verified_delete_preview_preservation");
        await callToolExpectError(bridgeBaseUrl,"grist_change_records",{...request([{recordId:3,expected:{Name:"wrong"}}]),preview:true});
        assert(isDeepStrictEqual(await read([1,2,3]),before)&&isDeepStrictEqual(await readNeighbor(),otherBefore),
          "native_verified_delete_preview_conflict");
        const removed=resultJson(await callTool(bridgeBaseUrl,"grist_change_records",pending),"native_verified_delete");
        assert(removed.changed===true&&removed.persistedAbsenceVerified===true&&
          isDeepStrictEqual(removed.deletedRecordIds,[3]),"native_verified_delete_ack");
        assert((await read([3])).length===0&&isDeepStrictEqual(await read([1,2,3]),
          before.filter(row=>row.id!==3)),"native_delete_probe_filtered_absence");
        const otherAfter=await readNeighbor();
        assert(otherAfter.length===1&&otherAfter[0]?.id===otherBefore[0]?.id&&
          isDeepStrictEqual(otherAfter[0]?.fields.Target,["R",table,0])&&
          isDeepStrictEqual(otherAfter[0]?.fields.Targets,["r",table,[1]])&&
          otherAfter[0]?.fields.Note==="sentinel","native_delete_probe_reference_cleanup");
        await callToolExpectError(bridgeBaseUrl,"grist_change_records",request([{recordId:3,expected:{Name:"last",Qty:33}}]));
        // Native IDs are not permanent row incarnations.
        const created=await gristApi(gristBaseUrl,apiKey,path,{method:"POST",
          body:JSON.stringify({records:[{fields:{Name:"replacement",Qty:99,Mask:false}}]})}) as {records:Array<{id:number}>};
        assert(created.records.length===1&&created.records[0]?.id===3&&
          (await read([3]))[0]?.fields.Name==="replacement","native_delete_probe_id_reuse");
        const replacement=await read([1,2,3]);
        assert(await remove([999])===null,"native_delete_missing_ack");
        await callToolExpectError(bridgeBaseUrl,"grist_change_records",request([{recordId:3,expected:{Name:"last"}}]));
        assert(isDeepStrictEqual(await read([1,2,3]),replacement)&&
          isDeepStrictEqual(await readNeighbor(),otherAfter),"native_delete_probe_missing_target_preservation");
        // A non-returned row must not be confused with absence under ACL.
        const viewer="compat-record-absence-viewer@example.invalid";
        const viewerKey=await createTestApiKey(gristBaseUrl,viewer,"Record absence viewer");
        const access=(role:string|null)=>gristApi(gristBaseUrl,apiKey,root+"/access",{
          method:"PATCH",body:JSON.stringify({delta:{users:{[viewer]:role}}})});
        const added=await apply([
          ["AddRecord","_grist_ACLResources",-1,{tableId:table,colIds:"*"}],
          ["AddRecord","_grist_ACLRules",null,{resource:-1,aclFormula:"user.Access != OWNER and rec.Mask == True",permissionsText:"-R"}]
        ]) as {retValues:number[]};
        const [resourceId,ruleId]=added.retValues;
        assert(Number.isSafeInteger(resourceId)&&Number.isSafeInteger(ruleId),"native_delete_probe_acl_ids");
        try {
          await access("viewers");
          await callToolExpectError(bridgeBaseUrl,"grist_change_records",request([{recordId:1,expected:{Name:"control"}}]));
          await callToolExpectError(bridgeBaseUrl,"grist_change_records",{...request([{recordId:1,expected:{Name:"control"}}]),preview:true});
          assert((await read([1],viewerKey)).length===1&&(await read([2],viewerKey)).length===0&&
            (await read([2]))[0]?.id===2,"native_delete_probe_masked_not_absent");
          const denied=await gristStatus(gristBaseUrl,viewerKey,path+"/delete",{
            method:"POST",body:JSON.stringify([1])});
          assert(denied===403&&isDeepStrictEqual(await read([1,2,3]),replacement),
            "native_delete_probe_viewer_refusal");
        } finally {
          await access(null);
          await apply([["RemoveRecord","_grist_ACLRules",ruleId],["RemoveRecord","_grist_ACLResources",resourceId]]);
        }
        const batch=resultJson(await callTool(bridgeBaseUrl,"grist_change_records",
          request([{recordId:3,expected:{Name:"replacement"}},{recordId:2,expected:{Qty:22}}])),"native_verified_delete_batch");
        assert(batch.persistedAbsenceVerified===true&&isDeepStrictEqual(batch.deletedRecordIds,[3,2])&&
          isDeepStrictEqual(await read([1,2,3]),before.filter(row=>row.id===1)),"native_verified_delete_batch_absence");
        console.log("native verified record deletion: ack, filtered absence, ID reuse, reference cleanup, masked row and viewer refusal PASS");
      } finally {
        await apply([["RemoveTable",neighbor],["RemoveTable",table]]);
      }
    }

    // #295 restart-safe typed bootstrap: create on a new document, repeat after
    // subsequent column changes and reject conflicts before any native write.
    const seedAlpha={id:"Compat_SeedAlpha",columns:[{id:"Name",fields:{type:"Text",isFormula:false}}]};
    const seedBeta={id:"Compat_SeedBeta",columns:[{id:"Contact",fields:{type:"Date"}}]};
    const seedTablePath=`/api/docs/${encodeURIComponent(documentId)}/tables?expand=column`;
    const beforeSeedPreview=await gristApi(gristBaseUrl,apiKey,seedTablePath);
    const tablePreview=resultJson(await callTool(bridgeBaseUrl,"grist_add_structure",{
      action:"ensure_tables",documentId,tables:[seedAlpha,seedBeta],preview:true
    }),"native_table_seed_preview");
    assert(isDeepStrictEqual(tablePreview,{documentId,preview:true,existingTableIds:[],
      pendingTableIds:[seedAlpha.id,seedBeta.id]})&&
      isDeepStrictEqual(await gristApi(gristBaseUrl,apiKey,seedTablePath),beforeSeedPreview),"native_table_seed_preview_preservation");
    const ensured=resultJson(await callTool(bridgeBaseUrl,"grist_add_structure",{
      action:"ensure_tables",documentId,tables:[seedAlpha,seedBeta]
    }),"native_table_seeds") as {changed:boolean;persistedSchemaVerified:boolean;
      tables:Array<{id:string;created:boolean}>};
    assert(ensured.changed&&ensured.persistedSchemaVerified&&
      ensured.tables.every(t=>t.created),"native_table_seed_create");
    await callTool(bridgeBaseUrl,"grist_add_structure",{
      action:"create_columns",documentId,tableId:seedAlpha.id,
      columns:[{id:"Extra",fields:{type:"Int"}}]
    });
    const repeated=resultJson(await callTool(bridgeBaseUrl,"grist_add_structure",{
      action:"ensure_tables",documentId,tables:[seedAlpha,seedBeta]
    }),"native_table_seed_repeat") as {changed:boolean};
    assert(repeated.changed===false,"native_table_seed_not_idempotent");
    await callToolExpectError(bridgeBaseUrl,"grist_add_structure",{
      action:"ensure_tables",documentId,tables:[
        {id:seedAlpha.id,columns:[{id:"Name",fields:{type:"Bool"}}]},
        {id:"Compat_SeedMustNotExist",columns:[{id:"Name",fields:{type:"Text"}}]}
      ]
    });
    const seedRead=await gristApi(gristBaseUrl,apiKey,
      `/api/docs/${encodeURIComponent(documentId)}/tables?expand=column`) as {
        tables:Array<{id:string;columns:Array<{id:string;fields:{type:string;isFormula?:boolean}}>}>;
      };
    assert(!seedRead.tables.some(t=>t.id==="Compat_SeedMustNotExist")&&
      seedRead.tables.find(t=>t.id===seedAlpha.id)?.columns.some(
        c=>c.id==="Extra"&&c.fields.type==="Int"),"native_table_seed_preservation");
    assert(seedRead.tables.find(t=>t.id===seedAlpha.id)?.columns.some(
      c=>c.id==="Name"&&c.fields.isFormula===false),
      "native_writable_initial_table_seed_not_persisted");

    // Missing/empty columns are invalid and must not create native tables.
    for (const tables of [
      [{ id: "Compat_MissingColumns" }],
      [{ id: "Compat_EmptyColumns", columns: [] }]
    ]) {
      let refused = false;
      try {
        await callTool(bridgeBaseUrl, "grist_add_structure", {
          action: "create_tables", documentId, tables
        });
      } catch {
        refused = true;
      }
      assert(refused, "invalid_table_columns_not_refused");
    }
    const nativeTablesAfterRefusal = await gristApi(
      gristBaseUrl, apiKey, `/api/docs/${encodeURIComponent(documentId)}/tables`
    );
    assert(
      nativeTablesAfterRefusal !== null &&
        typeof nativeTablesAfterRefusal === "object" &&
        !Array.isArray(nativeTablesAfterRefusal) &&
        Array.isArray((nativeTablesAfterRefusal as Record<string, unknown>).tables) &&
        !((nativeTablesAfterRefusal as Record<string, unknown>).tables as Array<{ id?: unknown }>).some(
          (table) => table.id === "Compat_MissingColumns" || table.id === "Compat_EmptyColumns"
        ),
      "invalid_table_creation_mutated_native_state"
    );

    // Creation fields are independently read back from native Grist: no advertised
    // creation metadata may silently disappear. Use a disposable dedicated table.
    const creationTableId = "Compat_CreationFields";
    const creationFields = {
      type: "Text", label: "Readable label",
      isFormula: false, formula: "", widgetOptions: "{}"
    };
    await callTool(bridgeBaseUrl, "grist_add_structure", {
      action: "create_tables", documentId,
      tables: [{ id: creationTableId, columns: [
        { id: "Declared", fields: creationFields }
      ] }]
    });
    await callTool(bridgeBaseUrl, "grist_add_structure", {
      action: "create_columns", documentId, tableId: creationTableId,
      columns: [{ id: "Added", fields: creationFields }]
    });
    const creationColumnUrl =
      `/api/docs/${encodeURIComponent(documentId)}/tables/${creationTableId}/columns?hidden=true`;
    const creationColumns = await gristApi(gristBaseUrl, apiKey, creationColumnUrl) as {
      columns: Array<{ id: string; fields: Record<string, unknown> }>;
    };
    for (const name of ["Declared", "Added"]) {
      const actual = creationColumns.columns.find((entry) => entry.id === name);
      assert(actual !== undefined, "created_column_not_persisted");
      for (const [field, expected] of Object.entries(creationFields)) {
        assert(actual.fields[field] === expected, "creation_field_not_persisted:" + field);
      }
    }

    // #295: restart-safe standalone typed columns on an existing native table.
    const seedColumns=[
      {id:"Compat_SeedDate",fields:{type:"Date"}},
      {id:"Compat_SeedBool",fields:{type:"Bool"}}
    ];
    const beforeColumnPreview=await gristApi(gristBaseUrl,apiKey,creationColumnUrl);
    const columnPreview=resultJson(await callTool(bridgeBaseUrl,"grist_add_structure",{
      action:"ensure_columns",documentId,tableId:creationTableId,columns:seedColumns,preview:true
    }),"native_column_seed_preview");
    assert(isDeepStrictEqual(columnPreview,{documentId,tableId:creationTableId,preview:true,
      existingColumnIds:[],pendingColumnIds:seedColumns.map(c=>c.id)})&&
      isDeepStrictEqual(await gristApi(gristBaseUrl,apiKey,creationColumnUrl),beforeColumnPreview),"native_column_seed_preview_preservation");
    const seeded=resultJson(await callTool(bridgeBaseUrl,"grist_add_structure",{
      action:"ensure_columns",documentId,tableId:creationTableId,
      columns:seedColumns
    }),"native_ensure_columns") as {changed:boolean;persistedSchemaVerified:boolean;
      columns:Array<{id:string;created:boolean}>};
    assert(seeded.changed&&seeded.persistedSchemaVerified&&
      seeded.columns.every(c=>c.created),"native_ensure_columns_create");
    const columnSeedReplay=resultJson(await callTool(bridgeBaseUrl,"grist_add_structure",{
      action:"ensure_columns",documentId,tableId:creationTableId,
      columns:seedColumns
    }),"native_ensure_columns_repeat") as {changed:boolean};
    assert(!columnSeedReplay.changed,"native_ensure_columns_not_idempotent");
    // A newly built application needs writable data columns, not just types.
    // Explicit false must survive native creation, restart and choice updates.
    const writableChoice = [{id:"Compat_WritableChoice",
      fields:{type:"Choice",isFormula:false}}];
    const seedWritableChoiceCreated=resultJson(await callTool(bridgeBaseUrl,"grist_add_structure",{
      action:"ensure_columns",documentId,tableId:creationTableId,
      columns:writableChoice
    }),"native_ensure_writable_choice") as {changed:boolean;persistedSchemaVerified:boolean};
    assert(seedWritableChoiceCreated.changed&&seedWritableChoiceCreated.persistedSchemaVerified,
      "native_writable_choice_not_created");
    const choiceColumns=await gristApi(gristBaseUrl,apiKey,creationColumnUrl) as {
      columns:Array<{id:string;fields:{isFormula?:boolean;type:string}}>;
    };
    const writable=choiceColumns.columns.find(c=>c.id==="Compat_WritableChoice");
    assert(writable?.fields.isFormula===false&&writable.fields.type==="Choice",
      "native_writable_choice_formula_intent_lost");
    await callTool(bridgeBaseUrl,"grist_change_structure",{
      action:"append_choice_options",documentId,tableId:creationTableId,
      columnId:"Compat_WritableChoice",values:["À suivre","En cours"]
    });
    const seedWritableChoiceReplay=resultJson(await callTool(bridgeBaseUrl,"grist_add_structure",{
      action:"ensure_columns",documentId,tableId:creationTableId,
      columns:writableChoice
    }),"native_ensure_writable_choice_replay") as {changed:boolean};
    assert(!seedWritableChoiceReplay.changed,"native_writable_choice_recreated");
    // Keep the existing document-wide bounded Form inspection below unchanged:
    // this test-only column would otherwise push its native metadata past the
    // fixed read limit and correctly yield status:incomplete.
    const deletedWritableChoice=resultJson(await callTool(bridgeBaseUrl,"grist_change_structure",{
      action:"delete_columns",documentId,tableId:creationTableId,
      columnIds:["Compat_WritableChoice"]
    }),"native_delete_writable_choice");
    assert(deletedWritableChoice.deleted===true&&deletedWritableChoice.persistedIdentityVerified===true,
      "native_delete_writable_choice_not_verified");

    await callToolExpectError(bridgeBaseUrl,"grist_add_structure",{
      action:"ensure_columns",documentId,tableId:creationTableId,
      columns:[
        {id:"Compat_SeedDate",fields:{type:"Bool"}},
        {id:"Compat_SeedMustNotExist",fields:{type:"Text"}}
      ]
    });
    const columnsAfterSeed=await gristApi(gristBaseUrl,apiKey,creationColumnUrl) as {
      columns:Array<{id:string;fields:{type:string}}>;
    };
    assert(columnsAfterSeed.columns.find(c=>c.id==="Compat_SeedDate")?.fields.type==="Date"&&
      columnsAfterSeed.columns.find(c=>c.id==="Compat_SeedBool")?.fields.type==="Bool"&&
      !columnsAfterSeed.columns.some(c=>c.id==="Compat_SeedMustNotExist"),
      "native_ensure_columns_preservation");

    // Both previously accepted-but-ignored fields must fail before *any*
    // table/column in a mixed request is created.
    for (const [suffix, ignored] of [
      ["Description", { description: "ignored by native Grist creation" }],
      ["Display", { visibleColumnId: "Declared" }]
    ] as const) {
      let tableRejected = false;
      try {
        await callTool(bridgeBaseUrl, "grist_add_structure", {
          action: "create_tables", documentId, tables: [
            { id: "Compat_Good_" + suffix, columns: [{ id: "Name", fields: { type: "Text" } }] },
            { id: "Compat_Bad_" + suffix, columns: [
              { id: "Bad", fields: { type: "Text", ...ignored } }
            ] }
          ]
        });
      } catch {
        tableRejected = true;
      }
      assert(tableRejected, "ignored_creation_field_was_accepted:" + suffix);
      let columnRejected = false;
      try {
        await callTool(bridgeBaseUrl, "grist_add_structure", {
          action: "create_columns", documentId, tableId: creationTableId,
          columns: [
            { id: "Compat_Good_" + suffix, fields: { type: "Text" } },
            { id: "Compat_Bad_" + suffix, fields: { type: "Text", ...ignored } }
          ]
        });
      } catch {
        columnRejected = true;
      }
      assert(columnRejected, "ignored_column_creation_field_was_accepted:" + suffix);
    }
    const afterRefusedTables = await gristApi(gristBaseUrl, apiKey,
      `/api/docs/${encodeURIComponent(documentId)}/tables`) as {
        tables: Array<{ id: string }>;
      };
    const afterRefusedColumns = await gristApi(gristBaseUrl, apiKey,
      creationColumnUrl) as { columns: Array<{ id: string }> };
    for (const suffix of ["Description", "Display"]) {
      for (const prefix of ["Compat_Good_", "Compat_Bad_"]) {
        const unexpectedId = prefix + suffix;
        assert(!afterRefusedTables.tables.some((entry) => entry.id === unexpectedId),
          "ignored_creation_field_partially_created_table");
        assert(!afterRefusedColumns.columns.some((entry) => entry.id === unexpectedId),
          "ignored_creation_field_partially_created_column");
      }
    }

    await callTool(bridgeBaseUrl, "grist_add_records", {
      documentId,
      tableId: TABLE_ID,
      records: [
        { fields: { Name: "Alpha", Qty: 1 } },
        { fields: { Name: "Beta", Qty: 2 } }
      ]
    });

    await callTool(bridgeBaseUrl, "grist_add_structure", {
      action: "create_tables",
      documentId,
      tables: [
        {
          id: ACL_TABLE_ID,
          columns: [
            { id: "ShareToken", fields: { type: "Text" } },
            { id: "Enabled", fields: { type: "Bool" } },
            { id: "StatusCode", fields: { type: "Int" } },
            { id: "RequiredText", fields: { type: "Text" } }
          ]
        },
        {
          id: "Compat_Customers",
          columns: [{ id: "Name", fields: { type: "Text" } }]
        },
        {
          id: "Compat_Orders",
          columns: [
            { id: "Name", fields: { type: "Text" } },
            { id: "Customer", fields: { type: "Ref:Compat_Customers" } },
            { id: "Customers", fields: { type: "RefList:Compat_Customers" } }
          ]
        },
        {
          id: "Compat_Events",
          columns: [
            { id: "Title", fields: { type: "Text" } },
            { id: "Start", fields: { type: "DateTime:UTC" } },
            { id: "End", fields: { type: "DateTime:UTC" } },
            { id: "AllDay", fields: { type: "Bool" } },
            { id: "Kind", fields: { type: "Choice" } }
          ]
        }
      ]
    });
    const relationDisplay = resultJson(
      await callTool(bridgeBaseUrl, "grist_change_structure", {
        action: "update_columns",
        documentId,
        tableId: "Compat_Orders",
        columns: [
          { id: "Customer", fields: { visibleColumnId: "Name" } },
          { id: "Customers", fields: { visibleColumnId: "Name" } }
        ]
      }),
      "relation_display"
    );
    const relationUpdated = Array.isArray(relationDisplay.updatedColumns)
      ? relationDisplay.updatedColumns as Record<string, unknown>[]
      : [];
    assert(
      relationUpdated.length === 2 &&
      relationUpdated.every((column) => column.visibleColumnId === "Name"),
      "relation_visible_column_not_reported"
    );
    const relationInspection = resultText(
      await callTool(bridgeBaseUrl, "grist_inspect", {
        action: "document",
        documentId
      })
    );
    assert(
      relationInspection.includes('"visibleColumnId": "Name"'),
      "relation_visible_column_not_inspected"
    );

    const incomingDisplay = resultJson(await callTool(bridgeBaseUrl,"grist_inspect",{
      action:"column_dependencies",documentId,tableId:"Compat_Customers",columnId:"Name"
    }),"native_incoming_display") as {referenceDisplay:{references:unknown[]};completeDependencyGraph:boolean};
    assert(!incomingDisplay.completeDependencyGraph&&
      isDeepStrictEqual(incomingDisplay.referenceDisplay.references,[
        {tableId:"Compat_Orders",columnId:"Customer"},{tableId:"Compat_Orders",columnId:"Customers"}
      ]),"native_incoming_display_wrong");
    const dependencyTargets=[{tableId:"Compat_Orders",columnId:"Name"},{tableId:"Compat_Customers",columnId:"Name"}];
    const otherIncoming=resultJson(await callTool(bridgeBaseUrl,"grist_inspect",{
      action:"column_dependencies",documentId,...dependencyTargets[0]
    }),"native_incoming_other_table");
    const {documentId:displayDoc,...displayObservation}=incomingDisplay as typeof incomingDisplay&{documentId:string};
    const {documentId:otherDoc,...otherObservation}=otherIncoming;
    assert(displayDoc===documentId&&otherDoc===documentId,"native_dependency_set_control_scope");
    const dependencySet=resultJson(await callTool(bridgeBaseUrl,"grist_inspect",{
      action:"column_dependency_set",documentId,targets:dependencyTargets
    }),"native_dependency_set");
    assert(isDeepStrictEqual(dependencySet,{documentId,observations:[otherObservation,displayObservation]}),
      "native_dependency_set_not_equivalent");
    await callToolExpectError(bridgeBaseUrl,"grist_inspect",{
      action:"column_dependency_set",documentId,targets:[dependencyTargets[0],{tableId:"Compat_Customers",columnId:"Missing"}]
    });

    const nativeCustomerColumns = await gristApi(
      gristBaseUrl,
      apiKey,
      `/api/docs/${encodeURIComponent(documentId)}/tables/Compat_Customers/columns?hidden=true`
    ) as { columns: Array<{ id: string; fields: Record<string, unknown> }> };
    const nativeOrderColumns = await gristApi(
      gristBaseUrl,
      apiKey,
      `/api/docs/${encodeURIComponent(documentId)}/tables/Compat_Orders/columns?hidden=true`
    ) as { columns: Array<{ id: string; fields: Record<string, unknown> }> };
    assert(Array.isArray(nativeCustomerColumns.columns), "native_customer_columns_missing");
    assert(Array.isArray(nativeOrderColumns.columns), "native_order_columns_missing");
    const nativeNameRef = positiveResultId(
      nativeCustomerColumns.columns.find((column) => column.id === "Name")?.fields.colRef,
      "native_relation_name_ref"
    );
    const unrelatedNameRef=positiveResultId(nativeOrderColumns.columns.find(c=>c.id==="Name")?.fields.colRef,
      "native_relation_unrelated_name_ref");
    assert(unrelatedNameRef!==nativeNameRef,"native_relation_distinct_name_identity");
    for (const [sourceColumnId, expectedFormula] of [
      ["Customer", "$Customer.Name"],
      ["Customers", "$Customers.Name"]
    ] as const) {
      const sourceColumn = nativeOrderColumns.columns.find(
        (column) => column.id === sourceColumnId
      );
      assert(sourceColumn !== undefined, `native_relation_source_missing:${sourceColumnId}`);
      assert(
        sourceColumn.fields.visibleCol === nativeNameRef,
        `native_relation_visible_col_mismatch:${sourceColumnId}`
      );
      const displayRef = positiveResultId(
        sourceColumn.fields.displayCol,
        `native_relation_display_ref:${sourceColumnId}`
      );
      const displayColumn = nativeOrderColumns.columns.find(
        (column) => column.fields.colRef === displayRef
      );
      assert(
        displayColumn?.id.startsWith("gristHelper_Display") &&
        displayColumn.fields.isFormula === true && displayColumn.fields.formula === expectedFormula,
        `native_relation_display_formula_mismatch:${sourceColumnId}`
      );
    }
    // The same-named control is only needed for the reference-display witness.
    // Its native default sections add field records to the shared document
    // inventory; remove it after the witness to preserve the later fixed
    // read-bound Form scenario (as for Compat_WritableChoice above).
    const relationFieldInventory = async () => (await gristApi(gristBaseUrl,apiKey,
      `/api/docs/${encodeURIComponent(documentId)}/tables/_grist_Views_section_field/records?hidden=true`) as {
        records: Array<{id:number;fields:Record<string,unknown>}>
      }).records;
    const beforeRelationCleanup = await relationFieldInventory();
    const unrelatedFields = beforeRelationCleanup.filter(row=>row.fields.colRef===unrelatedNameRef);
    assert(unrelatedFields.length>0,"native_relation_control_field_fixture_missing");
    const cleanupRelationControl = resultJson(await callTool(bridgeBaseUrl,"grist_change_structure",{
      action:"delete_columns",documentId,tableId:"Compat_Orders",columnIds:["Name"]
    }),"native_relation_control_cleanup");
    assert(cleanupRelationControl.persistedIdentityVerified===true,"native_relation_control_cleanup_unverified");
    const afterRelationCleanup = await relationFieldInventory();
    assert(afterRelationCleanup.length===beforeRelationCleanup.length-unrelatedFields.length&&
      !afterRelationCleanup.some(row=>row.fields.colRef===unrelatedNameRef),
      "native_relation_control_field_cleanup_mismatch");
    console.log("reference display witness removed "+unrelatedFields.length+" native field records");

    await callTool(bridgeBaseUrl, "grist_add_structure", {
      action: "create_tables", documentId,
      tables: [{ id: "Compat_Identity", columns: [{ id: "Before", fields: { type: "Text" } }] }]
    });
    const identityDocPath = `/api/docs/${encodeURIComponent(documentId)}`;
    const nativeIdentityTables = () => gristApi(gristBaseUrl, apiKey, identityDocPath+"/tables") as Promise<{
      tables:Array<{id:string;fields:{tableRef:number}}>
    }>;
    const identityBefore = await nativeIdentityTables();
    const originalTableRef = identityBefore.tables.find(t=>t.id==="Compat_Identity")?.fields.tableRef;
    assert(typeof originalTableRef==="number","native_patch_table_identity_missing");
    const identityColumns = (tableId:string) => gristApi(gristBaseUrl,apiKey,
      identityDocPath+"/tables/"+encodeURIComponent(tableId)+"/columns?hidden=true") as Promise<{
        columns:Array<{id:string;fields:{colRef:number}}>
      }>;
    const originalColumnRef = (await identityColumns("Compat_Identity")).columns.find(c=>c.id==="Before")?.fields.colRef;
    assert(typeof originalColumnRef==="number","native_patch_column_identity_missing");
    const tableUpdateIntent={action:"update_tables",documentId,
      tables:[{id:"Compat_Identity",fields:{tableId:"Compat Identity Probe"}}]};
    const tableUpdatePreview=resultJson(await callTool(bridgeBaseUrl,"grist_change_structure",
      {...tableUpdateIntent,preview:true}),"native_table_update_preview");
    assert(isDeepStrictEqual(tableUpdatePreview,{documentId,preview:true,targetTableIds:["Compat_Identity"],pendingNativeDispatch:true})&&
      isDeepStrictEqual(await nativeIdentityTables(),identityBefore),"native_table_update_preview_changed_state");
    const renamedTable = resultJson(await callTool(bridgeBaseUrl, "grist_change_structure",tableUpdateIntent), "canonical_table_id");
    assert(JSON.stringify(renamedTable.updatedTables) === JSON.stringify([
      { targetTableId: "Compat_Identity", tableId: "Compat_Identity_Probe" }
    ]), "canonical_table_id_not_reported");
    assert((await nativeIdentityTables()).tables.find(t=>t.id==="Compat_Identity_Probe")?.fields.tableRef===originalTableRef,
      "native_patch_table_identity_changed");
    const columnUpdateIntent={action:"update_columns",documentId,tableId:"Compat_Identity_Probe",
      columns:[{id:"Before",fields:{label:"Native label"}}]};
    const columnPreviewBefore=await identityColumns("Compat_Identity_Probe");
    const columnUpdatePreview=resultJson(await callTool(bridgeBaseUrl,"grist_change_structure",
      {...columnUpdateIntent,preview:true}),"native_column_update_preview");
    assert(isDeepStrictEqual(columnUpdatePreview,{documentId,tableId:"Compat_Identity_Probe",preview:true,targetColumnIds:["Before"],pendingNativeDispatch:true})&&
      isDeepStrictEqual(await identityColumns("Compat_Identity_Probe"),columnPreviewBefore),"native_column_update_preview_changed_state");
    const renamedColumn = resultJson(await callTool(bridgeBaseUrl, "grist_change_structure",columnUpdateIntent), "label_column_id");
    assert(JSON.stringify(renamedColumn.updatedColumns) === JSON.stringify([
      { targetColumnId: "Before", columnId: "Native_label" }
    ]), "label_rename_id_not_reported");
    assert((await identityColumns("Compat_Identity_Probe")).columns.find(c=>c.id==="Native_label")?.fields.colRef===originalColumnRef,
      "native_patch_column_identity_changed");
    await callTool(bridgeBaseUrl, "grist_add_records", {
      documentId, tableId: "Compat_Identity_Probe", records: [{ fields: { Native_label: "resolved" } }]
    });
    const deletedIdentity = resultJson(await callTool(bridgeBaseUrl, "grist_change_structure", {
      action: "delete_table", documentId, tableId: "Compat_Identity_Probe"
    }),"native_delete_table_identity");
    assert(deletedIdentity.deleted===true&&deletedIdentity.persistedIdentityVerified===true,
      "native_delete_table_identity_not_verified");

    const createdPage = resultJson(
      await callTool(bridgeBaseUrl, "grist_add_ui", {
        action: "create_page",
        documentId,
        tableId: TABLE_ID,
        name: PAGE_NAME
      }),
      "create_page"
    );
    const createdPageInfo =
      createdPage.page && typeof createdPage.page === "object" && !Array.isArray(createdPage.page)
        ? (createdPage.page as Record<string, unknown>)
        : undefined;
    const pageId = positiveResultId(createdPageInfo?.id, "created_page_id");

    const calendarResult = resultJson(
      await callTool(bridgeBaseUrl, "grist_add_ui", {
        action: "add_widget",
        documentId,
        pageId,
        tableId: "Compat_Events",
        type: "calendar"
      }),
      "calendar_widget"
    );
    const calendarWidget =
      calendarResult.widget &&
      typeof calendarResult.widget === "object" &&
      !Array.isArray(calendarResult.widget)
        ? (calendarResult.widget as Record<string, unknown>)
        : undefined;
    const calendarWidgetId = positiveResultId(calendarWidget?.id, "calendar_widget_id");
    assert(calendarWidget?.type === "calendar", "calendar_public_type_not_normalized");

    const rawSections = await gristApi(
      gristBaseUrl,
      apiKey,
      `/api/docs/${encodeURIComponent(documentId)}/tables/_grist_Views_section/records?hidden=true`
    );
    const rawCalendarSection =
      rawSections &&
      typeof rawSections === "object" &&
      !Array.isArray(rawSections) &&
      Array.isArray((rawSections as { records?: unknown }).records)
        ? ((rawSections as { records: Array<{ id?: unknown; fields?: Record<string, unknown> }> }).records
            .find((record) => record.id === calendarWidgetId))
        : undefined;
    const expectedStoredCalendarType =
      version === "1.7.16" || version === "1.7.17" || version === "1.7.18"
        ? "custom.calendar"
        : "calendar";
    assert(
      rawCalendarSection?.fields?.parentKey === expectedStoredCalendarType,
      `calendar_native_representation_mismatch:${version}:${String(rawCalendarSection?.fields?.parentKey)}`
    );

    const configuredCalendar = resultJson(
      await callTool(bridgeBaseUrl, "grist_change_ui", {
        action: "update_widget",
        documentId,
        pageId,
        widgetId: calendarWidgetId,
        update: {
          calendarConfig: {
            titleColumnId: "Title",
            startDateColumnId: "Start",
            endDateColumnId: "End",
            allDayColumnId: "AllDay",
            typeColumnId: "Kind"
          }
        }
      }),
      "calendar_config"
    );
    const configuredCalendarWidget =
      configuredCalendar.widget &&
      typeof configuredCalendar.widget === "object" &&
      !Array.isArray(configuredCalendar.widget)
        ? (configuredCalendar.widget as Record<string, unknown>)
        : undefined;
    const persistedCalendarConfig =
      configuredCalendarWidget?.calendarConfig &&
      typeof configuredCalendarWidget.calendarConfig === "object" &&
      !Array.isArray(configuredCalendarWidget.calendarConfig)
        ? (configuredCalendarWidget.calendarConfig as Record<string, unknown>)
        : undefined;
    assert(
      persistedCalendarConfig?.titleColumnId === "Title" &&
      persistedCalendarConfig.startDateColumnId === "Start" &&
      persistedCalendarConfig.endDateColumnId === "End" &&
      persistedCalendarConfig.allDayColumnId === "AllDay" &&
      persistedCalendarConfig.typeColumnId === "Kind",
      "calendar_config_not_persisted"
    );
    const incomingCalendar=resultJson(await callTool(bridgeBaseUrl,"grist_inspect",{
      action:"column_dependencies",documentId,tableId:"Compat_Events",columnId:"Start"
    }),"native_incoming_calendar_role") as {calendarRole:{references:unknown[]}};
    assert(incomingCalendar.calendarRole.references.some(ref=>isDeepStrictEqual(ref,{
      pageId,widgetId:calendarWidgetId,tableId:"Compat_Events",role:"startDate"
    })),"native_incoming_calendar_role_wrong");

    const rawCalendarSectionsAfter = await gristApi(
      gristBaseUrl,
      apiKey,
      `/api/docs/${encodeURIComponent(documentId)}/tables/_grist_Views_section/records?hidden=true`
    ) as { records: Array<{ id: number; fields: Record<string, unknown> }> };
    const rawCalendarAfter = rawCalendarSectionsAfter.records.find(
      (record) => record.id === calendarWidgetId
    );
    assert(typeof rawCalendarAfter?.fields.options === "string", "calendar_native_options_missing");
    const nativeCalendarOptions = JSON.parse(
      rawCalendarAfter.fields.options as string
    ) as Record<string, unknown>;
    assert(
      typeof nativeCalendarOptions.customView === "string",
      "calendar_native_custom_view_missing"
    );
    const nativeCalendarCustomView = JSON.parse(
      nativeCalendarOptions.customView as string
    ) as Record<string, unknown>;
    const nativeCalendarMapping = nativeCalendarCustomView.columnsMapping;
    assert(
      nativeCalendarMapping !== null &&
      typeof nativeCalendarMapping === "object" &&
      !Array.isArray(nativeCalendarMapping),
      "calendar_native_mapping_missing"
    );
    const nativeEventColumns = await gristApi(
      gristBaseUrl,
      apiKey,
      `/api/docs/${encodeURIComponent(documentId)}/tables/Compat_Events/columns?hidden=true`
    ) as { columns: Array<{ id: string; fields: Record<string, unknown> }> };
    assert(Array.isArray(nativeEventColumns.columns), "calendar_native_columns_missing");
    const eventColumnRef = (columnId: string): number =>
      positiveResultId(
        nativeEventColumns.columns.find((column) => column.id === columnId)?.fields.colRef,
        `calendar_native_ref:${columnId}`
      );
    const nativeMapping = nativeCalendarMapping as Record<string, unknown>;
    assert(nativeMapping.title === eventColumnRef("Title"), "calendar_native_title_ref_mismatch");
    assert(nativeMapping.startDate === eventColumnRef("Start"), "calendar_native_start_ref_mismatch");
    assert(nativeMapping.endDate === eventColumnRef("End"), "calendar_native_end_ref_mismatch");
    assert(nativeMapping.isAllDay === eventColumnRef("AllDay"), "calendar_native_all_day_ref_mismatch");
    assert(nativeMapping.type === eventColumnRef("Kind"), "calendar_native_type_ref_mismatch");
    const calendarPrior={titleColumnId:"Title",startDateColumnId:"Start",endDateColumnId:"End",allDayColumnId:"AllDay",typeColumnId:"Kind"};
    const calendarDesired={titleColumnId:"Title",startDateColumnId:"Start",allDayColumnId:"AllDay",typeColumnId:"Kind"};
    const calendarGuard={action:"update_widget",documentId,pageId,widgetId:calendarWidgetId,
      update:{calendarConfig:calendarDesired,expectedCalendarConfig:calendarPrior}};
    const calendarSnapshot=()=>Promise.all(["_grist_Views_section","_grist_Views_section_field"].map(table=>
      gristApi(gristBaseUrl,apiKey,`/api/docs/${encodeURIComponent(documentId)}/tables/${table}/records?hidden=true`)));
    const calendarBefore=await calendarSnapshot();
    for(const preview of [true,undefined]){
      await callToolExpectError(bridgeBaseUrl,"grist_change_ui",{...calendarGuard,...(preview?{preview}:{}),
        update:{...calendarGuard.update,expectedCalendarConfig:{...calendarDesired,endDateColumnId:"End",typeColumnId:undefined}}});
      assert(isDeepStrictEqual(await calendarSnapshot(),calendarBefore),"native_calendar_guard_conflict_changed");
    }
    const calendarPreview=resultJson(await callTool(bridgeBaseUrl,"grist_change_ui",{...calendarGuard,preview:true}),"native_calendar_guard_preview");
    assert(calendarPreview.pendingNativeDispatch===true&&isDeepStrictEqual(await calendarSnapshot(),calendarBefore),"native_calendar_guard_preview_changed");
    const calendarApplied=resultJson(await callTool(bridgeBaseUrl,"grist_change_ui",calendarGuard),"native_calendar_guard_apply");
    const calendarAfter=await calendarSnapshot();
    const calendarOptions=(snapshot:unknown[])=>{
      const section=(snapshot[0] as MetaRecords).records.find(row=>row.id===calendarWidgetId);
      assert(section,"native_calendar_guard_missing_section");
      const opts=JSON.parse(String(section.fields.options));
      return {...opts,customView:JSON.parse(String(opts.customView))};
    };
    assert(calendarApplied.changed===true&&calendarApplied.persistedCalendarConfigVerified===true&&
      isDeepStrictEqual(calendarOptions(calendarAfter),{...nativeCalendarOptions,customView:{...nativeCalendarCustomView,
        columnsMapping:{...nativeMapping,endDate:null}}})&&
      isDeepStrictEqual(calendarAfter[1],calendarBefore[1]),"native_calendar_guard_apply_wrong");
    const calendarReplay=resultJson(await callTool(bridgeBaseUrl,"grist_change_ui",calendarGuard),"native_calendar_guard_replay");
    assert(calendarReplay.changed===false&&calendarReplay.persistedCalendarConfigVerified===true&&
      isDeepStrictEqual(await calendarSnapshot(),calendarAfter),"native_calendar_guard_replay_changed");
    const calendarRestored=resultJson(await callTool(bridgeBaseUrl,"grist_change_ui",{...calendarGuard,
      update:{calendarConfig:calendarPrior,expectedCalendarConfig:calendarDesired}}),"native_calendar_guard_restore");
    const calendarRestoredSnapshot=await calendarSnapshot();
    assert(calendarRestored.changed===true&&calendarRestored.persistedCalendarConfigVerified===true&&
      isDeepStrictEqual(calendarOptions(calendarRestoredSnapshot),calendarOptions(calendarBefore))&&
      isDeepStrictEqual(calendarRestoredSnapshot[1],calendarBefore[1]),"native_calendar_guard_restore_wrong");

    const groupedSummary = resultJson(
      await callTool(bridgeBaseUrl, "grist_add_ui", {
        action: "add_widget",
        documentId,
        pageId,
        tableId: TABLE_ID,
        type: "record",
        groupByColumnIds: ["Name"]
      }),
      "grouped_summary"
    );
    const groupedSummaryInfo =
      groupedSummary.summary &&
      typeof groupedSummary.summary === "object" &&
      !Array.isArray(groupedSummary.summary)
        ? (groupedSummary.summary as Record<string, unknown>)
        : undefined;
    assert(groupedSummaryInfo?.sourceTableId === TABLE_ID, "grouped_summary_source_mismatch");
    assert(
      Array.isArray(groupedSummaryInfo?.groupByColumnIds) &&
        groupedSummaryInfo.groupByColumnIds.length === 1 &&
        groupedSummaryInfo.groupByColumnIds[0] === "Name",
      "grouped_summary_columns_mismatch"
    );

    const ensureSummary = (type: "record" | "chart", groupByColumnIds: string[]) =>
      callTool(bridgeBaseUrl, "grist_add_ui", {
        action: "ensure_widget", documentId, pageId, tableId: TABLE_ID, type, groupByColumnIds
      }).then(result => resultJson(result, "ensure_native_summary") as {
        changed: boolean; persistedWidgetVerified: boolean;
        widget: { id: number; tableId: string };
        summary: { sourceTableId: string; summaryTableId: string; groupByColumnIds: string[] };
      });
    const existingSummary = await ensureSummary("record", ["Name"]);
    assert(!existingSummary.changed && existingSummary.persistedWidgetVerified &&
      isDeepStrictEqual(existingSummary.widget, groupedSummary.widget), "ensure_summary_did_not_reuse_section");
    const summaryStyleRefusal=await callToolExpectError(bridgeBaseUrl,"grist_inspect",{
      action:"style_rule_set",documentId,tableId:existingSummary.summary.summaryTableId,
      targets:[{columnId:"Name"},{}]
    });
    assert(JSON.stringify(summaryStyleRefusal).includes("verified ordinary table"),
      "native_style_set_summary_provenance_not_checked");
    const summaryChart = await ensureSummary("chart", ["Name"]);
    const summaryChartReplay = await ensureSummary("chart", ["Name"]);
    assert(summaryChart.changed && summaryChart.persistedWidgetVerified &&
      summaryChart.widget.id > 0 && summaryChart.widget.id !== existingSummary.widget.id &&
      summaryChart.summary.summaryTableId === existingSummary.summary.summaryTableId &&
      !summaryChartReplay.changed && summaryChartReplay.persistedWidgetVerified &&
      summaryChartReplay.widget.id === summaryChart.widget.id,
      "ensure_summary_did_not_reuse_grouping_or_reconcile_replay");
    await callTool(bridgeBaseUrl, "grist_change_ui", {
      action: "delete_widget", documentId, pageId, widgetId: summaryChart.widget.id
    });

    // A summary preview must not create even the generated native summary
    // table, not merely leave the visible section list unchanged.
    const readSummaryPreviewState=()=>Promise.all([
      `/api/docs/${encodeURIComponent(documentId)}/tables?expand=column`,
      ...["_grist_Tables","_grist_Tables_column","_grist_Views","_grist_Views_section","_grist_Views_section_field"]
        .map(table=>`/api/docs/${encodeURIComponent(documentId)}/tables/${table}/records?hidden=true`)
    ].map(path=>gristApi(gristBaseUrl,apiKey,path)));
    const beforeSummaryPreview=await readSummaryPreviewState();
    const summaryPreview=resultJson(await callTool(bridgeBaseUrl,"grist_add_ui",{
      action:"ensure_widget",documentId,pageId,tableId:TABLE_ID,type:"record",groupByColumnIds:[],preview:true
    }),"native_summary_preview");
    assert(isDeepStrictEqual(summaryPreview,{documentId,pageId,preview:true,widgetId:null,pendingCreation:true})&&
      isDeepStrictEqual(await readSummaryPreviewState(),beforeSummaryPreview),"native_summary_preview_preservation");
    const grandTotalSummary = await ensureSummary("record", []);
    const grandTotalReplay = await ensureSummary("record", []);
    assert(
      grandTotalSummary.changed && grandTotalSummary.persistedWidgetVerified &&
      grandTotalSummary.summary.groupByColumnIds.length === 0 &&
      !grandTotalReplay.changed && grandTotalReplay.widget.id === grandTotalSummary.widget.id,
      "grand_total_summary_columns_mismatch"
    );

    const firstCard = resultJson(
      await callTool(bridgeBaseUrl, "grist_add_ui", {
        action: "add_widget",
        documentId,
        pageId,
        tableId: TABLE_ID,
        type: "single"
      }),
      "first_card"
    );
    const firstCardWidget =
      firstCard.widget && typeof firstCard.widget === "object" && !Array.isArray(firstCard.widget)
        ? (firstCard.widget as Record<string, unknown>)
        : undefined;
    const firstCardId = positiveResultId(firstCardWidget?.id, "first_card_id");

    await callTool(bridgeBaseUrl, "grist_change_ui", {
      action: "update_widget",
      documentId,
      pageId,
      widgetId: firstCardId,
      update: {
        cardLayout: {
          root: {
            kind: "group",
            children: [
              { kind: "field", columnId: "Name" },
              { kind: "field", columnId: "Qty" }
            ]
          }
        }
      }
    });
    const cardFieldsIntent = {
      action: "update_widget", documentId, pageId, widgetId: firstCardId,
      update: { visibleFields: [{ columnId: "Name" }] }
    };
    const readWidgetPreviewState = async () => Promise.all(
      ["_grist_Views_section","_grist_Views_section_field","_grist_Filters"].map(table =>
        gristApi(gristBaseUrl,apiKey,
          `/api/docs/${encodeURIComponent(documentId)}/tables/${table}/records?hidden=true`)));
    const guardedCardPrior={root:{kind:"group",children:[{kind:"field",columnId:"Name"},{kind:"field",columnId:"Qty"}]}};
    const guardedCardDesired={root:{kind:"group",children:[{kind:"field",columnId:"Qty"},{kind:"field",columnId:"Name"}]}};
    const cardGuard={action:"update_widget",documentId,pageId,widgetId:firstCardId,
      update:{cardLayout:guardedCardDesired,expectedCardLayout:guardedCardPrior}};
    const cardGuardBefore=await readWidgetPreviewState();
    for(const preview of [true,undefined]){
      await callToolExpectError(bridgeBaseUrl,"grist_change_ui",{...cardGuard,...(preview?{preview}:{}),
        update:{...cardGuard.update,expectedCardLayout:guardedCardDesired}});
    }
    const cardGuardPreview=resultJson(await callTool(bridgeBaseUrl,"grist_change_ui",{...cardGuard,preview:true}),"native_card_guard_preview");
    assert(cardGuardPreview.pendingNativeDispatch===true&&isDeepStrictEqual(await readWidgetPreviewState(),cardGuardBefore),
      "native_card_guard_preview_dispatched");
    const cardGuardApplied=resultJson(await callTool(bridgeBaseUrl,"grist_change_ui",cardGuard),"native_card_guard_apply");
    const cardGuardAfter=await readWidgetPreviewState();
    const cardGuardSection=(snapshot:unknown[])=>{
      const row=(snapshot[0] as MetaRecords).records.find(row=>row.id===firstCardId);
      assert(row,"native_card_guard_section_missing");
      return JSON.parse(String(row.fields.layoutSpec));
    };
    const cardGuardWithoutLayout=(snapshot:unknown[])=>[
      (snapshot[0] as MetaRecords).records.map(row=>row.id===firstCardId?{...row,fields:{...row.fields,layoutSpec:undefined}}:row),
      ...snapshot.slice(1)];
    const originalCardTree=cardGuardSection(cardGuardBefore);
    assert(cardGuardApplied.changed===true&&cardGuardApplied.persistedCardLayoutVerified===true&&
      isDeepStrictEqual(cardGuardSection(cardGuardAfter),{children:[...originalCardTree.children].reverse()})&&
      isDeepStrictEqual(cardGuardWithoutLayout(cardGuardAfter),cardGuardWithoutLayout(cardGuardBefore)),
      "native_card_guard_apply_wrong");
    const cardGuardReplay=resultJson(await callTool(bridgeBaseUrl,"grist_change_ui",cardGuard),"native_card_guard_replay");
    assert(cardGuardReplay.changed===false&&cardGuardReplay.persistedCardLayoutVerified===true&&
      isDeepStrictEqual(await readWidgetPreviewState(),cardGuardAfter),"native_card_guard_replay_dispatched");
    const cardGuardRestored=resultJson(await callTool(bridgeBaseUrl,"grist_change_ui",{...cardGuard,
      update:{cardLayout:guardedCardPrior,expectedCardLayout:guardedCardDesired}}),"native_card_guard_restore");
    const cardGuardRestoredState=await readWidgetPreviewState();
    assert(cardGuardRestored.changed===true&&cardGuardRestored.persistedCardLayoutVerified===true&&
      isDeepStrictEqual(cardGuardSection(cardGuardRestoredState),originalCardTree)&&
      isDeepStrictEqual(cardGuardWithoutLayout(cardGuardRestoredState),cardGuardWithoutLayout(cardGuardBefore)),
      "native_card_guard_restore_wrong");
    const cardPreviewBefore = await readWidgetPreviewState();
    const cardPreview = resultJson(await callTool(bridgeBaseUrl,"grist_change_ui",
      {...cardFieldsIntent,preview:true}),"native_widget_preview_pending");
    assert(isDeepStrictEqual(cardPreview,{
      documentId,pageId,widgetId:firstCardId,preview:true,pendingNativeDispatch:true
    }) && isDeepStrictEqual(await readWidgetPreviewState(),cardPreviewBefore),
      "native_widget_preview_preservation");
    await callTool(bridgeBaseUrl, "grist_change_ui", cardFieldsIntent);
    const cardPreviewApplied = await readWidgetPreviewState();
    // Public field order is not the native absolute position. Grist may
    // canonicalize parentPos even when the requested single field is retained.
    // The existing writer requests position 1 in that case, so qualify dispatch
    // against the actual native preflight, not a logical no-change assumption.
    const retainedCardFields=(cardPreviewApplied[1] as MetaRecords).records
      .filter(row=>row.fields.parentId===firstCardId);
    assert(retainedCardFields.length===1&&typeof retainedCardFields[0]!.fields.parentPos==="number"&&
      Number.isFinite(retainedCardFields[0]!.fields.parentPos),"native_widget_preview_replay_fixture");
    const cardReplayDispatch=retainedCardFields[0]!.fields.parentPos!==1;
    const cardPreviewReplay = resultJson(await callTool(bridgeBaseUrl,"grist_change_ui",
      {...cardFieldsIntent,preview:true}),"native_widget_preview_replay");
    assert(isDeepStrictEqual(cardPreviewReplay,{
      documentId,pageId,widgetId:firstCardId,preview:true,pendingNativeDispatch:cardReplayDispatch
    }),"native_widget_preview_replay_dispatch");
    assert(isDeepStrictEqual(await readWidgetPreviewState(),cardPreviewApplied),
      "native_widget_preview_replay_preservation");
    await callTool(bridgeBaseUrl, "grist_change_ui", {
      action: "update_widget",
      documentId,
      pageId,
      widgetId: firstCardId,
      update: { cardLayout: { root: { kind: "field", columnId: "Name" } } }
    });

    const secondCard = resultJson(
      await callTool(bridgeBaseUrl, "grist_add_ui", {
        action: "add_widget",
        documentId,
        pageId,
        tableId: TABLE_ID,
        type: "single"
      }),
      "second_card"
    );
    const secondCardWidget =
      secondCard.widget && typeof secondCard.widget === "object" && !Array.isArray(secondCard.widget)
        ? (secondCard.widget as Record<string, unknown>)
        : undefined;
    const secondCardId = positiveResultId(secondCardWidget?.id, "second_card_id");
    await callTool(bridgeBaseUrl, "grist_change_ui", {
      action: "update_widget",
      documentId,
      pageId,
      widgetId: secondCardId,
      update: {
        cardLayout: {
          root: {
            kind: "group",
            children: [
              { kind: "field", columnId: "Name" },
              { kind: "field", columnId: "Qty" }
            ]
          }
        }
      }
    });
    await callTool(bridgeBaseUrl, "grist_change_ui", {
      action: "update_widget",
      documentId,
      pageId,
      widgetId: secondCardId,
      update: { visibleFields: [{ columnId: "Name" }] }
    });
    await callTool(bridgeBaseUrl, "grist_change_ui", {
      action: "update_widget",
      documentId,
      pageId,
      widgetId: secondCardId,
      update: {
        visibleFields: [{ columnId: "Name" }, { columnId: "Qty" }]
      }
    });
    await callTool(bridgeBaseUrl, "grist_change_ui", {
      action: "update_widget",
      documentId,
      pageId,
      widgetId: secondCardId,
      update: {
        cardLayout: {
          root: {
            kind: "group",
            children: [
              { kind: "field", columnId: "Name" },
              { kind: "field", columnId: "Qty" }
            ]
          }
        }
      }
    });

    const custom = resultJson(await callTool(bridgeBaseUrl, "grist_add_ui", {
      action: "add_widget", documentId, pageId, tableId: TABLE_ID, type: "custom"
    }), "custom_widget");
    const customWidgetId = positiveResultId((custom.widget as Record<string, unknown>)?.id, "custom_widget_id");
    const trusted = resultJson(await callTool(bridgeBaseUrl, "grist_add_ui", {
      action: "add_widget", documentId, pageId, tableId: TABLE_ID, type: "custom"
    }), "new_trusted_widget");
    const trustedId = positiveResultId((trusted.widget as Record<string, unknown>)?.id, "trusted_id");
    await callToolExpectError(bridgeBaseUrl, "grist_change_ui", {
      action: "install_trusted_widget", documentId, pageId, widgetId: trustedId,
      trustedKey: "unapproved", confirmExternalWidget: true
    });
    const installed = resultJson(await callTool(bridgeBaseUrl, "grist_change_ui", {
      action: "install_trusted_widget", documentId, pageId, widgetId: trustedId,
      trustedKey: "compat", confirmExternalWidget: true
    }), "trusted_install") as {changed:boolean;persistedWidgetVerified:boolean;remoteCodeExecutionQualified:boolean};
    assert(installed.changed && installed.persistedWidgetVerified &&
      installed.remoteCodeExecutionQualified === false, "trusted_widget_install_unverified");
    const trustedNative = await gristApi(gristBaseUrl, apiKey,
      "/api/docs/" + encodeURIComponent(documentId) + "/tables/_grist_Views_section/records?hidden=true") as MetaRecords;
    const trustedRow = trustedNative.records.find(row => row.id === trustedId);
    const trustedView = JSON.parse(JSON.parse(trustedRow?.fields.options as string).customView);
    assert(trustedView.widgetId === "@test/compat#compact" &&
      trustedView.widgetDef.widgetId === "@test/compat#compact" && trustedView.access === "none" &&
      trustedView.widgetDef.url === "https://widgets.example.org/compat/v1.0.0/index.html",
      "trusted_widget_native_identity_or_zero_access_missing");
    const repeatedInstall = resultJson(await callTool(bridgeBaseUrl, "grist_change_ui", {
      action: "install_trusted_widget", documentId, pageId, widgetId: trustedId,
      trustedKey: "compat", confirmExternalWidget: true
    }), "trusted_install_idempotent") as {changed:boolean};
    assert(!repeatedInstall.changed, "trusted_widget_install_repeated");
    await callToolExpectError(bridgeBaseUrl, "grist_change_ui", {
      action: "update_trusted_widget_revision", documentId, pageId, widgetId: trustedId,
      previousTrustedKey: "unapproved", trustedKey: "compat-v2", confirmExternalWidget: true
    });
    const upgraded = resultJson(await callTool(bridgeBaseUrl, "grist_change_ui", {
      action: "update_trusted_widget_revision", documentId, pageId, widgetId: trustedId,
      previousTrustedKey: "compat", trustedKey: "compat-v2", confirmExternalWidget: true
    }), "trusted_revision_upgrade") as {changed:boolean;persistedWidgetVerified:boolean};
    assert(upgraded.changed && upgraded.persistedWidgetVerified,
      "trusted_revision_not_verified");
    const upgradedRows = await gristApi(gristBaseUrl, apiKey,
      "/api/docs/" + encodeURIComponent(documentId) + "/tables/_grist_Views_section/records?hidden=true") as MetaRecords;
    const upgradedRow = upgradedRows.records.find(row => row.id === trustedId);
    const upgradedView = JSON.parse(JSON.parse(upgradedRow?.fields.options as string).customView);
    assert(upgradedView.widgetDef.url === "https://widgets.example.org/compat/v1.0.1/index.html" &&
      upgradedView.widgetId === "@test/compat#compact" &&
      upgradedView.widgetDef.widgetId === "@test/compat#compact" && upgradedView.access === "none" &&
      upgradedView.columnsMapping == null, "trusted_revision_native_state_wrong");
    const repeatUpgrade = resultJson(await callTool(bridgeBaseUrl, "grist_change_ui", {
      action: "update_trusted_widget_revision", documentId, pageId, widgetId: trustedId,
      previousTrustedKey: "compat", trustedKey: "compat-v2", confirmExternalWidget: true
    }), "trusted_revision_repeat") as {changed:boolean};
    assert(!repeatUpgrade.changed, "trusted_revision_repeated");

    const referenceRequest = {
      action: "configure_trusted_widget_references", documentId, pageId, widgetId: trustedId,
      trustedKey: "compat-v2", confirmExternalWidget: true,
      tables: { items: TABLE_ID, customers: "Compat_Customers" },
      columns: { display: "Name", quantity: "Qty" }
    };
    await callToolExpectError(bridgeBaseUrl, "grist_change_ui", {
      ...referenceRequest, columns: { display: "Qty", quantity: "Qty" }
    });
    await callToolExpectError(bridgeBaseUrl, "grist_change_ui", {
      ...referenceRequest, trustedKey: "compat"
    });
    await callTool(bridgeBaseUrl, "grist_change_ui", {
      action: "update_widget", documentId, pageId, widgetId: trustedId,
      update: { customWidgetSettings: { optionsPatch: { keepFixture: "keep" } } }
    });
    const refResult = resultJson(await callTool(bridgeBaseUrl, "grist_change_ui", referenceRequest),
      "trusted_reference_options");
    const refReplay = resultJson(await callTool(bridgeBaseUrl, "grist_change_ui", referenceRequest),
      "trusted_reference_replay");
    assert(refResult.changed === true && refResult.persistedOptionsVerified === true &&
      refResult.remoteCodeExecutionQualified === false && refReplay.changed === false &&
      !JSON.stringify(refResult).includes("columnRef"), "trusted_reference_contract_wrong");
    const readTrustedView = async () => {
      const native = await gristApi(gristBaseUrl, apiKey,
        `/api/docs/${encodeURIComponent(documentId)}/tables/_grist_Views_section/records?hidden=true`) as MetaRecords;
      const row = native.records.find(section => section.id === trustedId);
      return JSON.parse(JSON.parse(row?.fields.options as string).customView);
    };
    const readColumn = async (table: string, column: string) => {
      const native = await gristApi(gristBaseUrl, apiKey,
        `/api/docs/${encodeURIComponent(documentId)}/tables/${table}/columns`) as {
          columns: Array<{ id: string; fields: { parentId: number; colRef: number } }>
        };
      const fields = native.columns.find(candidate => candidate.id === column)?.fields;
      assert(fields && fields.parentId > 0 && fields.colRef > 0, "trusted_reference_native_binding_absent");
      return { tableRef: fields!.parentId, columnRef: fields!.colRef };
    };
    const displayBinding = await readColumn("Compat_Customers", "Name");
    const quantityBinding = await readColumn(TABLE_ID, "Qty");
    const expectedOptions = {
      layout: { compact: true }, version: 2,
      tables: { items: quantityBinding.tableRef, customers: displayBinding.tableRef },
      bindings: { display: displayBinding, quantity: quantityBinding }
    };
    assert(isDeepStrictEqual(await readTrustedView(), {
      ...upgradedView, widgetOptions: { keepFixture: "keep", fixtureConfig: expectedOptions }
    }), "trusted_reference_native_state_wrong");
    const replacedReference = resultJson(await callTool(bridgeBaseUrl, "grist_change_ui", {
      ...referenceRequest, columns: { display: "Name", quantity: "Name" }
    }), "trusted_reference_replacement");
    assert(replacedReference.changed === true && isDeepStrictEqual(
      (await readTrustedView()).widgetOptions.fixtureConfig.bindings.quantity, await readColumn(TABLE_ID, "Name")
    ), "trusted_reference_replacement_wrong");
    await callTool(bridgeBaseUrl, "grist_change_ui", {
      action: "update_widget", documentId, pageId, widgetId: trustedId,
      update: { customWidgetSettings: { access: "read table", confirmDataAccess: true } }
    });
    const activeView = await readTrustedView();
    await callToolExpectError(bridgeBaseUrl, "grist_change_ui", referenceRequest);
    assert(activeView.access === "read table" && isDeepStrictEqual(await readTrustedView(), activeView),
      "trusted_reference_active_widget_changed");

    const directDocumentId = createdDocumentId(resultJson(await callTool(bridgeBaseUrl, "grist_add_structure", {
      action: "create_document", workspaceId, name: "Compatibility Direct Widget"
    }), "native_direct_widget_doc"), "create_document");
    const directTableId = "Samples";
    await callTool(bridgeBaseUrl, "grist_add_structure", {
      action: "ensure_tables", documentId: directDocumentId,
      tables: [{ id: directTableId, columns: [{ id: "Name", fields: { type: "Text", isFormula: false } }] }]
    });
    const directPage = resultJson(await callTool(bridgeBaseUrl, "grist_add_ui", {
      action: "ensure_page", documentId: directDocumentId, tableId: directTableId, name: "Approved Widget"
    }), "native_direct_page") as { page: { id: number } };
    const directPageId = directPage.page.id;
    const direct = resultJson(await callTool(bridgeBaseUrl, "grist_add_ui", {
      action: "add_widget", documentId: directDocumentId, pageId: directPageId, tableId: directTableId, type: "custom"
    }), "new_direct_trusted_widget");
    const directId = positiveResultId((direct.widget as Record<string, unknown>)?.id, "trusted_direct_id");
    const directRequest = { action: "install_trusted_widget", documentId: directDocumentId, pageId: directPageId,
      widgetId: directId, trustedKey: "compat-direct", confirmExternalWidget: true };
    const initialDirect = resultJson(await callTool(bridgeBaseUrl, "grist_change_ui", directRequest),
      "trusted_direct_install");
    const replayDirect = resultJson(await callTool(bridgeBaseUrl, "grist_change_ui", directRequest),
      "trusted_direct_replay");
    assert(initialDirect.changed === true && initialDirect.persistedWidgetVerified === true &&
      replayDirect.changed === false && !JSON.stringify(initialDirect).includes("widgets.example.org"),
      "trusted_direct_install_contract_wrong");
    await callTool(bridgeBaseUrl, "grist_change_ui", {
      action: "update_widget", documentId: directDocumentId, pageId: directPageId, widgetId: directId,
      update: { customWidgetSettings: { optionsPatch: { fixtureMode: "test" } } }
    });
    const directSections = await gristApi(gristBaseUrl, apiKey,
      `/api/docs/${encodeURIComponent(directDocumentId)}/tables/_grist_Views_section/records?hidden=true`) as MetaRecords;
    const directRow = directSections.records.find(section => section.id === directId);
    const directView = JSON.parse(JSON.parse(directRow?.fields.options as string).customView);
    assert(directView.url === "https://widgets.example.org/compat/index.html" &&
      directView.widgetId === null && directView.widgetDef === null && directView.access === "none" &&
      directView.widgetOptions.fixtureMode === "test", "trusted_direct_native_selection_wrong");

    const linkedGrid = resultJson(await callTool(bridgeBaseUrl, "grist_add_ui", {
      action: "add_widget", documentId: directDocumentId, pageId: directPageId, tableId: directTableId, type: "record"
    }), "trusted_link_target");
    const linkedGridId = positiveResultId((linkedGrid.widget as Record<string, unknown>)?.id, "trusted_link_target_id");
    const sourceLink = {
      action: "update_widget", documentId: directDocumentId, pageId: directPageId, widgetId: linkedGridId,
      update: { selectBy: { sourceWidgetId: directId, trustedSourceKey: "compat-direct" } }
    };
    await callToolExpectError(bridgeBaseUrl, "grist_change_ui", sourceLink);
    await callToolExpectError(bridgeBaseUrl, "grist_change_ui", {...sourceLink,preview:true});
    await callTool(bridgeBaseUrl, "grist_change_ui", {
      action: "update_widget", documentId: directDocumentId, pageId: directPageId, widgetId: directId,
      update: { customWidgetSettings: { access: "full" } }
    });
    await callToolExpectError(bridgeBaseUrl, "grist_change_ui", {
      ...sourceLink, update: { selectBy: { sourceWidgetId: directId } }
    });
    await callTool(bridgeBaseUrl, "grist_change_ui", {
      ...sourceLink, widgetId: directId, update: { selectBy: { sourceWidgetId: linkedGridId } }
    });
    await callToolExpectError(bridgeBaseUrl, "grist_change_ui", sourceLink);
    await callTool(bridgeBaseUrl, "grist_change_ui", {
      ...sourceLink, widgetId: directId, update: { selectBy: null }
    });
    const readLinkPreviewState=()=>gristApi(gristBaseUrl,apiKey,
      `/api/docs/${encodeURIComponent(directDocumentId)}/tables/_grist_Views_section/records?hidden=true`);
    const linkPreviewBefore=await readLinkPreviewState();
    const linkPreviewResult={documentId:directDocumentId,pageId:directPageId,widgetId:linkedGridId,preview:true};
    assert(isDeepStrictEqual(resultJson(await callTool(bridgeBaseUrl,"grist_change_ui",
      {...sourceLink,preview:true}),"trusted_link_preview"),
      {...linkPreviewResult,pendingNativeDispatch:true}) &&
      isDeepStrictEqual(await readLinkPreviewState(),linkPreviewBefore),"trusted_link_preview_preservation");
    resultJson(await callTool(bridgeBaseUrl, "grist_change_ui", sourceLink), "trusted_link");
    resultJson(await callTool(bridgeBaseUrl, "grist_change_ui", sourceLink), "trusted_link_replay");
    const linkPreviewApplied=await readLinkPreviewState();
    assert(isDeepStrictEqual(resultJson(await callTool(bridgeBaseUrl,"grist_change_ui",
      {...sourceLink,preview:true}),"trusted_link_preview_replay"),
      {...linkPreviewResult,pendingNativeDispatch:false}) &&
      isDeepStrictEqual(await readLinkPreviewState(),linkPreviewApplied),"trusted_link_preview_replay_preservation");
    const linkedSections = await gristApi(gristBaseUrl, apiKey,
      `/api/docs/${encodeURIComponent(directDocumentId)}/tables/_grist_Views_section/records?hidden=true`) as MetaRecords;
    const linkedSection = linkedSections.records.find(section => section.id === linkedGridId);
    const activeDirect = linkedSections.records.find(section => section.id === directId);
    assert(JSON.parse(JSON.parse(activeDirect?.fields.options as string).customView).access === "full",
      "trusted_standing_full_access_not_persisted");
    assert(linkedSection?.fields.linkSrcSectionRef === directId &&
      linkedSection.fields.linkSrcColRef === 0 && linkedSection.fields.linkTargetColRef === 0,
      "trusted_link_native_state_wrong");

    // Approved cursor-only custom revision: verify native reciprocal metadata
    // and replay from both edges. The inert fixture does not execute remote code.
    const cursorIds: number[] = [];
    for (const type of ["custom", "record"]) {
      const created = resultJson(await callTool(bridgeBaseUrl, "grist_add_ui", {
        action: "add_widget", documentId: directDocumentId, pageId: directPageId, tableId: directTableId, type
      }), "trusted_cursor_pair_widget");
      cursorIds.push(positiveResultId((created.widget as Record<string, unknown>)?.id, "trusted_cursor_pair_id"));
    }
    const [cursorCustom, cursorGrid] = cursorIds as [number, number];
    await callTool(bridgeBaseUrl, "grist_change_ui", {
      ...directRequest, widgetId: cursorCustom, trustedKey: "compat-cursor"
    });
    await callTool(bridgeBaseUrl, "grist_change_ui", {
      ...sourceLink, widgetId: cursorCustom,
      update: { customWidgetSettings: { access: "read table", confirmDataAccess: true } }
    });
    const ordinaryEdge = { ...sourceLink, widgetId: cursorCustom,
      update: { selectBy: { sourceWidgetId: cursorGrid } } };
    const cursorEdge = { ...sourceLink, widgetId: cursorGrid,
      update: { selectBy: { sourceWidgetId: cursorCustom, trustedSourceKey: "compat-cursor" } } };
    const readCursorSections = () => gristApi(gristBaseUrl, apiKey,
      `/api/docs/${encodeURIComponent(directDocumentId)}/tables/_grist_Views_section/records?hidden=true`) as Promise<MetaRecords>;
    await callTool(bridgeBaseUrl, "grist_change_ui", ordinaryEdge);
    const cursorBefore = await readCursorSections();
    await callToolExpectError(bridgeBaseUrl, "grist_change_ui", {
      ...cursorEdge, update: { selectBy: { sourceWidgetId: cursorCustom } }
    });
    assert(isDeepStrictEqual(await readCursorSections(), cursorBefore), "trusted_cursor_unapproved_changed_state");
    await callTool(bridgeBaseUrl, "grist_change_ui", cursorEdge);
    const cursorAfter = await readCursorSections();
    const gridRow = cursorAfter.records.find(row => row.id === cursorGrid);
    const customRow = cursorAfter.records.find(row => row.id === cursorCustom);
    assert(gridRow?.fields.linkSrcSectionRef === cursorCustom &&
      customRow?.fields.linkSrcSectionRef === cursorGrid &&
      gridRow.fields.linkSrcColRef === 0 && gridRow.fields.linkTargetColRef === 0 &&
      customRow.fields.linkSrcColRef === 0 && customRow.fields.linkTargetColRef === 0 &&
      isDeepStrictEqual(cursorAfter.records.filter(row => row.id !== cursorGrid),
        cursorBefore.records.filter(row => row.id !== cursorGrid)), "trusted_cursor_pair_native_state_wrong");
    await callTool(bridgeBaseUrl, "grist_change_ui", ordinaryEdge);
    await callTool(bridgeBaseUrl, "grist_change_ui", cursorEdge);
    assert(isDeepStrictEqual(await readCursorSections(), cursorAfter), "trusted_cursor_pair_replay_changed_state");
    await callTool(bridgeBaseUrl, "grist_change_ui", {
      ...cursorEdge, update: { selectBy: null }
    });
    assert(isDeepStrictEqual(await readCursorSections(), cursorBefore), "trusted_cursor_pair_clear_wrong");
    console.log("trusted same-table custom cursor pair: native persistence, replay, clear: PASS");

    // Same ordinary native table: a grid and a Form may select each other by
    // cursor, without changing the existing custom widget link or grants.
    const pairIds: number[] = [];
    for (const type of ["record", "form"]) {
      const created = resultJson(await callTool(bridgeBaseUrl, "grist_add_ui", {
        action: "add_widget", documentId: directDocumentId, pageId: directPageId,
        tableId: directTableId, type
      }), "native_cursor_pair_widget");
      pairIds.push(positiveResultId((created.widget as Record<string, unknown>)?.id, "native_cursor_pair_id"));
    }
    const [pairGrid, pairForm] = pairIds as [number, number];
    const pairPath = `/api/docs/${encodeURIComponent(directDocumentId)}/tables/_grist_Views_section/records?hidden=true`;
    const pairBefore = await gristApi(gristBaseUrl, apiKey, pairPath) as MetaRecords;
    const pairLink = (widgetId: number, sourceWidgetId: number) => callTool(bridgeBaseUrl, "grist_change_ui", {
      action: "update_widget", documentId: directDocumentId, pageId: directPageId, widgetId,
      update: { selectBy: { sourceWidgetId } }
    });
    resultJson(await pairLink(pairForm, pairGrid), "native_cursor_pair_first");
    resultJson(await pairLink(pairGrid, pairForm), "native_cursor_pair_second");
    resultJson(await pairLink(pairGrid, pairForm), "native_cursor_pair_replay");
    const pairAfter = await gristApi(gristBaseUrl, apiKey, pairPath) as MetaRecords;
    const pairOnly = (rows: MetaRecords) => rows.records.filter(row => !pairIds.includes(row.id));
    const hasPairLink = (rows: MetaRecords, target: number, source: number) => {
      const section = rows.records.find(row => row.id === target);
      return section?.fields.linkSrcSectionRef === source &&
        section.fields.linkSrcColRef === 0 && section.fields.linkTargetColRef === 0;
    };
    assert(hasPairLink(pairAfter, pairGrid, pairForm) && hasPairLink(pairAfter, pairForm, pairGrid) &&
      isDeepStrictEqual(pairOnly(pairAfter), pairOnly(pairBefore)), "native_cursor_pair_unverified");
    resultJson(await callTool(bridgeBaseUrl, "grist_change_ui", {
      action: "update_widget", documentId: directDocumentId, pageId: directPageId,
      widgetId: pairGrid, update: { selectBy: null }
    }), "native_cursor_pair_clear");
    const pairCleared = await gristApi(gristBaseUrl, apiKey, pairPath) as MetaRecords;
    assert(hasPairLink(pairCleared, pairForm, pairGrid) && hasPairLink(pairCleared, pairGrid, 0) &&
      isDeepStrictEqual(pairOnly(pairCleared), pairOnly(pairBefore)), "native_cursor_pair_clear_unverified");

    const summaryLinkTable = "LinkSummaryRows";
    resultJson(await callTool(bridgeBaseUrl, "grist_add_structure", {
      action: "ensure_tables", documentId: directDocumentId,
      tables: [{ id: summaryLinkTable, columns: [
        { id: "Selected", fields: { type: `Ref:${directTableId}`, isFormula: false } }
      ] }]
    }), "summary_link_source_table");
    const summaryLink = resultJson(await callTool(bridgeBaseUrl, "grist_add_ui", {
      action: "ensure_widget", documentId: directDocumentId, pageId: directPageId,
      tableId: summaryLinkTable, type: "record", groupByColumnIds: ["Selected"]
    }), "summary_link_widget") as { widget: { id: number }; summary: { summaryTableId: string } };
    const summaryLinkId = positiveResultId(summaryLink.widget.id, "summary_link_widget_id");
    const nativeSummaryLinkColumns = await gristApi(gristBaseUrl, apiKey,
      `/api/docs/${encodeURIComponent(directDocumentId)}/tables/${encodeURIComponent(summaryLink.summary.summaryTableId)}/columns`) as
      { columns: Array<{ id: string; fields: Record<string, unknown> }> };
    const summaryLinkRef = positiveResultId(
      nativeSummaryLinkColumns.columns.find(column => column.id === "Selected")?.fields.colRef,
      "summary_link_target_ref");
    const summaryLinkBefore = await gristApi(gristBaseUrl, apiKey, pairPath) as MetaRecords;
    const summaryLinkUpdate = (selectBy: Record<string, unknown> | null) => callTool(bridgeBaseUrl, "grist_change_ui", {
      action: "update_widget", documentId: directDocumentId, pageId: directPageId,
      widgetId: summaryLinkId, update: { selectBy }
    });
    await callToolExpectError(bridgeBaseUrl, "grist_change_ui", {
      action: "update_widget", documentId: directDocumentId, pageId: directPageId,
      widgetId: summaryLinkId, update: { selectBy: { sourceWidgetId: pairGrid, targetColumnId: "group" } }
    });
    const rejectedSummaryLink = await gristApi(gristBaseUrl, apiKey, pairPath) as MetaRecords;
    assert(isDeepStrictEqual(rejectedSummaryLink, summaryLinkBefore), "summary_link_rejection_mutated");
    const groupSelect = { sourceWidgetId: pairGrid, targetColumnId: "Selected" };
    resultJson(await summaryLinkUpdate(groupSelect), "summary_link_write");
    resultJson(await summaryLinkUpdate(groupSelect), "summary_link_replay");
    const linkedSummary = await gristApi(gristBaseUrl, apiKey, pairPath) as MetaRecords;
    const summaryLinkRecord = linkedSummary.records.find(record => record.id === summaryLinkId);
    const withoutLinkedSummary = (rows: MetaRecords) => rows.records.filter(record => record.id !== summaryLinkId);
    assert(summaryLinkRecord?.fields.linkSrcSectionRef === pairGrid &&
      summaryLinkRecord.fields.linkSrcColRef === 0 &&
      summaryLinkRecord.fields.linkTargetColRef === summaryLinkRef &&
      isDeepStrictEqual(withoutLinkedSummary(linkedSummary), withoutLinkedSummary(summaryLinkBefore)),
      "summary_link_postcondition");
    resultJson(await summaryLinkUpdate(null), "summary_link_clear");
    const clearedSummaryLink = await gristApi(gristBaseUrl, apiKey, pairPath) as MetaRecords;
    assert(isDeepStrictEqual(clearedSummaryLink, summaryLinkBefore), "summary_link_clear_unverified");

    // Cross-table native column links must be attributed to their actual endpoint table.
    const ordinaryLink=resultJson(await callTool(bridgeBaseUrl,"grist_add_ui",{
      action:"add_widget",documentId:directDocumentId,pageId:directPageId,
      tableId:summaryLinkTable,type:"record"
    }),"native_incoming_link_widget") as {widget:{id:number}};
    const ordinaryLinkId=ordinaryLink.widget.id;
    const changeLink=(widgetId:number,selectBy:Record<string,unknown>|null)=>callTool(bridgeBaseUrl,"grist_change_ui",{
      action:"update_widget",documentId:directDocumentId,pageId:directPageId,widgetId,update:{selectBy}
    });
    const readIncomingLink=async()=>resultJson(await callTool(bridgeBaseUrl,"grist_inspect",{
      action:"column_dependencies",documentId:directDocumentId,tableId:summaryLinkTable,columnId:"Selected"
    }),"native_incoming_link") as {widgetSelectBy:{references:unknown[]}};
    await changeLink(pairGrid,{sourceWidgetId:ordinaryLinkId,sourceColumnId:"Selected"});
    assert((await readIncomingLink()).widgetSelectBy.references.some(ref=>isDeepStrictEqual(ref,{
      pageId:directPageId,widgetId:pairGrid,tableId:directTableId,endpoint:"source",sourceWidgetId:ordinaryLinkId
    })),"native_incoming_source_link_wrong");
    await changeLink(pairGrid,null);
    await changeLink(ordinaryLinkId,{sourceWidgetId:pairGrid,targetColumnId:"Selected"});
    assert((await readIncomingLink()).widgetSelectBy.references.some(ref=>isDeepStrictEqual(ref,{
      pageId:directPageId,widgetId:ordinaryLinkId,tableId:summaryLinkTable,endpoint:"target",sourceWidgetId:pairGrid
    })),"native_incoming_target_link_wrong");
    await changeLink(ordinaryLinkId,null);
    assert((await readIncomingLink()).widgetSelectBy.references.length===0,"native_incoming_cleared_link_wrong");

    // Native grouped summary -> ordinary detail grid, using the zero-column main-node link.
    {
      const doc=createdDocumentId(resultJson(await callTool(bridgeBaseUrl,"grist_add_structure",{
        action:"create_document",workspaceId,name:"Compatibility Summary Drill-down"}),"summary_drill_doc"),"create_document");
      await callTool(bridgeBaseUrl,"grist_add_structure",{action:"ensure_tables",documentId:doc,tables:[
        {id:"Orders",columns:[{id:"Region",fields:{type:"Text",isFormula:false}},
          {id:"State",fields:{type:"Text",isFormula:false}},{id:"Amount",fields:{type:"Numeric",isFormula:false}}]},
        {id:"Other",columns:[{id:"Name",fields:{type:"Text",isFormula:false}}]}
      ]});
      const page=resultJson(await callTool(bridgeBaseUrl,"grist_add_ui",{action:"ensure_page",documentId:doc,
        tableId:"Orders",name:"Drill Down"}),"summary_drill_page") as {page:{id:number}};
      const pageId=page.page.id;
      const add=async(tableId:string,groupByColumnIds?:string[])=>{
        const result=resultJson(await callTool(bridgeBaseUrl,"grist_add_ui",{
          action:"ensure_widget",documentId:doc,pageId,tableId,type:"record",
          ...(groupByColumnIds===undefined?{}:{groupByColumnIds})}),"summary_drill_widget") as {widget:{id:number}};
        return result.widget.id;
      };
      const detail=await add("Orders"),summary=await add("Orders",["Region","State"]),
        other=await add("Other"),total=await add("Orders",[]);
      await callTool(bridgeBaseUrl,"grist_add_records",{documentId:doc,tableId:"Orders",records:[
        {fields:{Region:"West",State:"Open",Amount:10}},{fields:{Region:"West",State:"Closed",Amount:20}},
        {fields:{Region:"East",State:"Open",Amount:30}}]});
      const readSections=()=>gristApi(gristBaseUrl,apiKey,
        "/api/docs/"+encodeURIComponent(doc)+"/tables/_grist_Views_section/records?hidden=true") as Promise<MetaRecords>;
      const inspect=resultJson(await callTool(bridgeBaseUrl,"grist_inspect",{action:"page_widgets",documentId:doc,pageId}),
        "summary_drill_options") as {widgets:Array<{id:number;directSelectByOptions:Array<{sourceWidgetId:number}>}>};
      const offered=inspect.widgets.find(widget=>widget.id===detail)?.directSelectByOptions??[];
      assert(offered.some(option=>option.sourceWidgetId===summary)&&
        !offered.some(option=>option.sourceWidgetId===total||option.sourceWidgetId===other),"summary_drill_options_wrong");
      const before=await readSections();
      const request=(widgetId:number,sourceWidgetId:number|null)=>({action:"update_widget",documentId:doc,pageId,widgetId,
        update:{selectBy:sourceWidgetId===null?null:{sourceWidgetId}}});
      for(const invalid of [request(detail,total),request(summary,detail),request(other,summary)])
        await callToolExpectError(bridgeBaseUrl,"grist_change_ui",invalid);
      assert(isDeepStrictEqual(await readSections(),before),"summary_drill_refusal_changed_state");
      await callTool(bridgeBaseUrl,"grist_change_ui",request(detail,summary));
      const after=await readSections(),linked=after.records.find(row=>row.id===detail);
      assert(linked?.fields.linkSrcSectionRef===summary&&linked.fields.linkSrcColRef===0&&linked.fields.linkTargetColRef===0&&
        isDeepStrictEqual(after.records.filter(row=>row.id!==detail),before.records.filter(row=>row.id!==detail)),
        "summary_drill_native_link_wrong");
      await callTool(bridgeBaseUrl,"grist_change_ui",request(detail,summary));
      assert(isDeepStrictEqual(await readSections(),after),"summary_drill_replay_changed_state");
      await callTool(bridgeBaseUrl,"grist_change_ui",request(detail,null));
      assert(isDeepStrictEqual(await readSections(),before),"summary_drill_clear_changed_state");
    }

    const configuredCustom = resultJson(await callTool(bridgeBaseUrl, "grist_change_ui", {
      action: "update_widget", documentId, pageId, widgetId: customWidgetId,
      update: { customWidgetSettings: { access: "none", columnsMapping: { title: "Name" } } }
    }), "custom_settings");
    const customSettings = (configuredCustom.widget as Record<string, unknown>)?.customWidgetSettings as Record<string, unknown>;
    assert(customSettings?.access === "none", "native_empty_custom_settings_not_configured");
    assert((customSettings?.columnsMapping as Record<string, unknown>)?.title === "Name", "custom_mapping_not_stable");
    const incomingCustom=resultJson(await callTool(bridgeBaseUrl,"grist_inspect",{
      action:"column_dependencies",documentId,tableId:TABLE_ID,columnId:"Name"
    }),"native_incoming_custom_mapping") as {customWidgetMapping:{references:unknown[]}};
    assert(incomingCustom.customWidgetMapping.references.some(ref=>isDeepStrictEqual(ref,{
      pageId,widgetId:customWidgetId,tableId:TABLE_ID
    })),"native_incoming_custom_mapping_wrong");
    const sections = await gristApi(gristBaseUrl, apiKey, `/api/docs/${encodeURIComponent(documentId)}/tables/_grist_Views_section/records`) as { records: Array<{ id: number; fields: Record<string, unknown> }> };
    const customSection = sections.records.find((section) => section.id === customWidgetId);
    const nativeOptions = JSON.parse(customSection?.fields.options as string) as Record<string, unknown>;
    assert(typeof nativeOptions.customView === "string", "custom_settings_not_native_encoded");
    const nativeCustomView = JSON.parse(nativeOptions.customView as string) as Record<string, unknown>;
    nativeCustomView.url = "https://widget.example.invalid/private-canary";
    nativeCustomView.pluginId = "private-plugin-canary";
    nativeOptions.customView = JSON.stringify(nativeCustomView);
    nativeOptions.keepCanary = true;
    await gristApi(gristBaseUrl, apiKey, `/api/docs/${encodeURIComponent(documentId)}/apply`, {
      method: "POST", body: JSON.stringify([["UpdateRecord", "_grist_Views_section", customWidgetId, { options: JSON.stringify(nativeOptions) }]])
    });
    await callToolExpectError(bridgeBaseUrl, "grist_change_ui", {
      action: "update_widget", documentId, pageId, widgetId: customWidgetId,
      update: { customWidgetSettings: { access: "read table" } }
    });
    const customUpdated = resultJson(await callTool(bridgeBaseUrl, "grist_change_ui", {
      action: "update_widget", documentId, pageId, widgetId: customWidgetId,
      update: { customWidgetSettings: { access: "read table", confirmDataAccess: true } }
    }), "native_custom_update");
    assert(!JSON.stringify(customUpdated).includes("private-canary") && !JSON.stringify(customUpdated).includes("private-plugin-canary"), "custom_private_settings_leaked");
    const afterSections = await gristApi(gristBaseUrl, apiKey, `/api/docs/${encodeURIComponent(documentId)}/tables/_grist_Views_section/records`) as typeof sections;
    const afterOptions = JSON.parse(afterSections.records.find((section) => section.id === customWidgetId)?.fields.options as string) as Record<string, unknown>;
    const afterCustom = JSON.parse(afterOptions.customView as string) as Record<string, unknown>;
    assert(afterOptions.keepCanary === true && afterCustom.url === nativeCustomView.url && afterCustom.pluginId === nativeCustomView.pluginId, "native_custom_untargeted_settings_changed");

    // Exercise only inert existing-widget option writes in this disposable document.
    afterCustom.widgetId = "@synthetic/fixture-widget";
    afterCustom.widgetOptions = { untouchedFixture: "keep" };
    afterOptions.customView = JSON.stringify(afterCustom);
    await gristApi(gristBaseUrl, apiKey, "/api/docs/" + encodeURIComponent(documentId) + "/apply", {
      method: "POST", body: JSON.stringify([["UpdateRecord", "_grist_Views_section", customWidgetId,
        { options: JSON.stringify(afterOptions) }]])
    });
    await callToolExpectError(bridgeBaseUrl, "grist_change_ui", {
      action: "update_widget", documentId, pageId, widgetId: customWidgetId,
      update: { customWidgetSettings: { optionsPatch: { endpoint: "https://unsafe.example.invalid" } } }
    });
    await callTool(bridgeBaseUrl, "grist_change_ui", {
      action: "update_widget", documentId, pageId, widgetId: customWidgetId,
      update: { customWidgetSettings: { optionsPatch: { departments: ["29", "35"], active: true } } }
    });
    const optionSections = await gristApi(gristBaseUrl, apiKey,
      "/api/docs/" + encodeURIComponent(documentId) + "/tables/_grist_Views_section/records") as typeof sections;
    const optionSection = optionSections.records.find(section => section.id === customWidgetId);
    const optionsOuter = JSON.parse(optionSection?.fields.options as string) as Record<string, unknown>;
    const optionsInner = JSON.parse(optionsOuter.customView as string) as Record<string, unknown>;
    assert(JSON.stringify(optionsInner.widgetOptions) === JSON.stringify({
      untouchedFixture: "keep", departments: ["29", "35"], active: true
    }), "native_custom_widget_owned_options_not_persisted_or_preserved");
    assert(optionsInner.widgetId === "@synthetic/fixture-widget" &&
      optionsInner.url === nativeCustomView.url && optionsInner.pluginId === nativeCustomView.pluginId &&
      optionsOuter.keepCanary === true, "native_custom_widget_identity_or_unrelated_options_changed");

    // A previously configured custom widget can be deactivated and explicitly
    // returned to empty native widget-owned options for an approved revision change.
    await callToolExpectError(bridgeBaseUrl, "grist_change_ui", {
      action: "update_widget", documentId, pageId, widgetId: customWidgetId,
      update: { customWidgetSettings: { resetWidgetOptions: true } }
    });
    await callTool(bridgeBaseUrl, "grist_change_ui", {
      action: "update_widget", documentId, pageId, widgetId: customWidgetId,
      update: { customWidgetSettings: { access: "none" } }
    });
    await callTool(bridgeBaseUrl, "grist_change_ui", {
      action: "update_widget", documentId, pageId, widgetId: customWidgetId,
      update: { customWidgetSettings: { resetWidgetOptions: true } }
    });
    const resetSections = await gristApi(gristBaseUrl, apiKey,
      "/api/docs/" + encodeURIComponent(documentId) + "/tables/_grist_Views_section/records") as typeof sections;
    const resetOuter = JSON.parse(resetSections.records.find(section =>
      section.id === customWidgetId)?.fields.options as string) as Record<string, unknown>;
    const resetInner = JSON.parse(resetOuter.customView as string) as Record<string, unknown>;
    assert(resetInner.widgetOptions === null && resetInner.access === "none" &&
      resetInner.widgetId === "@synthetic/fixture-widget" &&
      resetInner.url === nativeCustomView.url &&
      resetInner.pluginId === nativeCustomView.pluginId &&
      resetOuter.keepCanary === true, "native_custom_widget_reset_not_preserved");

    const navigation = resultJson(await callTool(bridgeBaseUrl, "grist_inspect", { action: "pages", documentId }), "navigation");
    assert(Array.isArray(navigation.navigationPageIds), "navigation_ids_missing");
    const requestedOrder = [...navigation.navigationPageIds].reverse();
    const readNavigationPreviewMetadata=()=>gristApi(gristBaseUrl,apiKey,`/api/docs/${encodeURIComponent(documentId)}/tables/_grist_Pages/records?hidden=true`);
    const reorderPreviewBefore=await readNavigationPreviewMetadata();
    const reorderIntent={action:"reorder_pages",documentId,pageIds:requestedOrder,expected:navigation.navigationPageIds};
    const reorderPlanPreview=resultJson(await callTool(bridgeBaseUrl,"grist_change_ui",{...reorderIntent,preview:true}),"native_reorder_preview");
    assert(isDeepStrictEqual(reorderPlanPreview,{documentId,pageIds:requestedOrder,preview:true,pendingChange:!isDeepStrictEqual(navigation.navigationPageIds,requestedOrder)})&&
      isDeepStrictEqual(await readNavigationPreviewMetadata(),reorderPreviewBefore),"native_reorder_preview_changed_state");
    const reordered = resultJson(await callTool(bridgeBaseUrl, "grist_change_ui", reorderIntent), "native_page_reorder");
    assert(resultJson(await callTool(bridgeBaseUrl,"grist_change_ui",{...reorderIntent,preview:true}),"native_reorder_replay_preview").pendingChange===false,"native_reorder_replay_preview_wrong");
    assert(JSON.stringify(reordered.pageIds) === JSON.stringify(requestedOrder), "native_page_order_not_verified");

    // Construct a real parent/child navigation relation from two freshly
    // created native flat pages. No source document import or copy.
    const constructionUiRead=()=>Promise.all(["_grist_Pages","_grist_Views","_grist_Views_section","_grist_Views_section_field"]
      .map(table=>gristApi(gristBaseUrl,apiKey,`/api/docs/${encodeURIComponent(documentId)}/tables/${table}/records?hidden=true`)));
    const beforePagePreview=await constructionUiRead();
    const pagePreview=resultJson(await callTool(bridgeBaseUrl,"grist_add_ui",{
      action:"ensure_page",documentId,tableId:TABLE_ID,name:"Gia Restart Page",preview:true
    }),"native_page_preview");
    assert(isDeepStrictEqual(pagePreview,{documentId,preview:true,pageId:null,pendingCreation:true})&&
      isDeepStrictEqual(await constructionUiRead(),beforePagePreview),"native_page_preview_preservation");
    const ensuredNew = resultJson(await callTool(bridgeBaseUrl, "grist_add_ui", {
      action:"ensure_page",documentId,tableId:TABLE_ID,name:"Gia Restart Page"
    }), "native_ensure_page_create") as {changed:boolean;createdPageId:number;
      persistedPageVerified:boolean;page:{id:number}};
    assert(ensuredNew.changed && ensuredNew.persistedPageVerified &&
      ensuredNew.createdPageId===ensuredNew.page.id, "native_ensure_page_create_unverified");
    const ensuredRepeat = resultJson(await callTool(bridgeBaseUrl, "grist_add_ui", {
      action:"ensure_page",documentId,tableId:TABLE_ID,name:"Gia Restart Page"
    }), "native_ensure_page_repeat") as {changed:boolean;page:{id:number}};
    assert(!ensuredRepeat.changed && ensuredRepeat.page.id===ensuredNew.page.id,
      "native_ensure_page_not_idempotent");
    // #295: a single native widget can be reconciled on a resumed empty page.
    const beforeWidgetPreview=await constructionUiRead();
    const widgetPreview=resultJson(await callTool(bridgeBaseUrl,"grist_add_ui",{
      action:"ensure_widget",documentId,pageId:ensuredNew.page.id,tableId:TABLE_ID,type:"record",preview:true
    }),"native_widget_preview");
    assert(isDeepStrictEqual(widgetPreview,{documentId,pageId:ensuredNew.page.id,preview:true,widgetId:null,pendingCreation:true})&&
      isDeepStrictEqual(await constructionUiRead(),beforeWidgetPreview),"native_widget_preview_preservation");
    const ensuredWidget = resultJson(await callTool(bridgeBaseUrl, "grist_add_ui", {
      action: "ensure_widget", documentId, pageId: ensuredNew.page.id,
      tableId: TABLE_ID, type: "record"
    }), "native_ensure_widget_create") as {
      changed:boolean; createdWidgetId:number; persistedWidgetVerified:boolean;
      widget:{id:number;type:string;tableId:string};
    };
    assert(ensuredWidget.changed && ensuredWidget.persistedWidgetVerified &&
      ensuredWidget.createdWidgetId===ensuredWidget.widget.id &&
      ensuredWidget.widget.type==="record" &&
      ensuredWidget.widget.tableId===TABLE_ID, "native_ensure_widget_creation");
    const repeatedWidget = resultJson(await callTool(bridgeBaseUrl, "grist_add_ui", {
      action: "ensure_widget", documentId, pageId: ensuredNew.page.id,
      tableId: TABLE_ID, type: "record"
    }), "native_ensure_widget_repeat") as {changed:boolean;widget:{id:number}};
    assert(!repeatedWidget.changed &&
      repeatedWidget.widget.id===ensuredWidget.createdWidgetId,
      "native_ensure_widget_not_idempotent");

    const nestedParent = resultJson(await callTool(bridgeBaseUrl, "grist_add_ui", {
      action: "create_page", documentId, tableId: TABLE_ID, name: "Gia Nested Parent"
    }), "native_nesting_parent") as {page:{id:number}};
    const nestedChild = resultJson(await callTool(bridgeBaseUrl, "grist_add_ui", {
      action: "create_page", documentId, tableId: TABLE_ID, name: "Gia Nested Child"
    }), "native_nesting_child") as {page:{id:number}};
    const nativeParentPageId = positiveResultId(nestedParent.page.id, "native_nesting_parent_id");
    const nativeChildPageId = positiveResultId(nestedChild.page.id, "native_nesting_child_id");
    const beforeNestingPages = await gristApi(gristBaseUrl, apiKey,
      `/api/docs/${encodeURIComponent(documentId)}/tables/_grist_Pages/records?hidden=true`) as MetaRecords;
    const parentPageRow = beforeNestingPages.records.find(row => row.fields.viewRef === nativeParentPageId);
    const childPageRow = beforeNestingPages.records.find(row => row.fields.viewRef === nativeChildPageId);
    assert(parentPageRow && childPageRow &&
      parentPageRow.fields.indentation === 0 && childPageRow.fields.indentation === 0,
      "native_nesting_fixture_pages_not_flat");
    await callToolExpectError(bridgeBaseUrl, "grist_change_ui", {
      action: "nest_page", documentId, pageId:nativeChildPageId, parentPageId:nativeChildPageId
    });
    const nestingIntent={action:"nest_page",documentId,pageId:nativeChildPageId,parentPageId:nativeParentPageId};
    const nestingPlanPreview=resultJson(await callTool(bridgeBaseUrl,"grist_change_ui",{...nestingIntent,preview:true}),"native_nesting_preview");
    assert(isDeepStrictEqual(nestingPlanPreview,{documentId,pageId:nativeChildPageId,parentPageId:nativeParentPageId,preview:true,pendingChange:true})&&isDeepStrictEqual(await readNavigationPreviewMetadata(),beforeNestingPages),"native_nesting_preview_changed_state");
    const nestedResult = resultJson(await callTool(bridgeBaseUrl, "grist_change_ui", {
      action: "nest_page", documentId, pageId:nativeChildPageId, parentPageId:nativeParentPageId
    }), "native_page_nest") as {changed:boolean;nativeHierarchyVerified:boolean};
    assert(nestedResult.changed && nestedResult.nativeHierarchyVerified,
      "native_page_nesting_not_verified");
    const afterNestingPages = await gristApi(gristBaseUrl, apiKey,
      `/api/docs/${encodeURIComponent(documentId)}/tables/_grist_Pages/records?hidden=true`) as MetaRecords;
    const afterChildRow = afterNestingPages.records.find(row=>row.id===childPageRow.id);
    assert(afterChildRow?.fields.indentation === 1 &&
      afterChildRow.fields.pagePos === childPageRow.fields.pagePos &&
      afterNestingPages.records.filter(row=>row.id!==childPageRow.id).every(row =>
        isDeepStrictEqual(row, beforeNestingPages.records.find(before=>before.id===row.id))),
      "native_nesting_modified_other_pages_or_positions");
    const repeatedNesting = resultJson(await callTool(bridgeBaseUrl, "grist_change_ui", {
      action: "nest_page", documentId, pageId:nativeChildPageId, parentPageId:nativeParentPageId
    }), "native_nesting_repeat") as {changed:boolean};
    assert(!repeatedNesting.changed, "native_page_nesting_repeated_write");
    await callToolExpectError(bridgeBaseUrl, "grist_change_ui", {
      action: "nest_page", documentId, pageId:nativeParentPageId, parentPageId:nativeChildPageId
    });
    await callToolExpectError(bridgeBaseUrl, "grist_change_ui", {
      action: "unnest_page", documentId, pageId:987654321
    });
    const unnestingIntent={action:"unnest_page",documentId,pageId:nativeChildPageId};
    const unnestingPlanPreview=resultJson(await callTool(bridgeBaseUrl,"grist_change_ui",{...unnestingIntent,preview:true}),"native_unnesting_preview");
    assert(isDeepStrictEqual(unnestingPlanPreview,{documentId,pageId:nativeChildPageId,preview:true,pendingChange:true})&&isDeepStrictEqual(await readNavigationPreviewMetadata(),afterNestingPages),"native_unnesting_preview_changed_state");
    const unnestResult = resultJson(await callTool(bridgeBaseUrl, "grist_change_ui", {
      action: "unnest_page", documentId, pageId:nativeChildPageId
    }), "native_page_unnest") as {changed:boolean;nativeHierarchyVerified:boolean};
    assert(unnestResult.changed && unnestResult.nativeHierarchyVerified,
      "native_page_unnesting_not_verified");
    const afterUnnestPages = await gristApi(gristBaseUrl, apiKey,
      `/api/docs/${encodeURIComponent(documentId)}/tables/_grist_Pages/records?hidden=true`) as MetaRecords;
    assert(isDeepStrictEqual(afterUnnestPages.records, beforeNestingPages.records),
      "native_page_unnesting_did_not_restore_original_tree");
    const repeatedUnnest = resultJson(await callTool(bridgeBaseUrl, "grist_change_ui", {
      action: "unnest_page", documentId, pageId:nativeChildPageId
    }), "native_page_unnest_repeat") as {changed:boolean};
    assert(!repeatedUnnest.changed, "native_page_unnesting_repeated_write");
    // Three newly created flat pages allow a third valid order, so refusal
    // cannot be explained by membership or hierarchy validation alone.
    const pageGuardNavigation=resultJson(await callTool(bridgeBaseUrl,"grist_inspect",{action:"pages",documentId}),"native_page_guard_navigation");
    assert(Array.isArray(pageGuardNavigation.navigationPageIds),"native_page_guard_ids_missing");
    const pageGuardOriginal=pageGuardNavigation.navigationPageIds;
    const pageGuardSelected=[ensuredNew.page.id,nativeParentPageId,nativeChildPageId];
    assert(pageGuardSelected.every(id=>pageGuardOriginal.includes(id)),"native_page_guard_fixture_ids");
    const pageGuardDesired=pageGuardOriginal.map(id=>pageGuardSelected.includes(id)?pageGuardSelected[(pageGuardSelected.indexOf(id)+1)%3]:id);
    const pageGuardOther=pageGuardOriginal.map(id=>pageGuardSelected.includes(id)?pageGuardSelected[(pageGuardSelected.indexOf(id)+2)%3]:id);
    const pageGuardBefore=await readNavigationPreviewMetadata();
    const pageGuardIntent={action:"reorder_pages",documentId,pageIds:pageGuardDesired,expected:pageGuardOriginal};
    assert(resultJson(await callTool(bridgeBaseUrl,"grist_change_ui",{action:"reorder_pages",documentId,pageIds:pageGuardOther,preview:true}),"native_page_guard_valid_other").pendingChange===true,"native_page_guard_other_not_valid");
    for(const preview of [false,true]){
      await callToolExpectError(bridgeBaseUrl,"grist_change_ui",{...pageGuardIntent,expected:pageGuardOther,...(preview?{preview:true}:{})});
      assert(isDeepStrictEqual(await readNavigationPreviewMetadata(),pageGuardBefore),"native_page_guard_conflict_changed_state");
    }
    assert(resultJson(await callTool(bridgeBaseUrl,"grist_change_ui",{...pageGuardIntent,preview:true}),"native_page_guard_pending").pendingChange===true&&
      isDeepStrictEqual(await readNavigationPreviewMetadata(),pageGuardBefore),"native_page_guard_preview_changed_state");
    const pageGuardWritten=resultJson(await callTool(bridgeBaseUrl,"grist_change_ui",pageGuardIntent),"native_page_guard_write");
    assert(isDeepStrictEqual(pageGuardWritten.pageIds,pageGuardDesired),"native_page_guard_write_not_verified");
    const pageGuardAfter=await readNavigationPreviewMetadata();
    await callTool(bridgeBaseUrl,"grist_change_ui",pageGuardIntent);
    assert(isDeepStrictEqual(await readNavigationPreviewMetadata(),pageGuardAfter),"native_page_guard_replay_changed_state");
    await callTool(bridgeBaseUrl,"grist_change_ui",{...pageGuardIntent,pageIds:pageGuardOriginal,expected:pageGuardDesired});
    const pageGuardRestored=resultJson(await callTool(bridgeBaseUrl,"grist_inspect",{action:"pages",documentId}),"native_page_guard_restored");
    assert(isDeepStrictEqual(pageGuardRestored.navigationPageIds,pageGuardOriginal),"native_page_guard_restore_not_verified");
    const renamePreviewBefore=await constructionUiRead();
    const renamePlanPreview=resultJson(await callTool(bridgeBaseUrl,"grist_change_ui",{
      action:"rename_page",documentId,pageId:nativeChildPageId,name:"Preview only",preview:true
    }),"native_rename_page_preview");
    assert(isDeepStrictEqual(renamePlanPreview,{documentId,pageId:nativeChildPageId,preview:true,pendingNativeDispatch:true})&&isDeepStrictEqual(await constructionUiRead(),renamePreviewBefore),"native_rename_page_preview_changed_state");


    const accessRules = resultJson(
      await callTool(bridgeBaseUrl, "grist_inspect", {
        action: "access_rules",
        documentId
      }),
      "access_rules"
    );
    assert(
      accessRules.effectiveEnforcementVerified === false,
      "access_rule_effective_enforcement_flag_missing"
    );
    assert(isDeepStrictEqual(accessRules.sharePolicyContext,
      {metadataObservation: "empty_result", effectiveRulesObserved: false}),
      "native_empty_share_policy_context");
    const protectedAclGroupCount = accessRules.protectedPersistedGroupCount;

    const aclCreated = resultJson(
      await callTool(bridgeBaseUrl, "grist_change_structure", {
        action: "access_rule_group",
        documentId,
        mode: "create",
        target: { tableId: ACL_TABLE_ID },
        rules: [
          {
            condition: {
              kind: "all",
              conditions: [
                {
                  kind: "match_link_key",
                  operator: "equals",
                  columnId: "ShareToken",
                  linkKeyName: "CompatToken"
                },
                {
                  kind: "not",
                  condition: { kind: "user_access", operator: "equals", role: "viewer" }
                }
              ]
            },
            permissions: {
              read: "allow",
              update: "allow",
              create: "allow",
              delete: "allow"
            }
          },
          {
            condition: { kind: "everyone" },
            permissions: {
              read: "deny",
              update: "deny",
              create: "deny",
              delete: "deny"
            }
          }
        ]
      }),
      "access_rule_create"
    );
    assert(aclCreated.persistedDefinitionVerified === true, "access_rule_create_not_verified");
    assert(aclCreated.effectiveEnforcementVerified === false, "access_rule_create_overclaimed_enforcement");

    const coverageInspection = resultJson(await callTool(bridgeBaseUrl, "grist_inspect", {
      action: "access_rules", documentId,
      policyCoverage: { target: { kind: "column", tableId: ACL_TABLE_ID, columnId: "ShareToken" }, operation: "read" }
    }), "policy_coverage");
    const coverage = coverageInspection.policyCoverage as Record<string, unknown> | undefined;
    assert(coverage?.nativeQualification === "NOT_TESTED", "coverage_overclaims_native_evidence");
    assert(JSON.stringify(coverage?.ordinaryGroups) === JSON.stringify([{
      target: { tableId: ACL_TABLE_ID, columnIds: [] }, status: "SUPPORTED"
    }]), "coverage_native_rule_group_not_recognized");
    assert(!JSON.stringify(coverage).includes("CompatToken"), "coverage_exposed_unrequested_key_name");

    const accessRulesAfterCreate = resultJson(
      await callTool(bridgeBaseUrl, "grist_inspect", {
        action: "access_rules",
        documentId
      }),
      "access_rules_after_create"
    );
    assert(
      accessRulesAfterCreate.protectedPersistedGroupCount === protectedAclGroupCount,
      "access_rule_create_changed_protected_group_count"
    );
    assert(
      Array.isArray(accessRulesAfterCreate.groups) &&
        accessRulesAfterCreate.groups.some((group) => {
          if (!group || typeof group !== "object" || Array.isArray(group)) return false;
          const target = (group as { target?: unknown }).target;
          const rules = (group as { rules?: unknown }).rules;
          return (
            target !== null &&
            typeof target === "object" &&
            !Array.isArray(target) &&
            (target as { tableId?: unknown }).tableId === ACL_TABLE_ID &&
            Array.isArray(rules) &&
            rules.some((rule) => {
              if (!rule || typeof rule !== "object" || Array.isArray(rule)) return false;
              const condition = (rule as { condition?: unknown }).condition;
              if (!condition || typeof condition !== "object" || Array.isArray(condition)) {
                return false;
              }
              const composite = condition as { kind?: unknown; conditions?: unknown };
              if (composite.kind !== "all" || !Array.isArray(composite.conditions)) return false;
              return composite.conditions.some((item) => {
                if (!item || typeof item !== "object" || Array.isArray(item)) return false;
                const leaf = item as { kind?: unknown; columnId?: unknown; linkKeyName?: unknown };
                return leaf.kind === "match_link_key" &&
                  leaf.columnId === "ShareToken" &&
                  leaf.linkKeyName === "CompatToken";
              }) && composite.conditions.some((item) => {
                if (!item || typeof item !== "object" || Array.isArray(item)) return false;
                const nested = item as { kind?: unknown; condition?: unknown };
                return nested.kind === "not" &&
                  nested.condition !== null &&
                  typeof nested.condition === "object" &&
                  (nested.condition as { kind?: unknown }).kind === "user_access";
              });
            })
          );
        }),
      "access_rule_created_link_key_group_missing"
    );

    // Proposed values are native ACL context on create/update only.
    // This qualifies persisted Grist metadata, not effective LinkKey authorization.
    const newRecCreated = resultJson(
      await callTool(bridgeBaseUrl, "grist_change_structure", {
        action: "access_rule_group",
        documentId,
        mode: "create",
        target: { tableId: ACL_TABLE_ID, columnIds: ["ShareToken"] },
        rules: [
          {
            condition: {
              kind: "match_user", record: "newRec", operator: "equals",
              columnId: "ShareToken", userProperty: "Email"
            },
            permissions: { read: "unspecified", update: "allow" }
          },
          {
            condition: {
              kind: "match_link_key", record: "newRec", operator: "not_equals",
              columnId: "ShareToken", linkKeyName: "CompatToken"
            },
            permissions: { read: "unspecified", update: "deny" }
          }
        ]
      }),
      "newrec_access_rule_create"
    );
    assert(newRecCreated.persistedDefinitionVerified === true, "newrec_access_rule_not_verified");
    assert(newRecCreated.effectiveEnforcementVerified === false, "newrec_access_rule_overclaimed_enforcement");

    const newRecInspected = resultJson(
      await callTool(bridgeBaseUrl, "grist_inspect", {
        action: "access_rules", documentId
      }),
      "newrec_access_rules_inspection"
    );
    const newRecGroup = (newRecInspected.groups as Array<Record<string, unknown>>).find((group) => {
      const target = group.target as Record<string, unknown> | undefined;
      return target?.tableId === ACL_TABLE_ID &&
        Array.isArray(target.columnIds) &&
        target.columnIds.length === 1 &&
        target.columnIds[0] === "ShareToken";
    });
    assert(newRecGroup?.editable === true, "newrec_access_rule_not_editable");
    const newRecRules = newRecGroup.rules as Array<Record<string, unknown>>;
    assert(newRecRules.length === 2 &&
      newRecRules.every((rule) => (rule.condition as Record<string, unknown>)?.record === "newRec") &&
      (newRecRules[0]!.condition as Record<string, unknown>).kind === "match_user" &&
      (newRecRules[1]!.condition as Record<string, unknown>).kind === "match_link_key",
      "newrec_access_rule_not_normalized");

    const newRecDeleted = resultJson(
      await callTool(bridgeBaseUrl, "grist_change_structure", {
        action: "access_rule_group",
        documentId,
        mode: "delete",
        target: { tableId: ACL_TABLE_ID, columnIds: ["ShareToken"] }
      }),
      "newrec_access_rule_delete"
    );
    assert(newRecDeleted.persistedDefinitionVerified === true, "newrec_access_rule_delete_not_verified");

    // Old/new values can be compared without any literal or secret-bearing formula.
    // A rec/newRec pair is update-only and is checked as persisted metadata, not
    // as a guarantee about effective per-user enforcement.
    const changedCreated = resultJson(
      await callTool(bridgeBaseUrl, "grist_change_structure", {
        action: "access_rule_group", documentId, mode: "create",
        target: { tableId: ACL_TABLE_ID, columnIds: ["ShareToken"] },
        rules: [{
          condition: {
            kind: "column_change", columnId: "ShareToken", operator: "not_equals"
          },
          permissions: { read: "unspecified", update: "deny" }
        }]
      }),
      "column_change_access_rule_create"
    );
    assert(changedCreated.persistedDefinitionVerified === true,
      "column_change_access_rule_not_verified");
    assert(changedCreated.effectiveEnforcementVerified === false,
      "column_change_access_rule_overclaimed_enforcement");
    const changedInspected = resultJson(
      await callTool(bridgeBaseUrl, "grist_inspect", {
        action: "access_rules", documentId
      }),
      "column_change_access_rule_inspect"
    );
    const changedGroup = (changedInspected.groups as Array<Record<string, unknown>>).find((group) => {
      const target = group.target as Record<string, unknown> | undefined;
      return target?.tableId === ACL_TABLE_ID &&
        Array.isArray(target.columnIds) &&
        target.columnIds.length === 1 &&
        target.columnIds[0] === "ShareToken";
    });
    assert(changedGroup?.editable === true, "column_change_not_editable");
    const changedRule = (changedGroup.rules as Array<Record<string, unknown>>)[0];
    assert(changedRule?.condition !== null &&
      typeof changedRule?.condition === "object" &&
      (changedRule.condition as Record<string, unknown>).kind === "column_change" &&
      (changedRule.condition as Record<string, unknown>).columnId === "ShareToken" &&
      (changedRule.condition as Record<string, unknown>).operator === "not_equals",
      "column_change_not_normalized");
    const changedDeleted = resultJson(
      await callTool(bridgeBaseUrl, "grist_change_structure", {
        action: "access_rule_group", documentId, mode: "delete",
        target: { tableId: ACL_TABLE_ID, columnIds: ["ShareToken"] }
      }),
      "column_change_access_rule_delete"
    );
    assert(changedDeleted.persistedDefinitionVerified === true,
      "column_change_access_rule_delete_not_verified");

    // Bool literals are native constants, never arbitrary strings or LinkKey values.
    const boolCreated = resultJson(
      await callTool(bridgeBaseUrl, "grist_change_structure", {
        action: "access_rule_group", documentId, mode: "create",
        target: { tableId: ACL_TABLE_ID, columnIds: ["Enabled"] },
        rules: [
          { condition: {
              kind: "match_boolean", columnId: "Enabled",
              operator: "equals", value: false
            }, permissions: { read: "deny", update: "unspecified" }
          },
          { condition: {
              kind: "match_boolean", columnId: "Enabled",
              operator: "equals", value: true, record: "newRec"
            }, permissions: { read: "unspecified", update: "allow" }
          }
        ]
      }),
      "boolean_access_rule_create"
    );
    assert(boolCreated.persistedDefinitionVerified === true, "boolean_access_rule_not_verified");
    assert(boolCreated.effectiveEnforcementVerified === false, "boolean_access_rule_overclaimed_enforcement");
    const boolInspected = resultJson(
      await callTool(bridgeBaseUrl, "grist_inspect", {
        action: "access_rules", documentId
      }), "boolean_access_rule_inspect"
    );
    const boolGroup = (boolInspected.groups as Array<Record<string, unknown>>).find((group) => {
      const target = group.target as Record<string, unknown> | undefined;
      return target?.tableId === ACL_TABLE_ID &&
        Array.isArray(target.columnIds) &&
        target.columnIds.length === 1 && target.columnIds[0] === "Enabled";
    });
    assert(boolGroup?.editable === true, "boolean_access_rule_not_editable");
    const boolRules = boolGroup.rules as Array<Record<string, unknown>>;
    assert(boolRules.length === 2 &&
      (boolRules[0]!.condition as Record<string, unknown>).kind === "match_boolean" &&
      (boolRules[0]!.condition as Record<string, unknown>).value === false &&
      (boolRules[1]!.condition as Record<string, unknown>).value === true &&
      (boolRules[1]!.condition as Record<string, unknown>).record === "newRec",
      "boolean_access_rule_not_normalized");
    const boolDeleted = resultJson(
      await callTool(bridgeBaseUrl, "grist_change_structure", {
        action: "access_rule_group", documentId, mode: "delete",
        target: { tableId: ACL_TABLE_ID, columnIds: ["Enabled"] }
      }), "boolean_access_rule_delete"
    );
    assert(boolDeleted.persistedDefinitionVerified === true, "boolean_access_rule_delete_not_verified");

    // Native Grist accepts closed built-in role-set membership; this is a
    // persisted-policy compatibility check, not a confidentiality assertion.
    const membershipCreated = resultJson(
      await callTool(bridgeBaseUrl, "grist_change_structure", {
        action: "access_rule_group", documentId, mode: "create",
        target: { tableId: ACL_TABLE_ID, columnIds: ["Enabled"] },
        rules: [
          { condition: {
              kind: "user_access_membership", operator: "in",
              roles: ["viewer", "editor"]
            }, permissions: { read: "deny", update: "unspecified" } },
          { condition: {
              kind: "user_access_membership", operator: "not_in",
              roles: ["viewer", "owner"]
            }, permissions: { read: "unspecified", update: "deny" } }
        ]
      }), "role_membership_access_rule_create"
    );
    assert(membershipCreated.persistedDefinitionVerified === true,
      "role_membership_access_rule_not_verified");
    assert(membershipCreated.effectiveEnforcementVerified === false,
      "role_membership_access_rule_overclaimed_enforcement");
    const membershipInspected = resultJson(
      await callTool(bridgeBaseUrl, "grist_inspect", {
        action: "access_rules", documentId
      }), "role_membership_access_rule_inspect"
    );
    const membershipGroup = (membershipInspected.groups as Array<Record<string, unknown>>).find((group) => {
      const target = group.target as Record<string, unknown> | undefined;
      return target?.tableId === ACL_TABLE_ID && Array.isArray(target.columnIds) &&
        target.columnIds.length === 1 && target.columnIds[0] === "Enabled";
    });
    assert(membershipGroup?.editable === true, "role_membership_not_editable");
    const membershipRules = membershipGroup.rules as Array<Record<string, unknown>>;
    assert(membershipRules.length === 2 &&
      (membershipRules[0]!.condition as Record<string, unknown>).kind === "user_access_membership" &&
      (membershipRules[1]!.condition as Record<string, unknown>).operator === "not_in",
      "role_membership_access_rule_not_normalized");
    const membershipDeleted = resultJson(
      await callTool(bridgeBaseUrl, "grist_change_structure", {
        action: "access_rule_group", documentId, mode: "delete",
        target: { tableId: ACL_TABLE_ID, columnIds: ["Enabled"] }
      }), "role_membership_access_rule_delete"
    );
    assert(membershipDeleted.persistedDefinitionVerified === true,
      "role_membership_access_rule_delete_not_verified");


    // Boolean login status is a native non-secret user property. These two
    // predicates are deliberately false for the signed-in document Owner:
    // self-denying read rules would censor native metadata and rightly cause
    // Gia to report an UNCERTAIN write rather than claim verification.
    const loginCreated = resultJson(
      await callTool(bridgeBaseUrl, "grist_change_structure", {
        action: "access_rule_group", documentId, mode: "create",
        target: { tableId: ACL_TABLE_ID, columnIds: ["Enabled"] },
        rules: [
          { condition: { kind: "user_login_status", operator: "equals", value: false },
            permissions: { read: "deny", update: "unspecified" } },
          { condition: { kind: "user_login_status", operator: "not_equals", value: true },
            permissions: { read: "unspecified", update: "deny" } }
        ]
      }), "login_status_access_rule_create"
    );
    assert(loginCreated.persistedDefinitionVerified === true,
      "login_status_access_rule_not_verified");
    assert(loginCreated.effectiveEnforcementVerified === false,
      "login_status_access_rule_overclaimed_enforcement");
    const loginInspected = resultJson(
      await callTool(bridgeBaseUrl, "grist_inspect", {
        action: "access_rules", documentId
      }), "login_status_access_rule_inspect"
    );
    const loginGroup = (loginInspected.groups as Array<Record<string, unknown>>).find((group) => {
      const target = group.target as Record<string, unknown> | undefined;
      return target?.tableId === ACL_TABLE_ID && Array.isArray(target.columnIds) &&
        target.columnIds.length === 1 && target.columnIds[0] === "Enabled";
    });
    assert(loginGroup?.editable === true, "login_status_access_rule_not_editable");
    const loginRules = loginGroup.rules as Array<Record<string, unknown>>;
    assert(loginRules.length === 2 &&
      loginRules.every((rule) => (rule.condition as Record<string, unknown>).kind === "user_login_status") &&
      (loginRules[0]!.condition as Record<string, unknown>).value === false &&
      (loginRules[1]!.condition as Record<string, unknown>).value === true,
      "login_status_access_rule_not_normalized");
    const loginDeleted = resultJson(
      await callTool(bridgeBaseUrl, "grist_change_structure", {
        action: "access_rule_group", documentId, mode: "delete",
        target: { tableId: ACL_TABLE_ID, columnIds: ["Enabled"] }
      }), "login_status_access_rule_delete"
    );
    assert(loginDeleted.persistedDefinitionVerified === true,
      "login_status_access_rule_delete_not_verified");

    // Finite Int 0/1 literal conditions remain native policy metadata only.
    const flagCreated = resultJson(
      await callTool(bridgeBaseUrl, "grist_change_structure", {
        action: "access_rule_group", documentId, mode: "create",
        target: { tableId: ACL_TABLE_ID, columnIds: ["StatusCode"] },
        rules: [
          { condition: { kind: "match_integer_flag", columnId: "StatusCode",
              operator: "equals", value: 0 },
            permissions: { read: "unspecified", update: "deny" } },
          { condition: { kind: "match_integer_flag", columnId: "StatusCode",
              operator: "not_equals", value: 1, record: "newRec" },
            permissions: { read: "unspecified", update: "deny" } }
        ]
      }), "integer_flag_access_rule_create"
    );
    assert(flagCreated.persistedDefinitionVerified === true,
      "integer_flag_access_rule_not_verified");
    assert(flagCreated.effectiveEnforcementVerified === false,
      "integer_flag_access_rule_overclaimed_enforcement");
    const flagInspected = resultJson(
      await callTool(bridgeBaseUrl, "grist_inspect", {
        action: "access_rules", documentId
      }), "integer_flag_access_rule_inspect"
    );
    const flagGroup = (flagInspected.groups as Array<Record<string, unknown>>).find((group) => {
      const target = group.target as Record<string, unknown> | undefined;
      return target?.tableId === ACL_TABLE_ID && Array.isArray(target.columnIds) &&
        target.columnIds.length === 1 && target.columnIds[0] === "StatusCode";
    });
    assert(flagGroup?.editable === true, "integer_flag_access_rule_not_editable");
    const flagRules = flagGroup.rules as Array<Record<string, unknown>>;
    assert(flagRules.length === 2 &&
      flagRules.every((rule) => (rule.condition as Record<string, unknown>).kind === "match_integer_flag") &&
      (flagRules[0]!.condition as Record<string, unknown>).value === 0 &&
      (flagRules[1]!.condition as Record<string, unknown>).value === 1 &&
      (flagRules[1]!.condition as Record<string, unknown>).record === "newRec",
      "integer_flag_access_rule_not_normalized");
    const flagDeleted = resultJson(
      await callTool(bridgeBaseUrl, "grist_change_structure", {
        action: "access_rule_group", documentId, mode: "delete",
        target: { tableId: ACL_TABLE_ID, columnIds: ["StatusCode"] }
      }), "integer_flag_access_rule_delete"
    );
    assert(flagDeleted.persistedDefinitionVerified === true,
      "integer_flag_access_rule_delete_not_verified");

    // Empty-string comparison remains closed native ACL metadata, not raw input.
    const emptyTextCreated = resultJson(
      await callTool(bridgeBaseUrl, "grist_change_structure", {
        action: "access_rule_group", documentId, mode: "create",
        target: { tableId: ACL_TABLE_ID, columnIds: ["RequiredText"] },
        rules: [
          { condition: { kind: "match_empty_text", columnId: "RequiredText",
              operator: "equals" },
            permissions: { read: "unspecified", update: "deny" } },
          { condition: { kind: "match_empty_text", columnId: "RequiredText",
              operator: "not_equals", record: "newRec" },
            permissions: { read: "unspecified", update: "deny" } }
        ]
      }), "empty_text_access_rule_create"
    );
    assert(emptyTextCreated.persistedDefinitionVerified === true,
      "empty_text_access_rule_not_verified");
    assert(emptyTextCreated.effectiveEnforcementVerified === false,
      "empty_text_access_rule_overclaimed_enforcement");
    const emptyInspected = resultJson(
      await callTool(bridgeBaseUrl, "grist_inspect", { action: "access_rules", documentId }),
      "empty_text_access_rule_inspect"
    );
    const emptyGroup = (emptyInspected.groups as Array<Record<string, unknown>>).find((group) => {
      const target = group.target as Record<string, unknown> | undefined;
      return target?.tableId === ACL_TABLE_ID && Array.isArray(target.columnIds) &&
        target.columnIds.length === 1 && target.columnIds[0] === "RequiredText";
    });
    assert(emptyGroup?.editable === true, "empty_text_access_rule_not_editable");
    const emptyRules = emptyGroup.rules as Array<Record<string, unknown>>;
    assert(emptyRules.length === 2 &&
      emptyRules.every((rule) => (rule.condition as Record<string, unknown>).kind === "match_empty_text") &&
      (emptyRules[1]!.condition as Record<string, unknown>).record === "newRec",
      "empty_text_access_rule_not_normalized");
    const emptyDeleted = resultJson(
      await callTool(bridgeBaseUrl, "grist_change_structure", {
        action: "access_rule_group", documentId, mode: "delete",
        target: { tableId: ACL_TABLE_ID, columnIds: ["RequiredText"] }
      }), "empty_text_access_rule_delete"
    );
    assert(emptyDeleted.persistedDefinitionVerified === true,
      "empty_text_access_rule_delete_not_verified");
    const aclDeleted = resultJson(
      await callTool(bridgeBaseUrl, "grist_change_structure", {
        action: "access_rule_group",
        documentId,
        mode: "delete",
        target: { tableId: ACL_TABLE_ID }
      }),
      "access_rule_delete"
    );
    assert(aclDeleted.persistedDefinitionVerified === true, "access_rule_delete_not_verified");

    const accessRulesAfterDelete = resultJson(
      await callTool(bridgeBaseUrl, "grist_inspect", {
        action: "access_rules",
        documentId
      }),
      "access_rules_after_delete"
    );
    assert(
      accessRulesAfterDelete.protectedPersistedGroupCount === protectedAclGroupCount,
      "access_rule_delete_changed_protected_group_count"
    );
    assert(
      Array.isArray(accessRulesAfterDelete.groups) &&
        !accessRulesAfterDelete.groups.some((group) => {
          if (!group || typeof group !== "object" || Array.isArray(group)) return false;
          const target = (group as { target?: unknown }).target;
          return (
            target !== null &&
            typeof target === "object" &&
            !Array.isArray(target) &&
            (target as { tableId?: unknown }).tableId === ACL_TABLE_ID
          );
        }),
      "access_rule_deleted_group_still_present"
    );

    // Qualify persisted coverage alongside actual native ordinary
    // R/C/U/D behavior in the compatibility document.
    const compatibilityPolicyRequest = {
      action: "access_rule_group", documentId, mode: "ensure", target: { tableId: ACL_TABLE_ID },
      rules: [
        {
          condition: { kind: "match_boolean", columnId: "Enabled", operator: "equals", value: true },
          permissions: { read: "allow", update: "allow", create: "allow", delete: "allow" }
        },
        {
          condition: { kind: "everyone" },
          permissions: { read: "deny", update: "deny", create: "deny", delete: "deny" }
        }
      ]
    };
    const aclRulesPath = `/api/docs/${encodeURIComponent(documentId)}/tables/_grist_ACLRules/records?hidden=true`;
    const readAclPreviewState=()=>Promise.all([aclRulesPath,
      `/api/docs/${encodeURIComponent(documentId)}/tables/_grist_ACLResources/records?hidden=true`
    ].map(path=>gristApi(gristBaseUrl,apiKey,path)));
    const qualifyAclPreview=async(request:Record<string,unknown>,pendingChange:boolean)=>{
      const before=await readAclPreviewState();
      const result=resultJson(await callTool(bridgeBaseUrl,"grist_change_structure",
        {...request,preview:true}),"native_acl_mutation_preview");
      assert(isDeepStrictEqual(result,{documentId,preview:true,pendingChange})&&
        isDeepStrictEqual(await readAclPreviewState(),before),"native_acl_preview_changed_state");
    };
    await qualifyAclPreview(compatibilityPolicyRequest,true);
    const compatibilityPolicy = resultJson(await callTool(bridgeBaseUrl, "grist_change_structure",
      compatibilityPolicyRequest), "native_policy_setup");
    assert(compatibilityPolicy.changed === true && compatibilityPolicy.persistedDefinitionVerified === true,
      "expected_policy_not_persisted");
    const persistedCompatibilityPolicy = await gristApi(gristBaseUrl, apiKey, aclRulesPath);
    await qualifyAclPreview(compatibilityPolicyRequest,false);
    const compatibilityPolicyReplay = resultJson(await callTool(bridgeBaseUrl, "grist_change_structure",
      compatibilityPolicyRequest), "native_policy_replay");
    assert(compatibilityPolicyReplay.changed === false &&
      compatibilityPolicyReplay.persistedDefinitionVerified === true, "expected_policy_replay_wrote");
    await callToolExpectError(bridgeBaseUrl, "grist_change_structure", {
      ...compatibilityPolicyRequest, rules: compatibilityPolicyRequest.rules.slice(0, 1)
    });
    assert(isDeepStrictEqual(await gristApi(gristBaseUrl, apiKey, aclRulesPath), persistedCompatibilityPolicy),
      "expected_policy_replay_or_conflict_changed_native_rules");

    for (const operation of ["read", "create", "update", "delete"] as const) {
      const inspection = resultJson(await callTool(bridgeBaseUrl, "grist_inspect", {
        action: "access_rules", documentId,
        policyCoverage: { target: { kind: "table", tableId: ACL_TABLE_ID }, operation }
      }), "persisted_policy_coverage");
      const coverage = inspection.policyCoverage as Record<string, unknown> | undefined;
      assert(coverage?.persistedStatus === "SUPPORTED" && coverage.nativeQualification === "NOT_TESTED" &&
        !("expectedDecision" in coverage), `persisted_policy_coverage_wrong_${operation}`);
    }
    await callToolExpectError(bridgeBaseUrl, "grist_inspect", {
      action: "access_rules", documentId, simulation: { target: { tableId: ACL_TABLE_ID }, context: {} }
    });
    await callToolExpectError(bridgeBaseUrl, "grist_inspect", {
      action: "access_rules", documentId,
      policyCoverage: { target: { kind: "table", tableId: ACL_TABLE_ID }, operation: "read", context: {} }
    });

    const nativeRecordPath = `/api/docs/${encodeURIComponent(documentId)}/tables/${ACL_TABLE_ID}/records`;
    const createdRecord = await gristApi(gristBaseUrl, apiKey, nativeRecordPath, {
      method: "POST", body: JSON.stringify({ records: [{ fields: { Enabled: true } }] })
    }) as { records?: Array<{ id: number }> };
    const expectedRecordId = positiveResultId(createdRecord.records?.[0]?.id, "native_expected_create");
    const readRecord = async () => {
      const response = await gristApi(gristBaseUrl, apiKey, nativeRecordPath) as {
        records: Array<{ id: number; fields: Record<string, unknown> }>
      };
      return response.records.find(({ id }) => id === expectedRecordId);
    };
    assert((await readRecord())?.fields.Enabled === true, "native_expected_read");
    await gristApi(gristBaseUrl, apiKey, nativeRecordPath, {
      method: "PATCH", body: JSON.stringify({
        records: [{ id: expectedRecordId, fields: { RequiredText: "ordinary-update" } }]
      })
    });
    assert((await readRecord())?.fields.RequiredText === "ordinary-update", "native_expected_update");
    await gristApi(gristBaseUrl, apiKey,
      `/api/docs/${encodeURIComponent(documentId)}/tables/${ACL_TABLE_ID}/records/delete`, {
        method: "POST", body: JSON.stringify([expectedRecordId])
      });
    assert(!(await readRecord()), "native_expected_delete");

    const expectedPolicyRemoved = resultJson(await callTool(bridgeBaseUrl, "grist_change_structure", {
      action: "access_rule_group", documentId, mode: "delete", target: { tableId: ACL_TABLE_ID }
    }), "native_policy_cleanup");
    assert(expectedPolicyRemoved.persistedDefinitionVerified === true, "expected_policy_not_removed");

    // Qualify the actual Grist user-attribute metadata shape using a disposable
    // document. Native UserActions are test-only; Gia never exposes raw /apply.
    const nativeAclResources = await gristApi(gristBaseUrl, apiKey,
      `/api/docs/${encodeURIComponent(documentId)}/tables/_grist_ACLResources/records`);
    const resourceRows = (nativeAclResources as { records?: Array<{
      id: number; fields: Record<string, unknown>
    }> }).records ?? [];
    let defaultAclResource = resourceRows.find((row) =>
      row.fields.tableId === "*" && row.fields.colIds === "*");
    // Empty native documents need not have a default ACL resource yet. Create
    // it only inside the disposable compatibility document.
    if (!defaultAclResource) {
      await gristApi(gristBaseUrl, apiKey,
        `/api/docs/${encodeURIComponent(documentId)}/apply`, {
          method: "POST",
          body: JSON.stringify([["AddRecord", "_grist_ACLResources", null,
            { tableId: "*", colIds: "*" }]])
        });
      const createdResources = await gristApi(gristBaseUrl, apiKey,
        `/api/docs/${encodeURIComponent(documentId)}/tables/_grist_ACLResources/records`);
      defaultAclResource = (createdResources as { records: Array<{
        id: number; fields: Record<string, unknown>
      }> }).records.find((row) =>
        row.fields.tableId === "*" && row.fields.colIds === "*");
    }
    assert(defaultAclResource?.id, "native_default_acl_resource_missing");
    await gristApi(gristBaseUrl, apiKey,
      `/api/docs/${encodeURIComponent(documentId)}/apply`, {
        method: "POST",
        body: JSON.stringify([["AddRecord", "_grist_ACLRules", null, {
          resource: defaultAclResource.id, rulePos: 50,
          userAttributes: JSON.stringify({
            charId: "Email", lookupColId: "ShareToken",
            name: "CompatMember", tableId: ACL_TABLE_ID
          }, null, 2)
        }]])
      });
    const nativeAttrsInspected = resultJson(
      await callTool(bridgeBaseUrl, "grist_inspect", {
        action: "access_rules", documentId
      }), "native_user_attribute_inspect"
    );
    const attrs = nativeAttrsInspected.userAttributes as {
      definitions?: Array<Record<string, unknown>>;
      protectedDefinitionCount?: number
    };
    assert(attrs && Array.isArray(attrs.definitions) &&
      attrs.definitions.some((def) =>
        def.name === "CompatMember" &&
        def.tableId === ACL_TABLE_ID && def.lookupColId === "ShareToken" &&
        (def.source as Record<string, unknown>)?.kind === "user_property" &&
        (def.source as Record<string, unknown>)?.property === "Email" &&
        def.editable === true), "native_user_attribute_not_normalized");
    assert(nativeAttrsInspected.effectiveEnforcementVerified === false,
      "native_user_attribute_overclaimed_enforcement");

    // Regression for native Grist imports whose default-resource user-attribute
    // rows persist SQL NULL, not empty strings, for both ACL permission fields.
    // This uses only the disposable compatibility document. Verify native
    // readback before claiming this is a genuine end-to-end NULL fixture.
    const nullDefinition = JSON.stringify({
      name: "CompatNullMember", tableId: ACL_TABLE_ID,
      lookupColId: "ShareToken", charId: "Email"
    });
    await gristApi(gristBaseUrl, apiKey,
      `/api/docs/${encodeURIComponent(documentId)}/apply`, {
        method: "POST",
        body: JSON.stringify([["AddRecord", "_grist_ACLRules", null, {
          resource: defaultAclResource.id, rulePos: 51,
          aclFormula: null, aclFormulaParsed: "", permissionsText: null,
          userAttributes: nullDefinition
        }]])
      });
    const readNativeAcl = async (): Promise<Array<{
      id: number; fields: Record<string, unknown>
    }>> => {
      const data = await gristApi(gristBaseUrl, apiKey,
        `/api/docs/${encodeURIComponent(documentId)}/tables/_grist_ACLRules/records`);
      return (data as { records?: Array<{
        id: number; fields: Record<string, unknown>
      }> }).records ?? [];
    };
    const originalNullRows = await readNativeAcl();
    const nativeNullRow = originalNullRows.find(
      row => row.fields.userAttributes === nullDefinition);
    assert(nativeNullRow && nativeNullRow.fields.aclFormula === null &&
      nativeNullRow.fields.permissionsText === null &&
      nativeNullRow.fields.aclFormulaParsed === "",
      "native_null_user_attribute_fixture_not_persisted");

    const nullInspected = resultJson(await callTool(bridgeBaseUrl,
      "grist_inspect", { action: "access_rules", documentId }),
      "native_null_user_attribute_inspect");
    assert((nullInspected.userAttributes as { definitions: Array<{
      name: string; editable: boolean; source: { kind: string; property?: string }
    }> }).definitions.some(def => def.name === "CompatNullMember" &&
      def.editable === true && def.source.kind === "user_property" &&
      def.source.property === "Email"), "native_null_user_attribute_not_normalized");

    const nullReplaced = resultJson(await callTool(bridgeBaseUrl,
      "grist_change_structure", {
        action: "access_rule_group", documentId, mode: "replace",
        target: { userAttributeName: "CompatNullMember" },
        definition: { tableId: ACL_TABLE_ID, lookupColId: "ShareToken",
          source: { kind: "link_key", name: "Token" } }
      }), "native_null_user_attribute_replace");
    assert(nullReplaced.changed === true &&
      nullReplaced.persistedDefinitionVerified === true &&
      nullReplaced.effectiveEnforcementVerified === false,
      "native_null_user_attribute_replace_not_verified");

    const replacedNullRows = await readNativeAcl();
    const replacedNullRow = replacedNullRows.find(row => row.id === nativeNullRow.id);
    assert(replacedNullRow &&
      replacedNullRow.fields.aclFormula === null &&
      replacedNullRow.fields.permissionsText === null &&
      replacedNullRow.fields.aclFormulaParsed === "" &&
      JSON.stringify(JSON.parse(String(replacedNullRow.fields.userAttributes))) ===
        JSON.stringify({ name: "CompatNullMember", tableId: ACL_TABLE_ID,
          lookupColId: "ShareToken", charId: "LinkKey.Token" }),
      "native_null_user_attribute_rewrite_or_loss");
    assert(originalNullRows.length === replacedNullRows.length &&
      originalNullRows.filter(row => row.id !== nativeNullRow.id)
        .every(row => JSON.stringify(row) === JSON.stringify(
          replacedNullRows.find(candidate => candidate.id === row.id))),
      "native_null_user_attribute_replacement_changed_untargeted_rule");

    const afterNullInspection = resultJson(await callTool(bridgeBaseUrl,
      "grist_inspect", { action: "access_rules", documentId }),
      "native_null_user_attribute_inspect_after_replace");
    assert((afterNullInspection.userAttributes as { definitions: Array<{
      name: string; source: { kind: string; name?: string }
    }> }).definitions.some(def => def.name === "CompatNullMember" &&
      def.source.kind === "link_key" && def.source.name === "Token"),
      "native_null_user_attribute_link_key_not_projected");
    assert(!JSON.stringify(afterNullInspection).includes("aclFormula") &&
      !JSON.stringify(afterNullInspection).includes("LinkKey.Token"),
      "native_null_user_attribute_raw_metadata_leaked");

    const attrRequest = {
        action: "access_rule_group", documentId, mode: "ensure",
        target: { userAttributeName: "CompatCreated" },
        definition: { tableId: ACL_TABLE_ID, lookupColId: "ShareToken",
          source: { kind: "user_property", property: "Email" } }
    };
    await qualifyAclPreview(attrRequest,true);
    const attrCreate = resultJson(await callTool(bridgeBaseUrl, "grist_change_structure", attrRequest),
      "native_user_attribute_ensure");
    assert(attrCreate.changed === true && attrCreate.persistedDefinitionVerified === true &&
      attrCreate.effectiveEnforcementVerified === false,
      "native_user_attribute_create_not_verified");
    await qualifyAclPreview(attrRequest,false);
    const attrReplay = resultJson(await callTool(bridgeBaseUrl, "grist_change_structure", attrRequest),
      "native_user_attribute_ensure_replay");
    assert(attrReplay.changed === false && attrReplay.persistedDefinitionVerified === true,
      "native_user_attribute_replay_wrote");
    await callToolExpectError(bridgeBaseUrl, "grist_change_structure", {
      ...attrRequest, definition: { ...attrRequest.definition,
        source: { kind: "link_key", name: "StageToken" } }
    });
    const attrReplace = resultJson(await callTool(bridgeBaseUrl,
      "grist_change_structure", {
        action: "access_rule_group", documentId, mode: "replace",
        target: { userAttributeName: "CompatCreated" },
        definition: { tableId: ACL_TABLE_ID, lookupColId: "ShareToken",
          source: { kind: "link_key", name: "StageToken" } }
      }), "native_user_attribute_replace");
    assert(attrReplace.changed === true && attrReplace.persistedDefinitionVerified === true,
      "native_user_attribute_replace_not_verified");
    const attrsAfterReplace = resultJson(await callTool(bridgeBaseUrl,
      "grist_inspect", { action: "access_rules", documentId }),
      "native_user_attribute_after_replace");
    assert((attrsAfterReplace.userAttributes as {definitions: Array<Record<string, unknown>>})
      .definitions.some(def => def.name === "CompatCreated" &&
        (def.source as Record<string, unknown>).kind === "link_key" &&
        (def.source as Record<string, unknown>).name === "StageToken"),
      "native_user_attribute_link_key_source_not_preserved");
    // E1-C3: exercise native Grist's user.<attribute>.<column> references
    // through the typed MCP ACL interface, including post-write inspection,
    // idempotence and dependency-preserving definition replacement refusal.
    const attributed = resultJson(await callTool(bridgeBaseUrl,
      "grist_change_structure", {
        action: "access_rule_group", documentId, mode: "create",
        target: { tableId: ACL_TABLE_ID, columnIds: ["ShareToken"] },
        rules: [{
          condition: { kind: "match_user_attribute", operator: "equals",
            columnId: "ShareToken", attributeName: "CompatCreated",
            attributeColumnId: "ShareToken" },
          permissions: { read: "allow", update: "unspecified" }
        }]
      }), "native_typed_user_attribute_rule_create");
    assert(attributed.changed === true && attributed.persistedDefinitionVerified === true &&
      attributed.effectiveEnforcementVerified === false,
      "native_typed_user_attribute_rule_not_verified");
    const attributedInspection = resultJson(await callTool(bridgeBaseUrl,
      "grist_inspect", { action: "access_rules", documentId }),
      "native_typed_user_attribute_rule_inspect");
    const attributedGroup = (attributedInspection.groups as Array<Record<string, unknown>>).find(group => {
      const target = group.target as { tableId?: unknown; columnIds?: unknown };
      return target?.tableId === ACL_TABLE_ID &&
        Array.isArray(target.columnIds) && target.columnIds.length === 1 &&
        target.columnIds[0] === "ShareToken";
    });
    assert(attributedGroup?.editable === true &&
      (attributedGroup.rules as Array<{condition?:{kind?:string; attributeName?:string}}>)
        [0]?.condition?.kind === "match_user_attribute" &&
      (attributedGroup.rules as Array<{condition?:{kind?:string; attributeName?:string}}>)
        [0]?.condition?.attributeName === "CompatCreated",
      "native_typed_user_attribute_rule_not_normalized");
    await callToolExpectError(bridgeBaseUrl, "grist_change_structure", {
      action: "access_rule_group", documentId, mode: "replace",
      target: { userAttributeName: "CompatCreated" },
      definition: { tableId: ACL_TABLE_ID, lookupColId: "ShareToken",
        source: { kind: "user_property", property: "Email" } }
    });
    const attributedRemoved = resultJson(await callTool(bridgeBaseUrl,
      "grist_change_structure", {
        action: "access_rule_group", documentId, mode: "delete",
        target: { tableId: ACL_TABLE_ID, columnIds: ["ShareToken"] }
      }), "native_typed_user_attribute_rule_delete");
    assert(attributedRemoved.persistedDefinitionVerified === true,
      "native_typed_user_attribute_rule_delete_not_verified");

    // Native Grist accepts spaces around Python attribute access. Regress
    // deletion against its actual persisted parsed AST, not only Gia's mocks.
    await gristApi(gristBaseUrl, apiKey,
      `/api/docs/${encodeURIComponent(documentId)}/apply`, {
        method: "POST",
        body: JSON.stringify([
          ["AddRecord", "_grist_ACLResources", -31, {
            tableId: ACL_TABLE_ID, colIds: "*"
          }],
          ["AddRecord", "_grist_ACLRules", null, {
            resource: -31, rulePos: 1,
            aclFormula: "user . CompatCreated.ShareToken == rec.ShareToken",
            permissionsText: "+R"
          }],
          ["AddRecord", "_grist_ACLRules", null, {
            resource: -31, rulePos: 2, aclFormula: "user.Access == OWNER", permissionsText: "+R"
          }]
        ])
      });
    const beforeRejectedDelete = await gristApi(gristBaseUrl, apiKey,
      `/api/docs/${encodeURIComponent(documentId)}/tables/_grist_ACLRules/records`);
    const dependentRows = (beforeRejectedDelete as { records?: Array<{
      id: number; fields: Record<string, unknown>
    }> }).records ?? [];
    const dependent = dependentRows.find(row =>
      row.fields.aclFormula === "user . CompatCreated.ShareToken == rec.ShareToken");
    assert(dependent &&
      String(dependent.fields.aclFormulaParsed).includes('"CompatCreated"'),
      "native_user_attribute_spaced_predicate_not_parsed");
    const mixedInspection = resultJson(await callTool(bridgeBaseUrl, "grist_inspect", {
      action: "access_rules", documentId
    }), "native_mixed_rule_observations");
    const mixedGroup = (mixedInspection.groups as Array<Record<string, unknown>>).find(group => {
      const target = group.target as { tableId?: string; columnIds?: string[] };
      return target.tableId === ACL_TABLE_ID && !target.columnIds;
    });
    const mixedRules = mixedGroup?.nativeRuleObservations as Array<{condition: unknown}> | undefined;
    assert(mixedGroup?.editable === false && mixedRules?.length === 2 &&
      JSON.stringify(mixedRules[0]?.condition) === JSON.stringify(["Eq",
        ["Attr", ["Attr", ["Name", "user"], "CompatCreated"], "ShareToken"],
        ["Attr", ["Name", "rec"], "ShareToken"]]) &&
      JSON.stringify(mixedRules[1]?.condition) === JSON.stringify(["Eq",
        ["Attr", ["Name", "user"], "Access"], ["Name", "OWNER"]]),
      "native_mixed_rule_structure_not_observed");
    await callToolExpectError(bridgeBaseUrl, "grist_change_structure", {
      action: "access_rule_group", documentId, mode: "delete",
      target: { userAttributeName: "CompatCreated" }
    });
    const afterRejectedDelete = await gristApi(gristBaseUrl, apiKey,
      `/api/docs/${encodeURIComponent(documentId)}/tables/_grist_ACLRules/records`);
    assert(JSON.stringify(afterRejectedDelete) === JSON.stringify(beforeRejectedDelete),
      "native_user_attribute_rejected_delete_changed_state");
    const dependentResourceId = dependent.fields.resource;
    assert(typeof dependentResourceId === "number" && dependentResourceId > 0,
      "native_user_attribute_dependency_resource_missing");
    const sibling = dependentRows.find(row => row.fields.resource === dependentResourceId &&
      row.fields.aclFormula === "user.Access == OWNER");
    assert(sibling, "native_mixed_rule_sibling_missing");
    await gristApi(gristBaseUrl, apiKey,
      `/api/docs/${encodeURIComponent(documentId)}/apply`, {
        method: "POST",
        body: JSON.stringify([
          ["RemoveRecord", "_grist_ACLRules", dependent.id],
          ["RemoveRecord", "_grist_ACLRules", sibling.id],
          ["RemoveRecord", "_grist_ACLResources", dependentResourceId]
        ])
      });
    const attrDelete = resultJson(await callTool(bridgeBaseUrl,
      "grist_change_structure", {
        action: "access_rule_group", documentId, mode: "delete",
        target: { userAttributeName: "CompatCreated" }
      }), "native_user_attribute_delete");
    assert(attrDelete.changed === true && attrDelete.persistedDefinitionVerified === true,
      "native_user_attribute_delete_not_verified");
    const attrsAfterDelete = resultJson(await callTool(bridgeBaseUrl,
      "grist_inspect", { action: "access_rules", documentId }),
      "native_user_attribute_after_delete");
    assert(!(attrsAfterDelete.userAttributes as {definitions: Array<Record<string, unknown>>})
      .definitions.some(def => def.name === "CompatCreated") &&
      (attrsAfterDelete.userAttributes as {definitions: Array<Record<string, unknown>>})
      .definitions.some(def => def.name === "CompatMember"),
      "native_user_attribute_delete_damaged_untargeted_definition");

    await callToolExpectError(bridgeBaseUrl, "grist_add_structure", {
      action: "create_document",
      workspaceId: deniedTarget.workspaceId,
      name: "Must Not Be Created"
    });
    await callToolExpectError(bridgeBaseUrl, "grist_add_structure", {
      action: "copy_document_as_template",
      sourceDocumentId: deniedTarget.documentId,
      workspaceId,
      name: "Must Not Copy Denied Source"
    });

    const emptyCreated = resultJson(
      await callTool(bridgeBaseUrl, "grist_add_structure", {
        action: "create_document",
        workspaceId,
        name: "Compatibility Empty"
      }),
      "create_document"
    );
    const emptyDocumentId = createdDocumentId(emptyCreated, "create_document");
    assert(emptyDocumentId !== documentId, "empty_document_id_reused");

    // Build the configuration fixture through Gia from the new empty document.
    const createFixtureTable = (id: string, columns: Array<{ id: string; fields: { type: string } }>) =>
      callTool(bridgeBaseUrl, "grist_add_structure", {
        action: "create_tables", documentId: emptyDocumentId, tables: [{ id, columns }]
      });
    const columnOf = (id: string, type: string) => ({ id, fields: { type } });
    await createFixtureTable("Classes", [columnOf("Name", "Text")]);
    await createFixtureTable("Mentors", [columnOf("Status", "Text"), columnOf("Class", "Ref:Classes")]);
    await createFixtureTable("Placements", [columnOf("Class", "Ref:Classes"),
      columnOf("Eligible", "RefList:Mentors"), columnOf("Oracle", "Ref:Mentors"), columnOf("Status", "Text")]);
    await createFixtureTable("CompatChoices", [
      columnOf("Status", "Choice"), columnOf("Tags", "ChoiceList")
    ]);
    // #295: a distinct blank-document table isolates formula seeds from legacy
    // Form projection fixture metadata and verifies Grist itself owns formula state.
    const tableSeed = {
      action: "ensure_tables", documentId: emptyDocumentId,
      tables: [{ id: "CompatFormula", columns: [
        { id: "Base", fields: { type: "Text", isFormula: false } },
        { id: "Extra", fields: { type: "Any", isFormula: false } }
      ] }]
    };
    const initialMixedTable = resultJson(await callTool(bridgeBaseUrl, "grist_add_structure", tableSeed),
      "native_any_table_seed");
    const mixedTableReplay = resultJson(await callTool(bridgeBaseUrl, "grist_add_structure", tableSeed),
      "native_any_table_replay");
    assert(initialMixedTable.changed === true && initialMixedTable.persistedSchemaVerified === true &&
      mixedTableReplay.changed === false && mixedTableReplay.persistedSchemaVerified === true,
      "native_any_table_seed_not_verified");
    const mixedFormula = "$Base if $Base else 0";
    const formulaSeed = [{id:"Echo",fields:{type:"Text",isFormula:true,formula:"$Base"}},
      {id:"Mixed",fields:{type:"Any",isFormula:true,formula:mixedFormula}}];
    const createdFormula = resultJson(await callTool(bridgeBaseUrl,"grist_add_structure",{
      action:"ensure_columns", documentId:emptyDocumentId, tableId:"CompatFormula",
      columns:formulaSeed
    }),"native_ensure_formula_columns") as {changed:boolean;persistedSchemaVerified:boolean};
    assert(createdFormula.changed&&createdFormula.persistedSchemaVerified,
      "native_formula_column_creation_failed");
    const replayFormula = resultJson(await callTool(bridgeBaseUrl,"grist_add_structure",{
      action:"ensure_columns", documentId:emptyDocumentId, tableId:"CompatFormula",
      columns:formulaSeed
    }),"native_ensure_formula_columns_replay") as {changed:boolean};
    assert(!replayFormula.changed,"native_formula_column_not_idempotent");
    await callToolExpectError(bridgeBaseUrl,"grist_add_structure",{
      action:"ensure_columns", documentId:emptyDocumentId, tableId:"CompatFormula",
      columns:[
        {id:"Echo",fields:{type:"Text",isFormula:true,formula:"$Base + '!'"}},
        {id:"MustNotCreate",fields:{type:"Text"}}
      ]
    });
    const formulaColumns = await gristApi(gristBaseUrl,apiKey,
      `/api/docs/${encodeURIComponent(emptyDocumentId)}/tables/CompatFormula/columns?hidden=true`) as {
        columns:Array<{id:string;fields:{type:string;isFormula:boolean;formula:string}}>;
      };
    const storedFormula = formulaColumns.columns.find(column=>column.id==="Echo");
    const storedMixedFormula = formulaColumns.columns.find(column => column.id === "Mixed");
    assert(storedFormula?.fields.type==="Text" && storedFormula.fields.isFormula===true &&
      storedFormula.fields.formula==="$Base" &&
      storedMixedFormula?.fields.type === "Any" && storedMixedFormula.fields.isFormula === true &&
      storedMixedFormula.fields.formula === mixedFormula &&
      !formulaColumns.columns.some(column=>column.id==="MustNotCreate"),
      "native_formula_column_state_changed");
    await callTool(bridgeBaseUrl, "grist_add_records", {
      documentId: emptyDocumentId, tableId: "CompatFormula",
      records: [{ fields: { Base: "Synthétique", Extra: 3 } }, { fields: { Base: "", Extra: "saisie" } }]
    });
    const mixedRows = await gristApi(gristBaseUrl, apiKey,
      `/api/docs/${encodeURIComponent(emptyDocumentId)}/tables/CompatFormula/records`) as MetaRecords;
    assert(mixedRows.records.some(row => row.fields.Extra === 3 && row.fields.Mixed === "Synthétique") &&
      mixedRows.records.some(row => row.fields.Extra === "saisie" && row.fields.Mixed === 0),
      "native_any_data_or_formula_values_changed_type");

    const triggerSeed = {
      action: "ensure_columns", documentId: emptyDocumentId, tableId: "CompatFormula",
      columns: [
        { id: "InitialBase", fields: { type: "Text", isFormula: false, formula: "$Base" } },
        { id: "InitialStatus", fields: { type: "Choice", isFormula: false, formula: "'New'" } },
        { id: "Dependent", fields: { type: "Text", isFormula: false, formula: "$Base",
          recalculateOnColumnId: "Base" } }
      ]
    };
    const triggerCreation = resultJson(await callTool(bridgeBaseUrl, "grist_add_structure", triggerSeed),
      "native_insert_trigger_creation");
    const triggerReplay = resultJson(await callTool(bridgeBaseUrl, "grist_add_structure", triggerSeed),
      "native_insert_trigger_replay");
    assert(triggerCreation.changed === true && triggerCreation.persistedSchemaVerified === true &&
      triggerReplay.changed === false && triggerReplay.persistedSchemaVerified === true,
      "native_insert_trigger_not_verified");
    await callTool(bridgeBaseUrl, "grist_add_records", {
      documentId: emptyDocumentId, tableId: "CompatFormula", records: [{ fields: { Base: "Default" } }]
    });
    await callTool(bridgeBaseUrl, "grist_add_records", {
      documentId: emptyDocumentId, tableId: "CompatFormula",
      records: [{ fields: { Base: "Override", InitialBase: "Entered", InitialStatus: "Manual" } }]
    });
    const readFormulaRows = () => gristApi(gristBaseUrl, apiKey,
      `/api/docs/${encodeURIComponent(emptyDocumentId)}/tables/CompatFormula/records`) as Promise<MetaRecords>;
    const inserted = await readFormulaRows();
    const defaulted = inserted.records.find(row => row.fields.Base === "Default");
    const overridden = inserted.records.find(row => row.fields.Base === "Override");
    assert(defaulted?.fields.InitialBase === "Default" && defaulted.fields.InitialStatus === "New" &&
      defaulted.fields.Dependent === "Default" &&
      overridden?.fields.InitialBase === "Entered" && overridden.fields.InitialStatus === "Manual",
      "native_insert_trigger_default_or_override_wrong");
    await callTool(bridgeBaseUrl, "grist_change_records", {
      action: "update", documentId: emptyDocumentId, tableId: "CompatFormula",
      records: [{ id: defaulted!.id, fields: { Base: "Changed", InitialStatus: "Edited" } }]
    });
    const edited = (await readFormulaRows()).records.find(row => row.id === defaulted!.id);
    assert(edited?.fields.Base === "Changed" && edited.fields.InitialBase === "Default" &&
      edited.fields.InitialStatus === "Edited" && edited.fields.Dependent === "Changed",
      "native_trigger_dependency_not_applied");
    await callTool(bridgeBaseUrl, "grist_change_records", {
      action: "update", documentId: emptyDocumentId, tableId: "CompatFormula",
      records: [{ id: defaulted!.id, fields: { Dependent: "User edit" } }]
    });
    await callTool(bridgeBaseUrl, "grist_change_records", {
      action: "update", documentId: emptyDocumentId, tableId: "CompatFormula",
      records: [{ id: defaulted!.id, fields: { InitialStatus: "Other edit" } }]
    });
    assert((await readFormulaRows()).records.find(row => row.id === defaulted!.id)?.fields.Dependent === "User edit",
      "native_trigger_recomputed_on_unrelated_update");

    // #295: modify existing trigger formula text without changing ownership,
    // recalc policy, explicit user values or existing records.
    const beforeTriggerReplacement = await readFormulaRows();
    const replaceTrigger = {action: "replace_column_formula", documentId: emptyDocumentId,
      tableId: "CompatFormula", columnId: "Dependent", formula: '$Base + "!"'};
    await callToolExpectError(bridgeBaseUrl, "grist_change_structure", replaceTrigger);
    await callToolExpectError(bridgeBaseUrl, "grist_change_structure", {
      ...replaceTrigger, formulaKind: "trigger", columnId: "Base"
    });
    for (const spec of [replaceTrigger, {...replaceTrigger, columnId: "InitialStatus", formula: "'Newer'"}]) {
      const request = {...spec, formulaKind: "trigger"};
      const changed = resultJson(await callTool(bridgeBaseUrl, "grist_change_structure", request),
        "native_trigger_replacement");
      const replay = resultJson(await callTool(bridgeBaseUrl, "grist_change_structure", request),
        "native_trigger_replacement_replay");
      assert(changed.changed === true && changed.persistedFormulaVerified === true &&
        replay.changed === false && replay.persistedFormulaVerified === true,
        "native_trigger_replacement_not_verified");
    }
    assert(isDeepStrictEqual((await readFormulaRows()).records, beforeTriggerReplacement.records),
      "native_trigger_replacement_changed_existing_rows");
    await callTool(bridgeBaseUrl, "grist_add_records", {
      documentId: emptyDocumentId, tableId: "CompatFormula", records: [{fields: {Base: "After"}}]
    });
    const afterTriggerInsert = (await readFormulaRows()).records.find(row => row.fields.Base === "After");
    assert(afterTriggerInsert?.fields.Dependent === "After!" &&
      afterTriggerInsert.fields.InitialStatus === "Newer" && afterTriggerInsert.fields.InitialBase === "After",
      "native_trigger_replacement_insert_default_wrong");
    await callTool(bridgeBaseUrl, "grist_change_records", {
      action: "update", documentId: emptyDocumentId, tableId: "CompatFormula",
      records: [{id: defaulted!.id, fields: {InitialStatus: "Other again"}}]
    });
    assert((await readFormulaRows()).records.find(row => row.id === defaulted!.id)?.fields.Dependent === "User edit",
      "native_replaced_trigger_recomputed_on_unrelated_update");
    await callTool(bridgeBaseUrl, "grist_change_records", {
      action: "update", documentId: emptyDocumentId, tableId: "CompatFormula",
      records: [{id: defaulted!.id, fields: {Base: "Next"}}]
    });
    const afterTriggerDependency = (await readFormulaRows()).records.find(row => row.id === defaulted!.id);
    assert(afterTriggerDependency?.fields.Dependent === "Next!" &&
      afterTriggerDependency.fields.InitialStatus === "Other again" &&
      afterTriggerDependency.fields.InitialBase === "Default",
      "native_replaced_trigger_dependency_wrong");

    for (const [columnId, formulaKind] of [["Echo","calculated"],["Dependent","trigger"]] as const) {
      const observed = resultJson(await callTool(bridgeBaseUrl,"grist_inspect",{
        action:"column_formula",documentId:emptyDocumentId,tableId:"CompatFormula",columnId,
        includeDependencies:true,recordIds:[defaulted!.id]
      }),"native_formula_observation") as {
        status:string;formulaKind:string;recalculation?:unknown;dependencyAnalysis?:unknown;
        calculation?:{status:string;rows?:unknown};
      };
      assert(observed.status==="observed"&&observed.formulaKind===formulaKind&&
        observed.dependencyAnalysis!==undefined&&observed.calculation?.status==="observed"&&
        isDeepStrictEqual(observed.calculation.rows,[{recordId:defaulted!.id,observation:"returned",results:["non_boolean"]}]),
        "native_formula_observation_wrong");
      if (formulaKind==="trigger") assert(isDeepStrictEqual(observed.recalculation,
        {status:"observed",mode:"default",dependencyColumnIds:["Base"]}),"native_trigger_mode_observation_wrong");
    }

    const incomingTrigger=resultJson(await callTool(bridgeBaseUrl,"grist_inspect",{
      action:"column_dependencies",documentId:emptyDocumentId,tableId:"CompatFormula",columnId:"Base"
    }),"native_incoming_trigger") as {triggerRecalculation:{references:Array<{columnId:string}>};
      formulaLexical:{basis:string;completeNativeDependencies:boolean;references:unknown[]}};
    assert(incomingTrigger.triggerRecalculation.references.some(c=>c.columnId==="Dependent"),
      "native_incoming_trigger_wrong");
    assert(incomingTrigger.formulaLexical.basis==="advisory_lexical"&&
      incomingTrigger.formulaLexical.completeNativeDependencies===false&&
      incomingTrigger.formulaLexical.references.some(ref=>isDeepStrictEqual(ref,{
        tableId:"CompatFormula",columnId:"Echo",formulaKind:"calculated",role:"same_table"
      })),"native_incoming_formula_lexical_wrong");

    // Compose the observed incoming lexical hint with a native rename, then
    // verify the resulting identity and native rewritten formula independently.
    const renameRead=async()=>gristApi(gristBaseUrl,apiKey,
      `/api/docs/${encodeURIComponent(emptyDocumentId)}/tables/CompatFormula/columns?hidden=true`) as Promise<{
        columns:Array<{id:string;fields:{colRef:number;formula:string}}>
      }>;
    const renameBefore=await renameRead();
    const baseRef=renameBefore.columns.find(c=>c.id==="Base")?.fields.colRef;
    assert(typeof baseRef==="number","native_rename_base_ref_missing");
    const rename=async(oldColumnId:string,newColumnId:string)=>resultJson(await callTool(bridgeBaseUrl,"grist_change_structure",{
      action:"rename_column",documentId:emptyDocumentId,tableId:"CompatFormula",oldColumnId,newColumnId
    }),"native_verified_rename");
    const renamePreview=resultJson(await callTool(bridgeBaseUrl,"grist_change_structure",{
      action:"rename_column",documentId:emptyDocumentId,tableId:"CompatFormula",
      oldColumnId:"Base",newColumnId:"RenamedBase",preview:true
    }),"native_rename_preview");
    assert(isDeepStrictEqual(renamePreview,{documentId:emptyDocumentId,tableId:"CompatFormula",preview:true,
      oldColumnId:"Base",requestedNewColumnId:"RenamedBase",pendingRename:true})&&
      isDeepStrictEqual(await renameRead(),renameBefore),"native_rename_preview_changed_schema");
    const renamed=await rename("Base","RenamedBase");
    const renameAfter=await renameRead();
    assert(renamed.persistedIdentityVerified===true&&renamed.newColumnId==="RenamedBase"&&
      renameAfter.columns.find(c=>c.id==="RenamedBase")?.fields.colRef===baseRef&&
      renameAfter.columns.find(c=>c.id==="Echo")?.fields.formula==="$RenamedBase",
      "native_verified_rename_wrong");
    const restoredRename=await rename("RenamedBase","Base");
    assert(restoredRename.persistedIdentityVerified===true&&
      (await renameRead()).columns.find(c=>c.id==="Echo")?.fields.formula==="$Base",
      "native_verified_rename_restore_wrong");

    // Native errors are qualified through the ordinary formula observation, not a simulator.
    const echoFormula = {action:"replace_column_formula",documentId:emptyDocumentId,
      tableId:"CompatFormula",columnId:"Echo"};
    const beforeEchoError=(await readFormulaRows()).records;
    await callTool(bridgeBaseUrl,"grist_change_structure",{...echoFormula,formula:"1/0"});
    const errorResult = resultJson(await callTool(bridgeBaseUrl,"grist_inspect",{
      action:"column_formula",documentId:emptyDocumentId,tableId:"CompatFormula",columnId:"Echo",
      recordIds:[defaulted!.id]
    }),"native_calculated_error_observation") as {calculation?:{status:string;rows?:unknown}};
    assert(errorResult.calculation?.status==="observed"&&isDeepStrictEqual(errorResult.calculation.rows,
      [{recordId:defaulted!.id,observation:"returned",results:["error"]}]),"native_calculated_error_not_observed");
    const formulaMatrix = resultJson(await callTool(bridgeBaseUrl,"grist_inspect",{
      action:"column_formulas",documentId:emptyDocumentId,tableId:"CompatFormula",
      columnIds:["Dependent","Base","Echo"],includeDependencies:true,recordIds:[defaulted!.id]
    }),"native_formula_matrix") as {columns?:{columnId:string;formulaKind:string;status:string}[];
      calculation?:{status:string;columnIds?:string[];rows?:unknown}};
    assert(isDeepStrictEqual(formulaMatrix.columns?.map(({columnId,formulaKind,status})=>
      ({columnId,formulaKind,status})),[
        {columnId:"Dependent",formulaKind:"trigger",status:"observed"},
        {columnId:"Base",formulaKind:"data",status:"observed"},
        {columnId:"Echo",formulaKind:"calculated",status:"observed"}]) &&
      formulaMatrix.calculation?.status==="observed" &&
      isDeepStrictEqual(formulaMatrix.calculation.columnIds,["Dependent","Echo"]) &&
      isDeepStrictEqual(formulaMatrix.calculation.rows,[{recordId:defaulted!.id,
        observation:"returned",results:["non_boolean","error"]}]),"native_formula_matrix_wrong");
    // Compare explicitly expected scalar results against the actual native
    // calculation, using the same read as the formula matrix, not a simulator.
    const expectedBefore=await readFormulaRows();
    const numericFormulaRow=expectedBefore.records.find(row=>row.fields.Mixed===0);
    assert(numericFormulaRow!==undefined,"native_formula_numeric_fixture_missing");
    const absentFormulaRow=Math.max(...expectedBefore.records.map(row=>row.id))+1;
    const formulaExpectationRequest={action:"column_formulas",documentId:emptyDocumentId,tableId:"CompatFormula",
      columnIds:["Dependent","Base","Echo","Mixed"],recordIds:[defaulted!.id,numericFormulaRow!.id,absentFormulaRow],
      expectations:[
        {recordId:defaulted!.id,columnId:"Dependent",expected:"Next!"},
        {recordId:defaulted!.id,columnId:"Base",expected:"Next"},
        {recordId:defaulted!.id,columnId:"Echo",expected:null},
        {recordId:defaulted!.id,columnId:"Mixed",expected:0},
        {recordId:numericFormulaRow!.id,columnId:"Mixed",expected:0},
        {recordId:absentFormulaRow,columnId:"Dependent",expected:""}
      ]};
    const qualifiedFormula=resultJson(await callTool(bridgeBaseUrl,"grist_inspect",formulaExpectationRequest),
      "native_formula_expectations") as {calculation?:{status:string;expectations?:unknown;triggerEventQualified?:boolean}};
    assert(qualifiedFormula.calculation?.status==="observed"&&qualifiedFormula.calculation.triggerEventQualified===false&&
      isDeepStrictEqual(qualifiedFormula.calculation.expectations,formulaExpectationRequest.expectations.map(({recordId,columnId},i)=>({
        recordId,columnId,result:["match","not_qualified","not_qualified","mismatch","match","not_qualified"][i]
      }))),"native_formula_expectation_wrong");
    await callToolExpectError(bridgeBaseUrl,"grist_inspect",{...formulaExpectationRequest,
      expectations:[formulaExpectationRequest.expectations[0],formulaExpectationRequest.expectations[0]]});
    await callToolExpectError(bridgeBaseUrl,"grist_inspect",{...formulaExpectationRequest,
      recordIds:[defaulted!.id]});
    assert(isDeepStrictEqual(await readFormulaRows(),expectedBefore),"native_formula_expectation_changed_rows");
    const formulaSetRequest={action:"replace_column_formulas",documentId:emptyDocumentId,tableId:"CompatFormula",
      replacements:[{columnId:"Echo",formula:"$Base",expected:{formula:"1/0"}},
        {columnId:"Dependent",formula:'$Base + "?"',formulaKind:"trigger",expected:{formula:'$Base + "!"'}},
        {columnId:"Mixed",formula:mixedFormula,expected:{formula:mixedFormula}}]};
    const beforeFormulaPreview=await renameRead(), beforeFormulaPreviewRows=await readFormulaRows();
    const conflictingFormula={...formulaSetRequest,replacements:formulaSetRequest.replacements.map(c=>
      c.columnId==="Dependent"?{...c,expected:{formula:"stale"}}:c)};
    for(const request of [conflictingFormula,{...conflictingFormula,preview:true},
      {...echoFormula,formula:"$Base",expected:{formula:"stale"}}])
      await callToolExpectError(bridgeBaseUrl,"grist_change_structure",request);
    assert(isDeepStrictEqual(await renameRead(),beforeFormulaPreview)&&
      isDeepStrictEqual(await readFormulaRows(),beforeFormulaPreviewRows),"native_formula_guard_conflict_changed_state");
    const previewFormulaSet=resultJson(await callTool(bridgeBaseUrl,"grist_change_structure",
      {...formulaSetRequest,preview:true}),"native_formula_set_preview");
    const formulaPreviewBase={documentId:emptyDocumentId,tableId:"CompatFormula",preview:true};
    assert(isDeepStrictEqual(previewFormulaSet,{...formulaPreviewBase,columnIds:["Echo","Dependent","Mixed"],
      pendingColumnIds:["Echo","Dependent"]}),"native_formula_set_preview_wrong");
    const singleFormulaPreview=resultJson(await callTool(bridgeBaseUrl,"grist_change_structure",
      {...echoFormula,formula:"$Base",expected:{formula:"1/0"},preview:true}),"native_single_formula_preview");
    assert(isDeepStrictEqual(singleFormulaPreview,{...formulaPreviewBase,columnIds:["Echo"],pendingColumnIds:["Echo"]}),
      "native_single_formula_preview_wrong");
    assert(isDeepStrictEqual(await renameRead(),beforeFormulaPreview)&&
      isDeepStrictEqual(await readFormulaRows(),beforeFormulaPreviewRows),"native_formula_preview_changed_state");
    const formulaSet=resultJson(await callTool(bridgeBaseUrl,"grist_change_structure",formulaSetRequest),"native_formula_set");
    assert(formulaSet.changed===true&&formulaSet.persistedFormulaVerified===true&&
      isDeepStrictEqual(formulaSet.columnIds,["Echo","Dependent","Mixed"])&&
      isDeepStrictEqual(formulaSet.updatedColumnIds,["Echo","Dependent"]),"native_formula_set_result_wrong");
    const afterFormulaSet=(await readFormulaRows()).records;
    // The oracle is the actual native pre-error result, not an assumed
    // equivalence between a Text formula's output and the source cell encoding.
    assert(isDeepStrictEqual(afterFormulaSet.map(row=>row.id),beforeEchoError.map(row=>row.id)),
      "native_formula_set_row_identity_changed");
    for (const [index,row] of afterFormulaSet.entries()) {
      const expected=beforeEchoError[index]!;
      const fields=new Set([...Object.keys(row.fields),...Object.keys(expected.fields)]);
      for (const key of fields) {
        assert(Object.hasOwn(row.fields,key)===Object.hasOwn(expected.fields,key)&&
          isDeepStrictEqual(row.fields[key],expected.fields[key]),
          "native_formula_set_row_field_changed:"+key);
      }
    }
    const formulaSetNoop=resultJson(await callTool(bridgeBaseUrl,"grist_change_structure",formulaSetRequest),"native_formula_set_noop");
    assert(formulaSetNoop.changed===false&&formulaSetNoop.persistedFormulaVerified===true&&
      isDeepStrictEqual(formulaSetNoop.updatedColumnIds,[]),"native_formula_set_noop_wrong");
    await callTool(bridgeBaseUrl,"grist_change_structure",{...replaceTrigger,formulaKind:"trigger"});

    // Compose native MCP changes with actual inserts and manual updates on a disposable document.
    await callTool(bridgeBaseUrl,"grist_add_structure",{action:"ensure_columns",documentId:emptyDocumentId,
      tableId:"CompatFormula",columns:[{id:"Policy",fields:{type:"Text",isFormula:false,formula:"$Base"}}]});
    const policyFormula = "$Base + ':' + str($Extra)";
    const setPolicy = async (mode:string,dependencyColumnIds:string[],formula=policyFormula) => {
      const before = await readFormulaRows();
      const old=resultJson(await callTool(bridgeBaseUrl,"grist_inspect",{action:"column_formula",
        documentId:emptyDocumentId,tableId:"CompatFormula",columnId:"Policy"}),"native_policy_before") as {
          formula:string;recalculation:{status:string;mode:string;dependencyColumnIds:string[]}
        };
      assert(old.recalculation.status==="observed","native_policy_before_incomplete");
      const expected={formula:old.formula,recalculation:{mode:old.recalculation.mode,
        dependencyColumnIds:old.recalculation.dependencyColumnIds}};
      const request={action:"replace_column_formula",documentId:emptyDocumentId,tableId:"CompatFormula",
        columnId:"Policy",formulaKind:"trigger",formula,recalculation:{mode,dependencyColumnIds},expected};
      // Neither current nor desired policy can equal this third supported policy.
      const wrongMode=["default","never","manual_updates"].find(candidate=>candidate!==mode&&candidate!==expected.recalculation.mode)!;
      const beforeGuard=await renameRead();
      if(mode!==expected.recalculation.mode) {
        for(const preview of [undefined,true])await callToolExpectError(bridgeBaseUrl,"grist_change_structure",
          {...request,expected:{...expected,recalculation:{mode:wrongMode,dependencyColumnIds:[]}},
            ...(preview===true?{preview:true}:{})});
        assert(isDeepStrictEqual(await renameRead(),beforeGuard)&&
          isDeepStrictEqual(await readFormulaRows(),before),"native_policy_guard_conflict_changed_state");
      }
      const changed=resultJson(await callTool(bridgeBaseUrl,"grist_change_structure",request),"native_policy_patch");
      const replay=resultJson(await callTool(bridgeBaseUrl,"grist_change_structure",request),"native_policy_replay");
      assert(changed.changed===true&&changed.persistedFormulaVerified===true&&replay.changed===false&&
        replay.persistedFormulaVerified===true,"native_policy_patch_not_verified");
      assert(isDeepStrictEqual((await readFormulaRows()).records,before.records),"native_policy_patch_changed_existing_rows");
      const observed=resultJson(await callTool(bridgeBaseUrl,"grist_inspect",{action:"column_formula",
        documentId:emptyDocumentId,tableId:"CompatFormula",columnId:"Policy"}),"native_policy_observed");
      assert(isDeepStrictEqual(observed.recalculation,{status:"observed",mode,dependencyColumnIds}),
        "native_policy_metadata_wrong");
    };
    const insertPolicy = async (base:string,extra:string) => {
      await callTool(bridgeBaseUrl,"grist_add_records",{documentId:emptyDocumentId,tableId:"CompatFormula",
        records:[{fields:{Base:base,Extra:extra}}]});
      const row=(await readFormulaRows()).records.find(r=>r.fields.Base===base);
      assert(row,"native_policy_insert_missing");
      return row;
    };
    const updatePolicy = async (id:number,fields:Record<string,unknown>) => {
      await callTool(bridgeBaseUrl,"grist_change_records",{action:"update",documentId:emptyDocumentId,
        tableId:"CompatFormula",records:[{id,fields}]});
      const row=(await readFormulaRows()).records.find(r=>r.id===id);
      assert(row,"native_policy_update_missing");
      return row.fields.Policy;
    };
    await setPolicy("default",["Base","Extra"]);
    const policyRow=await insertPolicy("ModeTest","A");
    assert(policyRow.fields.Policy==="ModeTest:A","native_multi_trigger_insert_wrong");
    assert(await updatePolicy(policyRow.id,{Base:"ModeBase"})==="ModeBase:A","native_first_dependency_wrong");
    assert(await updatePolicy(policyRow.id,{Extra:"B"})==="ModeBase:B","native_second_dependency_wrong");
    assert(await updatePolicy(policyRow.id,{Policy:"manual"})==="manual","native_explicit_trigger_edit_wrong");
    assert(await updatePolicy(policyRow.id,{InitialStatus:"Unrelated"})==="manual","native_unrelated_trigger_wrong");
    await setPolicy("manual_updates",[]);
    assert(await updatePolicy(policyRow.id,{InitialStatus:"Manual event"})==="ModeBase:B","native_manual_updates_trigger_wrong");
    assert((await insertPolicy("ModeManual","C")).fields.Policy==="ModeManual:C","native_manual_insert_wrong");
    await setPolicy("never",[]);
    assert(await updatePolicy(policyRow.id,{Base:"NeverChange"})==="ModeBase:B","native_never_update_wrong");
    assert((await insertPolicy("ModeNever","D")).fields.Policy==="","native_never_insert_wrong");
    await setPolicy("default",["Policy"],"value.strip().upper()");
    assert(await updatePolicy(policyRow.id,{Policy:" trim "})==="TRIM","native_self_dependency_wrong");
    const policyQuery=resultJson(await callTool(bridgeBaseUrl,"grist_query",{
      documentId:emptyDocumentId,tableId:"CompatFormula",filter:{id:[policyRow.id]},limit:1,cellFormat:"typed"
    }),"native_policy_query") as {records?:Array<{id:number;fields:Record<string,unknown>}>};
    assert(policyQuery.records?.length===1&&policyQuery.records[0]?.id===policyRow.id&&
      policyQuery.records[0]?.fields.Policy==="TRIM","native_policy_model_visible_result_wrong");

    // Native typed trigger creation with complete policies and related records.
    await createFixtureTable("CompatFormulaTargets",[columnOf("Label","Text")]);
    await callTool(bridgeBaseUrl,"grist_add_records",{documentId:emptyDocumentId,tableId:"CompatFormulaTargets",
      records:[{fields:{Label:"SeedTypes"}},{fields:{Label:"SeedChanged"}}]});
    const targetRows=await gristApi(gristBaseUrl,apiKey,
      `/api/docs/${encodeURIComponent(emptyDocumentId)}/tables/CompatFormulaTargets/records`) as MetaRecords;
    const targetFirst=targetRows.records.find(row=>row.fields.Label==="SeedTypes");
    const targetSecond=targetRows.records.find(row=>row.fields.Label==="SeedChanged");
    assert(targetFirst&&targetSecond,"native_formula_target_records_missing");
    const seedPolicies = {action:"ensure_columns",documentId:emptyDocumentId,tableId:"CompatFormula",columns:[
      {id:"SeedMulti",fields:{type:"Text",isFormula:false,formula:policyFormula,
        recalculation:{mode:"default",dependencyColumnIds:["Base","Extra"]}}},
      {id:"SeedNever",fields:{type:"Choice",isFormula:false,formula:"'New'",
        recalculation:{mode:"never",dependencyColumnIds:[]}}},
      {id:"SeedManual",fields:{type:"Text",isFormula:false,formula:"$Base",
        recalculation:{mode:"manual_updates",dependencyColumnIds:[]}}},
      {id:"SeedNumeric",fields:{type:"Numeric",isFormula:false,formula:"1/float($Extra)",
        recalculation:{mode:"default",dependencyColumnIds:["Extra"]}}},
      {id:"SeedInt",fields:{type:"Int",isFormula:false,formula:"len($Base)"}},
      {id:"SeedBool",fields:{type:"Bool",isFormula:false,formula:"True"}},
      {id:"SeedDate",fields:{type:"Date",isFormula:false,formula:"DATE(2025,1,1)"}},
      {id:"SeedUTC",fields:{type:"DateTime:UTC",isFormula:false,formula:"DATE(2025,1,1)"}},
      {id:"SeedParis",fields:{type:"DateTime:Europe/Paris",isFormula:false,formula:"DATE(2025,1,1)"}},
      {id:"SeedAny",fields:{type:"Any",isFormula:false,formula:"42"}},
      {id:"SeedChoices",fields:{type:"ChoiceList",isFormula:false,formula:"['A','B']"}},
      {id:"SeedRef",fields:{type:"Ref:CompatFormulaTargets",isFormula:false,
        formula:"CompatFormulaTargets.lookupOne(Label=$Base)",
        recalculation:{mode:"default",dependencyColumnIds:["Base"]}}},
      {id:"SeedRefs",fields:{type:"RefList:CompatFormulaTargets",isFormula:false,
        formula:"CompatFormulaTargets.lookupRecords()"}}
    ]};
    const createdPolicies=resultJson(await callTool(bridgeBaseUrl,"grist_add_structure",seedPolicies),"native_policy_seed");
    const repeatedPolicies=resultJson(await callTool(bridgeBaseUrl,"grist_add_structure",seedPolicies),"native_policy_seed_replay");
    assert(createdPolicies.changed===true&&createdPolicies.persistedSchemaVerified===true&&repeatedPolicies.changed===false,
      "native_policy_seed_not_verified");
    const seedObserved=resultJson(await callTool(bridgeBaseUrl,"grist_inspect",{
      action:"column_formula",documentId:emptyDocumentId,tableId:"CompatFormula",columnId:"SeedMulti"}),"native_seed_policy_observed");
    assert(isDeepStrictEqual(seedObserved.recalculation,{status:"observed",mode:"default",dependencyColumnIds:["Base","Extra"]}),
      "native_seed_policy_observation_wrong");
    const seedRow=await insertPolicy("SeedTypes","2");
    const values=seedRow.fields;
    assert(values.SeedMulti==="SeedTypes:2"&&values.SeedNever===""&&values.SeedManual==="SeedTypes"&&
      values.SeedNumeric===0.5&&values.SeedInt===9&&values.SeedBool===true&&
      values.SeedDate===1735689600&&values.SeedUTC===1735689600&&values.SeedParis===1735686000,
      "native_scalar_trigger_seed_values_wrong");
    assert(values.SeedAny===42&&isDeepStrictEqual(values.SeedChoices,["L","A","B"])&&
      values.SeedRef===targetFirst.id&&isDeepStrictEqual(values.SeedRefs,["L",targetFirst.id,targetSecond.id]),
      "native_relational_trigger_seed_values_wrong");
    const structuredBefore=await readFormulaRows();
    const structuredColumns=["SeedDate","SeedUTC","SeedParis","SeedChoices","SeedRef","SeedAny"];
    const structuredExpectations=[
      {recordId:seedRow.id,columnId:"SeedDate",expected:["d",1735689600]},
      {recordId:seedRow.id,columnId:"SeedUTC",expected:["D",1735689600,"UTC"]},
      {recordId:seedRow.id,columnId:"SeedParis",expected:["D",1735686000,"UTC"]},
      {recordId:seedRow.id,columnId:"SeedChoices",expected:["L","B","A"]},
      {recordId:seedRow.id,columnId:"SeedRef",expected:["L","A"]},
      {recordId:seedRow.id,columnId:"SeedAny",expected:["d",0]}
    ];
    const structuredRequest={action:"column_formulas",documentId:emptyDocumentId,tableId:"CompatFormula",
      columnIds:structuredColumns,recordIds:[seedRow.id],expectations:structuredExpectations};
    const structured=resultJson(await callTool(bridgeBaseUrl,"grist_inspect",structuredRequest),
      "native_structured_formula_expectations") as {calculation?:{status:string;expectations?:unknown;triggerEventQualified?:boolean}};
    assert(structured.calculation?.status==="observed"&&structured.calculation.triggerEventQualified===false&&
      isDeepStrictEqual(structured.calculation.expectations,structuredExpectations.map(({recordId,columnId},i)=>({
        recordId,columnId,result:["match","match","mismatch","mismatch","not_qualified","not_qualified"][i]
      }))),"native_structured_formula_expectations_wrong");
    const structuredMatch=[{recordId:seedRow.id,columnId:"SeedParis",expected:["D",1735686000,"Europe/Paris"]},
      {recordId:seedRow.id,columnId:"SeedChoices",expected:["L","A","B"]}];
    const matchedStructured=resultJson(await callTool(bridgeBaseUrl,"grist_inspect",{...structuredRequest,expectations:structuredMatch}),
      "native_structured_formula_matches") as {calculation?:{status:string;expectations?:unknown}};
    assert(matchedStructured.calculation?.status==="observed"&&
      isDeepStrictEqual(matchedStructured.calculation.expectations,structuredMatch.map(({recordId,columnId})=>({recordId,columnId,result:"match"})))&&
      isDeepStrictEqual(await readFormulaRows(),structuredBefore),"native_structured_formula_match_or_preservation_wrong");
    const refExpectationRequest={action:"column_formulas",documentId:emptyDocumentId,tableId:"CompatFormula",
      columnIds:["SeedRef","SeedRefs"],recordIds:[seedRow.id]};
    const qualifyReferences=async(expectedRef:unknown,expectedRefs:unknown,expectedResults:string[])=>{
      const expectations=[{recordId:seedRow.id,columnId:"SeedRef",expected:expectedRef},
        {recordId:seedRow.id,columnId:"SeedRefs",expected:expectedRefs}];
      const result=resultJson(await callTool(bridgeBaseUrl,"grist_inspect",{...refExpectationRequest,expectations}),
        "native_reference_formula_expectations") as {calculation?:{status:string;expectations?:unknown;triggerEventQualified?:boolean}};
      assert(result.calculation?.status==="observed"&&result.calculation.triggerEventQualified===false&&
        isDeepStrictEqual(result.calculation.expectations,expectations.map(({recordId,columnId},i)=>({
          recordId,columnId,result:expectedResults[i]}))),"native_reference_formula_expectations_wrong");
    };
    await qualifyReferences(["R","CompatFormulaTargets",targetFirst.id],
      ["r","CompatFormulaTargets",[targetFirst.id,targetSecond.id]],["match","match"]);
    await qualifyReferences(["R","CompatFormulaTargets",targetSecond.id],
      ["r","CompatFormulaTargets",[targetSecond.id,targetFirst.id]],["mismatch","mismatch"]);
    await qualifyReferences(["R","CompatFormula",targetFirst.id],
      ["r","CompatFormula",[]],["mismatch","mismatch"]);
    await qualifyReferences(["r","CompatFormulaTargets",[targetFirst.id]],
      ["R","CompatFormulaTargets",targetFirst.id],["not_qualified","not_qualified"]);
    assert(isDeepStrictEqual(await readFormulaRows(),structuredBefore),"native_reference_formula_changed_rows");
    await updatePolicy(seedRow.id,{Base:"SeedChanged",Extra:"4"});
    const changedSeed=(await readFormulaRows()).records.find(r=>r.id===seedRow.id)!;
    assert(changedSeed.fields.SeedMulti==="SeedChanged:4"&&changedSeed.fields.SeedManual==="SeedChanged"&&
      changedSeed.fields.SeedNumeric===0.25&&changedSeed.fields.SeedInt===9&&changedSeed.fields.SeedNever===""&&
      changedSeed.fields.SeedRef===targetSecond.id,
      "native_seed_recalculation_wrong");
    await updatePolicy(seedRow.id,{Extra:"0"});
    const numericError=resultJson(await callTool(bridgeBaseUrl,"grist_inspect",{
      action:"column_formula",documentId:emptyDocumentId,tableId:"CompatFormula",columnId:"SeedNumeric",
      recordIds:[seedRow.id]}),"native_numeric_trigger_error") as {calculation?:{status:string;rows?:unknown}};
    assert(numericError.calculation?.status==="observed"&&isDeepStrictEqual(numericError.calculation.rows,
      [{recordId:seedRow.id,observation:"returned",results:["error"]}]),"native_numeric_trigger_error_wrong");
    await updatePolicy(seedRow.id,{Extra:"5"});
    assert((await readFormulaRows()).records.find(r=>r.id===seedRow.id)?.fields.SeedNumeric===0.2,
      "native_numeric_trigger_recovery_wrong");
    const numericReplacement={action:"replace_column_formula",documentId:emptyDocumentId,tableId:"CompatFormula",
      columnId:"SeedNumeric",formulaKind:"trigger",formula:"2/float($Extra)"};
    await callTool(bridgeBaseUrl,"grist_change_structure",numericReplacement);
    assert((await readFormulaRows()).records.find(r=>r.id===seedRow.id)?.fields.SeedNumeric===0.2,
      "native_numeric_replacement_changed_existing_row");
    await updatePolicy(seedRow.id,{Extra:"4"});
    assert((await readFormulaRows()).records.find(r=>r.id===seedRow.id)?.fields.SeedNumeric===0.5,
      "native_numeric_replacement_recalculation_wrong");

    await callTool(bridgeBaseUrl,"grist_add_structure",{action:"ensure_columns",documentId:emptyDocumentId,
      tableId:"CompatFormula",columns:[{id:"IncomingLabel",fields:{type:"Text",isFormula:true,formula:"$SeedRef.Label"}}]});
    const incomingFormula=resultJson(await callTool(bridgeBaseUrl,"grist_inspect",{
      action:"column_dependencies",documentId:emptyDocumentId,tableId:"CompatFormulaTargets",columnId:"Label"
    }),"native_incoming_formula_one_hop") as {formulaLexical:{references:unknown[];completeNativeDependencies:boolean}};
    assert(incomingFormula.formulaLexical.completeNativeDependencies===false&&
      incomingFormula.formulaLexical.references.some(ref=>isDeepStrictEqual(ref,{
        tableId:"CompatFormula",columnId:"IncomingLabel",formulaKind:"calculated",role:"one_hop",viaColumnId:"SeedRef"
      })),"native_incoming_formula_one_hop_wrong");

    const configuredRequest = {
      action: "create_columns", documentId: emptyDocumentId, tableId: "Placements", columns: [
        { ...columnOf("ActiveMentor", "Ref:Mentors"), configuration: {
          form: { question: "Preferred mentor", required: true, acceptFromUrl: true },
          dropdownCondition: { kind: "choice_field_equals_literal", choiceColumnId: "Status", value: "validé" }
        } },
        { ...columnOf("ClassMentor", "Ref:Mentors"), configuration: {
          dropdownCondition: { kind: "choice_field_equals_record_ref", choiceColumnId: "Class", recordColumnId: "Class" }
        } },
        { ...columnOf("EligibleMentors", "RefList:Mentors"), configuration: {
          dropdownCondition: { kind: "choice_id_in_record_reflist", recordColumnId: "Eligible" }
        } },
        { ...columnOf("StatusMentor", "Ref:Mentors"), configuration: {
          dropdownCondition: { kind: "choice_field_equals_record", choiceColumnId: "Status", recordColumnId: "Status" }
        } }
      ]
    };
    const configured = resultJson(await callTool(bridgeBaseUrl, "grist_add_structure", configuredRequest),
      "configured_columns_create");
    assert(configured.changed === true && configured.persistedOptionsVerified === true,
      "configured_columns_writes_not_verified");
    const replay = resultJson(await callTool(bridgeBaseUrl, "grist_add_structure", configuredRequest),
      "configured_columns_replay");
    assert(replay.changed === false && isDeepStrictEqual(replay.columns, configured.columns),
      "configured_columns_replay_duplicated_schema");
    await callToolExpectError(bridgeBaseUrl, "grist_add_structure", { ...configuredRequest, columns: [
      { ...configuredRequest.columns[0], configuration: { form: { question: "Different question" } } }
    ] });

    const configuredDocPath = `/api/docs/${encodeURIComponent(emptyDocumentId)}`;
    // #295: build and augment both native choice types from this empty document.
    const choicesRequest = { action: "append_choice_options",
      documentId: emptyDocumentId, tableId: "CompatChoices",
      columnId: "Status", values: ["en attente", "validé", "refusé"] };
    const choiceCreated = resultJson(await callTool(bridgeBaseUrl, "grist_change_structure",
      choicesRequest), "native_choices_append") as { changed: boolean; persistedOptionsVerified: boolean };
    assert(choiceCreated.changed && choiceCreated.persistedOptionsVerified,
      "native_choice_append_not_verified");
    const choiceReplay = resultJson(await callTool(bridgeBaseUrl, "grist_change_structure",
      choicesRequest), "native_choices_replay") as { changed: boolean };
    assert(!choiceReplay.changed, "native_choice_append_repeated");
    const tagCreated = resultJson(await callTool(bridgeBaseUrl, "grist_change_structure", {
      ...choicesRequest, columnId: "Tags", values: ["terrain", "bureau"]
    }), "native_choicelist_append") as { changed: boolean; persistedOptionsVerified: boolean };
    assert(tagCreated.changed && tagCreated.persistedOptionsVerified,
      "native_choicelist_append_not_verified");
    const colorRequest = { action: "set_choice_colors", documentId: emptyDocumentId,
      tableId: "CompatChoices", columnId: "Status", label: "en attente",
      colors: { fillColor: "#ABCDEF", textColor: "#123456" } };
    const colorChanged = resultJson(await callTool(bridgeBaseUrl,
      "grist_change_structure", colorRequest), "native_choice_color") as {
        changed: boolean; persistedOptionsVerified: boolean
      };
    assert(colorChanged.changed && colorChanged.persistedOptionsVerified,
      "native_choice_color_not_verified");
    const colorReplay = resultJson(await callTool(bridgeBaseUrl,
      "grist_change_structure", colorRequest), "native_choice_color_replay") as {
        changed: boolean
      };
    assert(!colorReplay.changed, "native_choice_color_repeated");
    const guardChoiceMeta=()=>gristApi(gristBaseUrl,apiKey,configuredDocPath+"/tables/CompatChoices/columns");
    const guardColor={...colorRequest,colors:{fillColor:"#FEDCBA",textColor:"#654321"},expected:colorRequest.colors};
    const colorBefore=await guardChoiceMeta();
    for(const preview of [true,false]){
      await callToolExpectError(bridgeBaseUrl,"grist_change_structure",{...guardColor,
        expected:{fillColor:"#ABCDEF",textColor:"#000000"},...(preview?{preview:true}:{})});
      assert(isDeepStrictEqual(await guardChoiceMeta(),colorBefore),"native_choice_color_conflict_changed_state");
    }
    const guardColorPreview=resultJson(await callTool(bridgeBaseUrl,"grist_change_structure",{...guardColor,preview:true}),"native_choice_color_guard_preview");
    assert(guardColorPreview.pendingChange===true&&isDeepStrictEqual(await guardChoiceMeta(),colorBefore),"native_choice_color_preview_changed_state");
    const guardColorChanged=resultJson(await callTool(bridgeBaseUrl,"grist_change_structure",guardColor),"native_choice_color_guard_write");
    const guardColorReplay=resultJson(await callTool(bridgeBaseUrl,"grist_change_structure",guardColor),"native_choice_color_guard_replay");
    assert(guardColorChanged.changed===true&&guardColorChanged.persistedOptionsVerified===true&&guardColorReplay.changed===false,"native_choice_color_guard_not_reconciled");
    await callTool(bridgeBaseUrl,"grist_change_structure",{...colorRequest,expected:guardColor.colors});
    assert(isDeepStrictEqual(await guardChoiceMeta(),colorBefore),"native_choice_color_guard_restore_changed_state");
    await callToolExpectError(bridgeBaseUrl, "grist_change_structure", {
      ...colorRequest, label: "absent"
    });
    const reorderedChoices = {
      action: "reorder_choice_options", documentId: emptyDocumentId,
      tableId: "CompatChoices", columnId: "Status",
      orderedLabels: ["refusé", "en attente", "validé"],expected:choicesRequest.values
    };
    const choiceOrderGuardBefore=await guardChoiceMeta();
    for(const preview of [false,true]){
      await callToolExpectError(bridgeBaseUrl,"grist_change_structure",{...reorderedChoices,
        expected:["validé","en attente","refusé"],...(preview?{preview:true}:{})});
      assert(isDeepStrictEqual(await guardChoiceMeta(),choiceOrderGuardBefore),"native_choice_order_conflict_changed_state");
    }
    const orderPreview=resultJson(await callTool(bridgeBaseUrl,"grist_change_structure",{...reorderedChoices,preview:true}),"native_choice_order_guard_preview");
    assert(orderPreview.pendingChange===true&&isDeepStrictEqual(await guardChoiceMeta(),choiceOrderGuardBefore),"native_choice_order_preview_changed_state");
    const movedChoice = resultJson(await callTool(bridgeBaseUrl, "grist_change_structure",
      reorderedChoices), "native_choice_reorder") as {changed:boolean;persistedOptionsVerified:boolean};
    assert(movedChoice.changed && movedChoice.persistedOptionsVerified,
      "native_choice_reorder_not_verified");
    const replayChoice = resultJson(await callTool(bridgeBaseUrl, "grist_change_structure",
      reorderedChoices), "native_choice_reorder_replay") as {changed:boolean};
    assert(!replayChoice.changed, "native_choice_reorder_repeated");
    const movedTags = resultJson(await callTool(bridgeBaseUrl, "grist_change_structure", {
      ...reorderedChoices, columnId: "Tags", orderedLabels: ["bureau", "terrain"],expected:["terrain","bureau"]
    }), "native_choicelist_reorder") as {changed:boolean;persistedOptionsVerified:boolean};
    assert(movedTags.changed && movedTags.persistedOptionsVerified, "native_choicelist_reorder_failed");
    await callToolExpectError(bridgeBaseUrl, "grist_change_structure", {
      ...reorderedChoices, orderedLabels: ["en attente", "unknown", "refusé"]
    });
    await callToolExpectError(bridgeBaseUrl, "grist_change_structure", {
      ...reorderedChoices, orderedLabels: ["en attente", "refusé"]
    });

    // Calculated choices have the same native presentation options; the formula
    // and ownership must survive each mutation.
    await callTool(bridgeBaseUrl, "grist_add_structure", {
      action: "ensure_columns", documentId: emptyDocumentId, tableId: "CompatChoices",
      columns: [
        {id:"CalculatedStatus",fields:{type:"Choice",isFormula:true,formula:"$Status"}},
        {id:"CalculatedTags",fields:{type:"ChoiceList",isFormula:true,formula:"$Tags"}}
      ]
    });
    for (const [columnId, formula] of [["CalculatedStatus","$Status"],["CalculatedTags","$Tags"]]) {
      const requests = [
        {...choicesRequest,columnId},
        {...colorRequest,columnId},
        {...reorderedChoices,columnId}
      ];
      for (const request of requests) {
        const changed = resultJson(await callTool(bridgeBaseUrl,"grist_change_structure",request),
          "calculated_choice_mutation");
        assert(changed.changed === true && changed.persistedOptionsVerified === true,
          "calculated_choice_write_not_verified");
        const replay = resultJson(await callTool(bridgeBaseUrl,"grist_change_structure",request),
          "calculated_choice_replay");
        assert(replay.changed === false, "calculated_choice_replay_changed");
      }
      const current = await gristApi(gristBaseUrl,apiKey,
        `${configuredDocPath}/tables/CompatChoices/columns`) as {
          columns: Array<{id:string;fields:{formula:string;isFormula:boolean;widgetOptions:string}}>
        };
      const calculated = current.columns.find(column => column.id === columnId);
      assert(calculated?.fields.isFormula === true && calculated.fields.formula === formula &&
        isDeepStrictEqual(JSON.parse(calculated.fields.widgetOptions).choices,reorderedChoices.orderedLabels) &&
        isDeepStrictEqual(JSON.parse(calculated.fields.widgetOptions).choiceOptions["en attente"],colorRequest.colors),
        "calculated_choice_native_metadata_wrong");
    }
    const nativeChoiceColumns = await gristApi(gristBaseUrl, apiKey,
      `${configuredDocPath}/tables/CompatChoices/columns`) as {
        columns: Array<{ id: string; fields: { type: string; widgetOptions: string } }>
      };
    const choiceOptions = nativeChoiceColumns.columns.find(column => column.id === "Status");
    const tagOptions = nativeChoiceColumns.columns.find(column => column.id === "Tags");
    assert(choiceOptions?.fields.type === "Choice" &&
      isDeepStrictEqual(JSON.parse(choiceOptions.fields.widgetOptions).choices,
        ["refusé", "en attente", "validé"]) &&
      isDeepStrictEqual(JSON.parse(choiceOptions.fields.widgetOptions).choiceOptions["en attente"],
        { fillColor: "#ABCDEF", textColor: "#123456" }) &&
      tagOptions?.fields.type === "ChoiceList" &&
      isDeepStrictEqual(JSON.parse(tagOptions.fields.widgetOptions).choices, ["bureau", "terrain"]),
      "native_choice_types_or_options_mismatch");
    await callToolExpectError(bridgeBaseUrl, "grist_change_structure", {
      ...choicesRequest, tableId: "Mentors"
    });
    await callToolExpectError(bridgeBaseUrl, "grist_change_structure", {
      ...choicesRequest, values: ["duplicata", "duplicata"]
    });

    // Retiring a configured choice is native presentation, not row migration or validation.
    const choiceDoc={documentId:emptyDocumentId,tableId:"CompatChoices"};
    await callTool(bridgeBaseUrl,"grist_add_records",{...choiceDoc,
      records:[{fields:{Status:"en attente",Tags:["L","bureau","terrain"]}}]});
    const readChoices=()=>gristApi(gristBaseUrl,apiKey,
      `${configuredDocPath}/tables/CompatChoices/records`) as Promise<MetaRecords>;
    const beforeRetire=await readChoices();
    const inspectedChoiceDomain=resultJson(await callTool(bridgeBaseUrl,"grist_inspect",{
      ...choiceDoc,action:"choice_options",columnId:"Status"}),"native_choice_inspected");
    assert(inspectedChoiceDomain.status==="observed"&&isDeepStrictEqual(inspectedChoiceDomain.choices,[
      {label:"refusé",colorsStatus:"observed",colors:{}},
      {label:"en attente",colorsStatus:"observed",colors:colorRequest.colors},
      {label:"validé",colorsStatus:"observed",colors:{}}
    ]),"native_choice_inspection_wrong");
    for(const [columnId,label] of [["Status","en attente"],["Tags","terrain"],["CalculatedStatus","en attente"]]) {
      const request={...choiceDoc,action:"remove_choice_option",columnId,label,confirmRemoveChoice:true};
      const removed=resultJson(await callTool(bridgeBaseUrl,"grist_change_structure",request),"native_choice_retire");
      const replay=resultJson(await callTool(bridgeBaseUrl,"grist_change_structure",request),"native_choice_retire_replay");
      assert(removed.changed===true&&removed.persistedOptionsVerified===true&&replay.changed===false,
        "native_choice_retire_not_verified");
    }
    assert(isDeepStrictEqual((await readChoices()).records,beforeRetire.records),"native_retire_changed_existing_values");
    const retired=resultJson(await callTool(bridgeBaseUrl,"grist_inspect",{
      ...choiceDoc,action:"choice_options",columnId:"Status"}),"native_choice_retired_observation");
    assert(retired.status==="observed"&&isDeepStrictEqual(retired.choices,[
      {label:"refusé",colorsStatus:"observed",colors:{}},{label:"validé",colorsStatus:"observed",colors:{}}
    ]),"native_choice_retirement_inspection_wrong");
    // Grist accepts out-of-list data; this is not a validation or ACL feature.
    await callTool(bridgeBaseUrl,"grist_add_records",{...choiceDoc,
      records:[{fields:{Status:"en attente",Tags:["L","terrain"]}}]});
    const currentRows=await readChoices();
    assert(currentRows.records.length===beforeRetire.records.length+1&&
      currentRows.records.filter(r=>r.fields.Status==="en attente").length===2,
      "native_retired_value_not_readable");
    // A re-added label retains its historical color metadata.
    await callTool(bridgeBaseUrl,"grist_change_structure",{...choicesRequest,values:["en attente"]});
    const restored=resultJson(await callTool(bridgeBaseUrl,"grist_inspect",{
      ...choiceDoc,action:"choice_options",columnId:"Status"}),"native_choice_restored");
    assert(restored.status==="observed"&&isDeepStrictEqual(restored.choices,[
      {label:"refusé",colorsStatus:"observed",colors:{}},{label:"validé",colorsStatus:"observed",colors:{}},
      {label:"en attente",colorsStatus:"observed",colors:colorRequest.colors}
    ]),"native_retired_choice_color_not_preserved");

    // Native section-field choice options remain independent of common column presentation and cells.
    const choicePage=resultJson(await callTool(bridgeBaseUrl,"grist_add_ui",{
      action:"create_page",documentId:emptyDocumentId,tableId:"CompatChoices",name:"Choice presentation"
    }),"native_choice_page");
    const qualifyCombinedPresentation=async(target:Record<string,unknown>)=>{
      const observed=resultJson(await callTool(bridgeBaseUrl,"grist_inspect",{...target,action:"presentation_options"}),"native_combined_presentation");
      const expected:Record<string,unknown>={...target};
      for(const [action,key] of [["choice_options","choiceOptions"],["format_options","formatOptions"],["appearance_options","appearanceOptions"]]){
        const single=resultJson(await callTool(bridgeBaseUrl,"grist_inspect",{...target,action}),"native_combined_presentation_control");
        const {documentId,tableId,columnId,widgetId,source,...projection}=single;
        assert(documentId===target.documentId&&tableId===target.tableId&&columnId===target.columnId&&widgetId===target.widgetId,
          "native_combined_presentation_scope");
        if(source!==undefined)expected.source=source;
        expected[key!]=projection;
      }
      assert(isDeepStrictEqual(observed,expected),"native_combined_presentation_not_equivalent");
    };
    await qualifyCombinedPresentation({...choiceDoc,columnId:"Status"});
    const choicePageId=positiveResultId((choicePage.page as {id:number}).id,"native_choice_page_id");
    const choiceWidget=resultJson(await callTool(bridgeBaseUrl,"grist_add_ui",{
      action:"add_widget",documentId:emptyDocumentId,pageId:choicePageId,tableId:"CompatChoices",type:"record"
    }),"native_choice_widget");
    const choiceWidgetId=positiveResultId((choiceWidget.widget as {id:number}).id,"native_choice_widget_id");
    const choiceColumnMeta=()=>gristApi(gristBaseUrl,apiKey,`${configuredDocPath}/tables/CompatChoices/columns`) as
      Promise<{columns:Array<{id:string;fields:{colRef:number;widgetOptions:string}}> }>;
    const commonBefore=await choiceColumnMeta();
    const statusRef=commonBefore.columns.find(c=>c.id==="Status")!.fields.colRef;
    const tagsRef=commonBefore.columns.find(c=>c.id==="Tags")!.fields.colRef;
    const readChoiceFields=()=>gristApi(gristBaseUrl,apiKey,
      `${configuredDocPath}/tables/_grist_Views_section_field/records?hidden=true`) as Promise<MetaRecords>;
    const choiceFields=await readChoiceFields();
    for(const [columnId,colRef] of [["Status",statusRef],["Tags",tagsRef]] as const) {
      const field=choiceFields.records.find(row=>row.fields.parentId===choiceWidgetId&&row.fields.colRef===colRef);
      assert(field,"native_choice_field_missing");
      const target={...choiceDoc,columnId,widgetId:choiceWidgetId};
      const inherited=resultJson(await callTool(bridgeBaseUrl,"grist_inspect",{...target,action:"choice_options"}),"native_choice_inherited");
      assert(inherited.source==="column"&&inherited.status==="observed","native_choice_inheritance_wrong");
      await qualifyCombinedPresentation(target);
      await callToolExpectError(bridgeBaseUrl,"grist_change_structure",{...target,action:"append_choice_options",values:["Local"]});
      const localOptions={choices:["LocalA","LocalB"],choiceOptions:{LocalA:{fillColor:"#ABCDEF"}},alignment:"left"};
      await gristApi(gristBaseUrl,apiKey,`${configuredDocPath}/apply`,{method:"POST",
        body:JSON.stringify([["UpdateRecord","_grist_Views_section_field",field.id,{widgetOptions:JSON.stringify(localOptions)}]])});
      const edits=[{action:"append_choice_options",values:["LocalC"]},
        {action:"reorder_choice_options",orderedLabels:["LocalC","LocalB","LocalA"],expected:["LocalA","LocalB","LocalC"]},
        {action:"set_choice_colors",label:"LocalC",colors:{textColor:"#123456"}},
        {action:"remove_choice_option",label:"LocalB",confirmRemoveChoice:true}];
      for(const edit of edits) {
        const beforePreview=await readChoiceFields();
        if(edit.action==="reorder_choice_options"){
          await callToolExpectError(bridgeBaseUrl,"grist_change_structure",{...target,...edit,expected:["LocalB","LocalA","LocalC"],preview:true});
          assert(isDeepStrictEqual(await readChoiceFields(),beforePreview)&&isDeepStrictEqual(await choiceColumnMeta(),commonBefore),
            "native_local_choice_order_conflict_changed_state");
        }
        const preview=resultJson(await callTool(bridgeBaseUrl,"grist_change_structure",{...target,...edit,preview:true}),"native_local_choice_preview");
        assert(isDeepStrictEqual(preview,{...target,source:"field",preview:true,pendingChange:true})&&
          isDeepStrictEqual(await readChoiceFields(),beforePreview)&&isDeepStrictEqual(await choiceColumnMeta(),commonBefore),
          "native_local_choice_preview_changed_state");
        const changed=resultJson(await callTool(bridgeBaseUrl,"grist_change_structure",{...target,...edit}),"native_local_choice_change");
        const replay=resultJson(await callTool(bridgeBaseUrl,"grist_change_structure",{...target,...edit}),"native_local_choice_replay");
        assert(changed.changed===true&&changed.persistedOptionsVerified===true&&changed.source==="field"&&replay.changed===false,
          "native_local_choice_write_not_verified");
      }
      const local=resultJson(await callTool(bridgeBaseUrl,"grist_inspect",{...target,action:"choice_options"}),"native_local_choice_observed");
      assert(local.source==="field"&&isDeepStrictEqual(local.choices,[
        {label:"LocalC",colorsStatus:"observed",colors:{textColor:"#123456"}},
        {label:"LocalA",colorsStatus:"observed",colors:{fillColor:"#ABCDEF"}}]),"native_local_choice_observation_wrong");
      await qualifyCombinedPresentation(target);
      const after=(await readChoiceFields()).records.find(row=>row.id===field.id)!;
      assert(isDeepStrictEqual(JSON.parse(String(after.fields.widgetOptions)),{...localOptions,choices:["LocalC","LocalA"],
        choiceOptions:{...localOptions.choiceOptions,LocalC:{textColor:"#123456"}}}),"native_local_choice_siblings_lost");
    }
    assert(isDeepStrictEqual(await choiceColumnMeta(),commonBefore),"native_local_choice_changed_common");
    assert(isDeepStrictEqual((await readChoices()).records,currentRows.records),"native_local_choice_changed_values");

    const columnPath = `${configuredDocPath}/tables/Placements/columns`;
    const nativeColumns = await gristApi(gristBaseUrl, apiKey, columnPath) as {
      columns: Array<{ id: string; fields: { colRef: number; widgetOptions: string } }>;
    };
    assert(nativeColumns.columns.length === 8, "configured_columns_replay_changed_count");
    const oracle = nativeColumns.columns.find(column => column.id === "Oracle");
    assert(oracle, "configured_native_parser_oracle_missing");
    for (const [id, text] of [
      ["ActiveMentor", 'choice.Status == "validé"'],
      ["ClassMentor", "choice.Class == $Class"],
      ["EligibleMentors", "choice.id in $Eligible"],
      ["StatusMentor", "choice.Status == $Status"]
    ]) {
      const created = nativeColumns.columns.find(column => column.id === id);
      assert(created, "configured_dropdown_column_missing");
      const actual = JSON.parse(created.fields.widgetOptions).dropdownCondition;
      assert(actual.text === text, "configured_dropdown_text_mismatch");
      await gristApi(gristBaseUrl, apiKey, `${configuredDocPath}/apply`, {
        method: "POST", body: JSON.stringify([["UpdateRecord", "_grist_Tables_column", oracle.fields.colRef,
          { widgetOptions: JSON.stringify({ dropdownCondition: { text } }) }]])
      });
      const roundtrip = await gristApi(gristBaseUrl, apiKey, columnPath) as typeof nativeColumns;
      const parsed = JSON.parse(roundtrip.columns.find(column => column.id === "Oracle")!.fields.widgetOptions)
        .dropdownCondition.parsed;
      assert(isDeepStrictEqual(JSON.parse(parsed), JSON.parse(actual.parsed)),
        "configured_dropdown_differs_from_native_parser");
    }

    const predicateDiscovery = resultJson(await callTool(bridgeBaseUrl, "grist_discover", {
      action: "columns", documentId: emptyDocumentId, tableId: "Placements"
    }), "native_reference_predicate_discovery");
    const observed = (predicateDiscovery.columns as Array<{ id: string; fields: Record<string, unknown> }>)
      .find(column => column.id === "ActiveMentor")?.fields.dropdownCondition;
    assert(isDeepStrictEqual(observed, { status: "protected", textAstAgreement: "canonical_match", nativePredicate: [
      "Eq", ["Attr", ["Name", "choice"], ["Redacted"]], ["Const", ["Redacted"]]
    ] }), "native_reference_predicate_projection_mismatch");

    for (const id of ["ClassMentor", "EligibleMentors", "StatusMentor"]) {
      const diagnostic = (predicateDiscovery.columns as Array<{id: string; fields: Record<string, unknown>}>)
        .find(column => column.id === id)?.fields.dropdownCondition as {textAstAgreement?: string} | undefined;
      assert(diagnostic?.textAstAgreement === "canonical_match", "native_reference_text_ast_agreement_mismatch");
    }

    for (const [tableId,role,expected] of [
      ["Mentors","choice",["ActiveMentor","StatusMentor"]],
      ["Placements","rec",["StatusMentor"]]
    ] as const) {
      const incoming=resultJson(await callTool(bridgeBaseUrl,"grist_inspect",{
        action:"column_dependencies",documentId:emptyDocumentId,tableId,columnId:"Status"
      }),"native_incoming_dropdown_operands") as {dropdownPredicate:{basis:string;references:unknown[]}};
      assert(incoming.dropdownPredicate.basis==="persisted_ast","native_incoming_dropdown_basis_wrong");
      for(const columnId of expected) assert(incoming.dropdownPredicate.references.some(ref=>isDeepStrictEqual(ref,{
        tableId:"Placements",columnId,role,textAstAgreement:"canonical_match"
      })),"native_incoming_dropdown_operand_wrong");
      assert(!JSON.stringify(incoming.dropdownPredicate).includes("validé"),"native_incoming_dropdown_literal_leaked");
    }

    const configuredPage = resultJson(await callTool(bridgeBaseUrl, "grist_add_ui", {
      action: "create_page", documentId: emptyDocumentId, tableId: "Placements", name: "Applications"
    }), "configured_form_page");
    const configuredPageId = positiveResultId((configuredPage.page as { id: number }).id, "configured_form_page_id");
    // The full configuration fixture may saturate the compatibility read
    // limit. A missing field under that bound must not prove absence.
    const configuredFieldPath=`${configuredDocPath}/tables/_grist_Views_section_field/records?hidden=true`;
    const configuredFieldInventory=await gristApi(gristBaseUrl,apiKey,configuredFieldPath) as {records:unknown[]};
    if(configuredFieldInventory.records.length>=COMPAT_TOOL_LIMITS.maxReadRecords) {
      const bounded=resultJson(await callTool(bridgeBaseUrl,"grist_inspect",{
        action:"column_dependencies",documentId:emptyDocumentId,tableId:"Mentors",columnId:"Status"
      }),"native_local_dropdown_bounded") as {fieldDropdownPredicate:{incomplete:boolean}};
      assert(bounded.fieldDropdownPredicate.incomplete,"native_local_dropdown_saturation_unreported");
    }

    // Native local dropdown evidence: a compact disposable witness avoids
    // exhausting the compatibility bridge's deliberately small metadata bound.
    {
      const doc=createdDocumentId(resultJson(await callTool(bridgeBaseUrl,"grist_add_structure",{
        action:"create_document",workspaceId,name:"Compatibility Local Dropdown"
      }),"native_local_dropdown_doc"),"create_document");
      await callTool(bridgeBaseUrl,"grist_add_structure",{
        action:"ensure_tables",documentId:doc,tables:[
          {id:"Mentors",columns:[{id:"Status",fields:{type:"Text",isFormula:false}},
            {id:"DisplayName",fields:{type:"Text",isFormula:false}}]},
          {id:"Placements",columns:[{id:"Status",fields:{type:"Text",isFormula:false}},
            {id:"ActiveMentor",fields:{type:"Ref:Mentors",isFormula:false}}]}
        ]
      });
      const commonText='choice.Status == "validé"';
      const localText="choice.Status == $Status";
      const docPath=`/api/docs/${encodeURIComponent(doc)}`;
      const columnSnapshot=await gristApi(gristBaseUrl,apiKey,`${docPath}/tables/Placements/columns`) as typeof nativeColumns;
      const column=columnSnapshot.columns.find(c=>c.id==="ActiveMentor");
      assert(column,"native_local_dropdown_column_missing");
      const apply=(actions:unknown[])=>gristApi(gristBaseUrl,apiKey,`${docPath}/apply`,{
        method:"POST",body:JSON.stringify(actions)
      });
      // Supply text only so that the retained AST is produced by Grist itself.
      await apply([["UpdateRecord","_grist_Tables_column",column.fields.colRef,{
        widgetOptions:JSON.stringify({dropdownCondition:{text:commonText}})
      }]]);
      const page=resultJson(await callTool(bridgeBaseUrl,"grist_add_ui",{
        action:"create_page",documentId:doc,tableId:"Placements",name:"Local dropdown"
      }),"native_local_dropdown_page") as {page:{id:number}};
      const grid=resultJson(await callTool(bridgeBaseUrl,"grist_add_ui",{
        action:"add_widget",documentId:doc,pageId:page.page.id,tableId:"Placements",type:"record"
      }),"native_local_dropdown_grid") as {widget:{id:number}};
      const readFields=()=>gristApi(gristBaseUrl,apiKey,
        `${docPath}/tables/_grist_Views_section_field/records?hidden=true`) as Promise<{
          records:Array<{id:number;fields:Record<string,unknown>}>
        }>;
      const fields=await readFields();
      assert(fields.records.length<COMPAT_TOOL_LIMITS.maxReadRecords,"native_local_dropdown_fixture_exceeds_read_bound");
      const field=fields.records.find(row=>row.fields.parentId===grid.widget.id&&row.fields.colRef===column.fields.colRef);
      assert(field,"native_local_dropdown_field_missing");
      const read=async(tableId="Mentors")=>resultJson(await callTool(bridgeBaseUrl,"grist_inspect",{
        action:"column_dependencies",documentId:doc,tableId,columnId:"Status"
      }),"native_local_dropdown_dependencies") as {dropdownPredicate:{references:unknown[]};
        fieldDropdownPredicate:{basis:string;references:unknown[];incomplete:boolean;truncated:boolean}};
      const setOptions=(widgetOptions:unknown)=>apply([["UpdateRecord","_grist_Views_section_field",field.id,{widgetOptions}]]);
      const owner={pageId:page.page.id,widgetId:grid.widget.id,tableId:"Placements",columnId:"ActiveMentor"};
      const expected={...owner,role:"choice",textAstAgreement:"canonical_match"};
      await setOptions("");
      const inherited=await read();
      assert(inherited.fieldDropdownPredicate.references.length===0,"native_inherited_dropdown_duplicated");
      assert(inherited.dropdownPredicate.references.some(ref=>isDeepStrictEqual(ref,{
        tableId:"Placements",columnId:"ActiveMentor",role:"choice",textAstAgreement:"canonical_match"
      })),"native_common_dropdown_operand_missing");
      await setOptions(JSON.stringify({dropdownCondition:{text:localText}}));
      const persisted=(await readFields()).records.find(row=>row.id===field.id);
      let textMatches=false,astMatches=false;
      try {
        const predicate=JSON.parse(String(persisted?.fields.widgetOptions)).dropdownCondition;
        textMatches=predicate.text===localText;
        astMatches=typeof predicate.parsed==="string"&&isDeepStrictEqual(JSON.parse(predicate.parsed),
          ["Eq",["Attr",["Name","choice"],"Status"],["Attr",["Name","rec"],"Status"]]);
      } catch { /* bounded boolean diagnostic, no raw metadata */ }
      assert(textMatches&&astMatches,"native_local_dropdown_parser_readback_wrong");
      const local=await read();
      const recordLocal=await read("Placements");
      assert(local.fieldDropdownPredicate.basis==="persisted_ast"&&
        local.fieldDropdownPredicate.references.some(ref=>isDeepStrictEqual(ref,expected)),
        "native_local_dropdown_operand_wrong");
      assert(recordLocal.fieldDropdownPredicate.references.some(ref=>isDeepStrictEqual(ref,{
        ...owner,role:"rec",textAstAgreement:"canonical_match"
      })),"native_local_dropdown_record_operand_wrong");
      assert(isDeepStrictEqual(local.dropdownPredicate,inherited.dropdownPredicate)&&
        !JSON.stringify(local.fieldDropdownPredicate).includes(localText)&&
        !JSON.stringify(local.fieldDropdownPredicate).includes("validé"),"native_local_dropdown_leaked_or_changed_common");
      await setOptions("");
      const restored=await read();
      assert(restored.fieldDropdownPredicate.references.length===0&&
        isDeepStrictEqual(restored.dropdownPredicate,inherited.dropdownPredicate),"native_local_dropdown_restore_wrong");

      // Extend the same compact witness with real native common/local display
      // definitions. Observe direct pointers, not the rendering or formula result.
      const displayIntent={action:"update_columns",documentId:doc,tableId:"Placements",
        columns:[{id:"ActiveMentor",fields:{visibleColumnId:"Status"}}]};
      const readDisplayMetadata=()=>Promise.all(["Placements","Mentors"].map(table=>
        gristApi(gristBaseUrl,apiKey,docPath+"/tables/"+table+"/columns?hidden=true")));
      const displayBefore=await readDisplayMetadata();
      const displayPreview=resultJson(await callTool(bridgeBaseUrl,"grist_change_structure",{...displayIntent,preview:true}),
        "native_reference_display_preview");
      assert(isDeepStrictEqual(displayPreview,{documentId:doc,tableId:"Placements",preview:true,targetColumnIds:["ActiveMentor"],pendingNativeDispatch:true})&&
        isDeepStrictEqual(await readDisplayMetadata(),displayBefore),"native_reference_display_preview_changed_state");
      await callTool(bridgeBaseUrl,"grist_change_structure",displayIntent);
      const mentors=await gristApi(gristBaseUrl,apiKey,`${docPath}/tables/Mentors/columns`) as typeof nativeColumns;
      const nameRef=positiveResultId(mentors.columns.find(c=>c.id==="DisplayName")?.fields.colRef,
        "native_local_display_name_ref");
      const readDisplay=async(columnId:string)=>resultJson(await callTool(bridgeBaseUrl,"grist_inspect",{
        action:"column_dependencies",documentId:doc,tableId:"Mentors",columnId
      }),"native_local_display_dependencies") as {referenceDisplay:{references:unknown[]};
        fieldReferenceDisplay:{references:unknown[];incomplete:boolean;truncated:boolean}};
      const common=await readDisplay("Status");
      assert(common.fieldReferenceDisplay.references.length===0&&
        common.referenceDisplay.references.some(ref=>isDeepStrictEqual(ref,{
          tableId:"Placements",columnId:"ActiveMentor"
        })),"native_inherited_display_duplicated_or_common_missing");
      await apply([["UpdateRecord","_grist_Views_section_field",field.id,{widgetOptions:"{}",visibleCol:nameRef}],
        ["SetDisplayFormula","Placements",field.id,null,"$ActiveMentor.DisplayName"]]);
      const localDisplay=await readDisplay("DisplayName");
      assert(isDeepStrictEqual(localDisplay.fieldReferenceDisplay.references,[owner])&&
        localDisplay.referenceDisplay.references.length===0&&
        !localDisplay.fieldReferenceDisplay.truncated,"native_local_display_wrong");
      assert(isDeepStrictEqual((await readDisplay("Status")).referenceDisplay,common.referenceDisplay),
        "native_local_display_changed_common");
      await apply([["SetDisplayFormula","Placements",field.id,null,""],
        ["UpdateRecord","_grist_Views_section_field",field.id,{widgetOptions:"",visibleCol:0}]]);
      assert((await readDisplay("DisplayName")).fieldReferenceDisplay.references.length===0&&
        isDeepStrictEqual((await readDisplay("Status")).referenceDisplay,common.referenceDisplay),
        "native_local_display_restore_wrong");
    }
    const newConfiguredForm = resultJson(await callTool(bridgeBaseUrl, "grist_add_ui", {
      action: "add_widget", documentId: emptyDocumentId, pageId: configuredPageId, tableId: "Placements", type: "form"
    }), "configured_form");
    const configuredFormId = positiveResultId((newConfiguredForm.widget as { id: number }).id, "configured_form_id");
    // The Form API supplies native reference values, not the grid autocomplete
    // results. Prove the distinction with two records and opposite predicates,
    // under the same synthetic native API credential.
    await gristApi(gristBaseUrl, apiKey, `${configuredDocPath}/apply`, {
      method: "POST", body: JSON.stringify([
        ["AddRecord", "Mentors", 1, {Status: "validé"}],
        ["AddRecord", "Mentors", 2, {Status: "actif"}]
      ])
    });
    const nativeMentors = await gristApi(gristBaseUrl, apiKey,
      `${configuredDocPath}/tables/Mentors/records`) as {
        records: Array<{id: number; fields: {Status: string}}>;
      };
    assert(isDeepStrictEqual(nativeMentors.records.map(row => [row.id, row.fields.Status]),
      [[1, "validé"], [2, "actif"]]), "native_form_reference_fixture_unconfirmed");
    const readConfiguredForm = async () => await gristApi(gristBaseUrl, apiKey,
      `${configuredDocPath}/forms/${configuredFormId}`) as {
        formFieldsById: Record<number, { colId: string; question: string; options: Record<string, unknown>;
          refValues?: Array<[number, unknown]> }>;
      };
    const assertFormReferencePayload = (preview: Awaited<ReturnType<typeof readConfiguredForm>>,
      predicate: string) => {
      for (const [colId, text] of [["ActiveMentor", predicate], ["EligibleMentors", "choice.id in $Eligible"]]) {
        const field = Object.values(preview.formFieldsById).find(item => item.colId === colId);
        const condition = field?.options.dropdownCondition as {text?: unknown} | undefined;
        assert(condition?.text === text && Array.isArray(field?.refValues) &&
          isDeepStrictEqual(field.refValues.map(([id]) => id).sort((a, b) => a - b), [1, 2]),
          "native_form_reference_payload_not_distinct_from_grid_predicate");
      }
    };
    const configuredFormPreview = await readConfiguredForm();
    assertFormReferencePayload(configuredFormPreview, 'choice.Status == "validé"');
    const question = Object.values(configuredFormPreview.formFieldsById).find(field => field.colId === "ActiveMentor");
    assert(question?.question === "Preferred mentor" && question.options.formRequired === true &&
      question.options.formAcceptFromUrl === true, "configured_form_defaults_not_used_natively");

    // #295: change and clear a native reference dropdown predicate on an existing column.
    const conditionRequest = {
      action: "update_dropdown_condition", documentId: emptyDocumentId,
      tableId: "Placements", columnId: "ActiveMentor",
      condition: { kind: "choice_field_equals_literal", choiceColumnId: "Status", value: "actif" }
    };
    const previewDropdown=async(request:Record<string,unknown>,pendingChange:boolean)=>{
      const before=await gristApi(gristBaseUrl,apiKey,columnPath);
      const formBefore=await readConfiguredForm();
      const result=resultJson(await callTool(bridgeBaseUrl,"grist_change_structure",{...request,preview:true}),"native_dropdown_preview");
      assert(isDeepStrictEqual(result,{documentId:emptyDocumentId,tableId:"Placements",columnId:"ActiveMentor",
        preview:true,pendingChange})&&isDeepStrictEqual(await gristApi(gristBaseUrl,apiKey,columnPath),before)&&
        isDeepStrictEqual(await readConfiguredForm(),formBefore),"native_dropdown_preview_changed_state");
    };
    const guardedDropdown={...conditionRequest,expected:{...conditionRequest.condition,value:"validé"}};
    const guardBefore=await gristApi(gristBaseUrl,apiKey,columnPath);
    const guardFormBefore=await readConfiguredForm();
    for(const preview of [false,true]){
      await callToolExpectError(bridgeBaseUrl,"grist_change_structure",{...guardedDropdown,expected:null,...(preview?{preview:true}:{})});
      assert(isDeepStrictEqual(await gristApi(gristBaseUrl,apiKey,columnPath),guardBefore)&&
        isDeepStrictEqual(await readConfiguredForm(),guardFormBefore),"native_dropdown_guard_conflict_changed_state");
    }
    await previewDropdown(guardedDropdown,true);
    const changedDropdown = resultJson(await callTool(bridgeBaseUrl, "grist_change_structure",
      guardedDropdown), "native_dropdown_update") as { changed: boolean; persistedOptionsVerified: boolean };
    assert(changedDropdown.changed && changedDropdown.persistedOptionsVerified,
      "native_dropdown_update_not_verified");
    await previewDropdown(guardedDropdown,false);
    const changedDropdownReplay = resultJson(await callTool(bridgeBaseUrl, "grist_change_structure",
      guardedDropdown), "native_dropdown_replay") as { changed: boolean; persistedOptionsVerified: boolean };
    assert(changedDropdownReplay.changed === false && changedDropdownReplay.persistedOptionsVerified,
      "native_dropdown_update_replayed");
    const activeOptionsAfterUpdate = await gristApi(gristBaseUrl, apiKey, columnPath) as typeof nativeColumns;
    const changedActive = JSON.parse(String(activeOptionsAfterUpdate.columns.find(
      column => column.id === "ActiveMentor")?.fields.widgetOptions)) as Record<string, unknown>;
    const changedCondition = changedActive.dropdownCondition as { text: string; parsed: string };
    assert(changedCondition.text === 'choice.Status == "actif"' &&
      isDeepStrictEqual(JSON.parse(changedCondition.parsed), [
        "Eq", ["Attr", ["Name", "choice"], "Status"], ["Const", "actif"]
      ]) && changedActive.question === "Preferred mentor" &&
      changedActive.formRequired === true && changedActive.formAcceptFromUrl === true,
      "native_dropdown_update_lost_form_defaults_or_compilation");
    assertFormReferencePayload(await readConfiguredForm(), 'choice.Status == "actif"');
    // These are current-credential Form API observations, not grid candidate
    // visibility, rendered Form choices, or anonymous/public access evidence.
    await callToolExpectError(bridgeBaseUrl, "grist_change_structure", {
      ...conditionRequest, condition: { kind: "choice_id_in_record_reflist", recordColumnId: "Class" }
    });
    let previousDropdownCondition:unknown=conditionRequest.condition;
    for (const kind of ["all", "any"]) {
      const composition = { ...conditionRequest, expected:previousDropdownCondition, condition: {kind, conditions: [
        {kind: "choice_field_equals_record_ref", choiceColumnId: "Class", recordColumnId: "Class"},
        {kind: "choice_field_equals_record", choiceColumnId: "Status", recordColumnId: "Status"},
        {kind: "not", condition: {kind: "choice_field_equals_literal", choiceColumnId: "Status", value: "actif"}}
      ]} };
      await previewDropdown(composition,true);
      const composite = resultJson(await callTool(bridgeBaseUrl, "grist_change_structure", composition),
        "native_dropdown_composition");
      assert(composite.changed === true && composite.persistedOptionsVerified === true,
        "native_dropdown_composition_not_verified");
      const stored = await gristApi(gristBaseUrl, apiKey, columnPath) as typeof nativeColumns;
      const options = JSON.parse(stored.columns.find(column => column.id === "ActiveMentor")!.fields.widgetOptions);
      const actual = options.dropdownCondition;
      await gristApi(gristBaseUrl, apiKey, `${configuredDocPath}/apply`, {
        method: "POST", body: JSON.stringify([["UpdateRecord", "_grist_Tables_column", oracle.fields.colRef,
          { widgetOptions: JSON.stringify({ dropdownCondition: { text: actual.text } }) }]])
      });
      const parsedNative = await gristApi(gristBaseUrl, apiKey, columnPath) as typeof nativeColumns;
      const expected = JSON.parse(parsedNative.columns.find(column => column.id === "Oracle")!.fields.widgetOptions)
        .dropdownCondition.parsed;
      assert(isDeepStrictEqual(JSON.parse(expected), JSON.parse(actual.parsed)) &&
        options.question === "Preferred mentor" && options.formRequired === true &&
        options.formAcceptFromUrl === true, "native_composite_dropdown_parser_or_preservation_mismatch");
      const replay = resultJson(await callTool(bridgeBaseUrl, "grist_change_structure", composition),
        "native_dropdown_composition_replay");
      assert(replay.changed === false, "native_dropdown_composition_replayed");
      previousDropdownCondition=composition.condition;
    }
    const guardedClear={...conditionRequest,condition:null,expected:previousDropdownCondition};
    await previewDropdown(guardedClear,true);
    const clearedDropdown = resultJson(await callTool(bridgeBaseUrl, "grist_change_structure", guardedClear), "native_dropdown_clear") as { changed: boolean; persistedOptionsVerified: boolean };
    assert(clearedDropdown.changed && clearedDropdown.persistedOptionsVerified,
      "native_dropdown_clear_not_verified");
    const activeOptionsAfterClear = await gristApi(gristBaseUrl, apiKey, columnPath) as typeof nativeColumns;
    const clearOptions = JSON.parse(String(activeOptionsAfterClear.columns.find(
      column => column.id === "ActiveMentor")?.fields.widgetOptions)) as Record<string, unknown>;
    assert(!Object.hasOwn(clearOptions, "dropdownCondition") &&
      clearOptions.question === "Preferred mentor" && clearOptions.formRequired === true &&
      clearOptions.formAcceptFromUrl === true, "native_dropdown_clear_lost_unrelated_form_options");
    await previewDropdown(guardedClear,false);
    const guardClearReplay=resultJson(await callTool(bridgeBaseUrl,"grist_change_structure",guardedClear),"native_dropdown_guard_clear_replay");
    assert(guardClearReplay.changed===false&&isDeepStrictEqual(await gristApi(gristBaseUrl,apiKey,columnPath),activeOptionsAfterClear),
      "native_dropdown_guard_clear_replayed");
    await previewDropdown({...conditionRequest,expected:null},true);

    const copied = resultJson(
      await callTool(bridgeBaseUrl, "grist_add_structure", {
        action: "copy_document_as_template",
        sourceDocumentId: documentId,
        workspaceId,
        name: "Compatibility Template"
      }),
      "copy_document_as_template"
    );
    const copiedDocumentId = createdDocumentId(copied, "copy_document_as_template");
    assert(copiedDocumentId !== documentId, "template_copy_id_reused");

    const copiedRows = resultText(
      await callTool(bridgeBaseUrl, "grist_query", {
        documentId: copiedDocumentId,
        tableId: TABLE_ID,
        limit: 10
      })
    );
    assert(!copiedRows.includes("Alpha") && !copiedRows.includes("Beta"), "template_copy_retained_user_rows");

    // A full copy retains records, unlike native asTemplate:true.
    const fullCopied = resultJson(
      await callTool(bridgeBaseUrl, "grist_add_structure", {
        action: "copy_document",
        sourceDocumentId: documentId,
        workspaceId,
        name: "Compatibility Full Copy"
      }),
      "copy_document"
    );
    const fullCopiedId = createdDocumentId(fullCopied, "copy_document");
    assert(fullCopiedId !== documentId && fullCopiedId !== copiedDocumentId,
      "full_copy_id_reused");
    const fullRows = resultText(
      await callTool(bridgeBaseUrl, "grist_query", {
        documentId: fullCopiedId,
        tableId: TABLE_ID,
        limit: 10
      })
    );
    assert(fullRows.includes("Alpha") && fullRows.includes("Beta"),
      "full_copy_lost_source_rows");

    const queried = resultText(
      await callTool(bridgeBaseUrl, "grist_query", {
        documentId,
        tableId: TABLE_ID,
        limit: 10
      })
    );
    assert(queried.includes("Alpha") && queried.includes("Beta"), "record_roundtrip_failed");

    const inspected = resultText(
      await callTool(bridgeBaseUrl, "grist_inspect", {
        action: "document",
        documentId
      })
    );
    assert(inspected.includes(TABLE_ID), "table_missing_from_inspection");
    assert(inspected.includes(PAGE_NAME), "page_missing_from_inspection");

    const settingsDocPath = `/api/docs/${encodeURIComponent(documentId)}`;
    const persistedDocSettings = JSON.stringify({ locale: "fr-FR", currency: "EUR", opaque: "synthetic-private-settings" });
    await gristApi(gristBaseUrl, apiKey, `${settingsDocPath}/apply`, {
      method: "POST",
      body: JSON.stringify([
        ["UpdateRecord", "_grist_DocInfo", 1, {
          timezone: "UTC",
          documentSettings: persistedDocSettings
        }],
        ["AddColumn", TABLE_ID, "TimezoneOffset", {
          type: "Numeric", isFormula: true,
          formula: "DTIME(DATE(2025, 1, 15)).utcoffset().total_seconds()"
        }]
      ])
    });
    for (const update of [
      { timezone: "Europe/Invalid" },
      { timezone: "America/Ciudad_Juarez" },
      { timezone: "Europe/Paris", name: "Unexpected name" }
    ]) {
      await callToolExpectError(bridgeBaseUrl, "grist_change_structure", {
        action: "update_document", documentId, update
      });
    }
    const settingsSnapshot=()=>gristApi(gristBaseUrl,apiKey,`${settingsDocPath}/tables/_grist_DocInfo/records?hidden=true`);
    const assertSettingsPreview=async(update:{timezone:string}|{locale:string},pendingNativeDispatch:boolean)=>{
      const before=await settingsSnapshot();
      const preview=resultJson(await callTool(bridgeBaseUrl,"grist_change_structure",{
        action:"update_document",documentId,update,preview:true
      }),"native_document_settings_preview");
      assert(isDeepStrictEqual(preview,{documentId,preview:true,pendingNativeDispatch})&&
        isDeepStrictEqual(await settingsSnapshot(),before),"native_document_settings_preview_changed");
    };
    for (const [timezone, expectedChanged] of [
      ["Europe/Paris", true], ["Europe/Paris", false], ["UTC", true], ["Europe/Paris", true]
    ] as const) {
      await assertSettingsPreview({timezone},expectedChanged);
      const updateResult = resultJson(await callTool(bridgeBaseUrl, "grist_change_structure", {
        action: "update_document", documentId, update: { timezone }
      }), "native_document_timezone_update");
      assert(updateResult.changed === expectedChanged, "native_document_timezone_changed_mismatch");
      const computed = await gristApi(gristBaseUrl, apiKey,
        `${settingsDocPath}/tables/${TABLE_ID}/records?limit=1`) as {
          records: Array<{ fields: Record<string, unknown> }>;
        };
      assert(computed.records[0]?.fields.TimezoneOffset === (timezone === "UTC" ? 0 : 3600),
        "native_document_timezone_formula_mismatch");
    }
    // #295: synthetic native locale updates must preserve unprojected settings.
    await callToolExpectError(bridgeBaseUrl, "grist_change_structure", {
      action: "update_document", documentId, update: { locale: "de-DE" }
    });
    await callToolExpectError(bridgeBaseUrl, "grist_change_structure", {
      action: "update_document", documentId, update: { locale: "en-US", timezone: "UTC" }
    });
    for (const [locale, changed] of [["en-US", true], ["en-US", false], ["fr-FR", true]] as const) {
      await assertSettingsPreview({locale},changed);
      const result = resultJson(await callTool(bridgeBaseUrl, "grist_change_structure", {
        action: "update_document", documentId, update: { locale }
      }), "native_document_locale_write") as { changed: boolean; settings: {
        locale: string; timezone: string
      } };
      assert(result.changed === changed && result.settings.locale === locale &&
        result.settings.timezone === "Europe/Paris", "native_document_locale_postcondition");
    }
    const docInfo = await gristApi(gristBaseUrl, apiKey,
      `${settingsDocPath}/tables/_grist_DocInfo/records?hidden=true`) as {
        records: Array<{ id: number; fields: Record<string, unknown> }>;
      };
    const nativeSettings = docInfo.records.find(record => record.id === 1)?.fields;
    assert(nativeSettings?.timezone === "Europe/Paris" &&
      nativeSettings?.documentSettings === persistedDocSettings, "native_document_timezone_preservation_mismatch");
    const settingsInspection = resultJson(await callTool(bridgeBaseUrl, "grist_inspect", {
      action: "document", documentId
    }), "native_document_settings_inspection");
    const settings = (settingsInspection.document as Record<string, unknown>).settings;
    assert(isDeepStrictEqual(settings, { status: "supported", locale: "fr-FR", timezone: "Europe/Paris" }),
      "native_document_settings_shape_mismatch");
    assert(!JSON.stringify(settingsInspection).includes("synthetic-private-settings"),
      "native_document_settings_private_value_exposed");

    // Persist a native form in the disposable fixture. Section intent alone
    // cannot publish it because no native page share is created.
    const docPath = `/api/docs/${encodeURIComponent(documentId)}`;
    type MetaRecords = { records: Array<{ id: number; fields: Record<string, unknown> }> };
    const [nativeSections, sectionFields, columns] = await Promise.all(
      ["_grist_Views_section", "_grist_Views_section_field", "_grist_Tables_column"].map(
        async table => await gristApi(gristBaseUrl, apiKey,
          `${docPath}/tables/${table}/records?hidden=true`) as MetaRecords
      )
    );
    const formSection = nativeSections?.records.find(row => row.id === firstCardId);
    assert(formSection, "form_fixture_section_missing");
    const column = columns?.records.find(row =>
      row.fields.parentId === formSection.fields.tableRef && row.fields.colId === "Name");
    assert(column, "form_fixture_column_missing");
    const formField = sectionFields?.records.find(row =>
      row.fields.parentId === formSection.id && row.fields.colRef === column.id);
    assert(formField, "form_fixture_field_missing");
    const layoutSpec = JSON.stringify({
      id: "root", type: "Layout", submitText: "Send", successText: "Thank you",
      successURL: "https://example.test/?key=synthetic-private-form-marker",
      children: [
        { id: "paragraph", type: "Paragraph", text: "Application" },
        { id: "section", type: "Section", children: [{ id: "field", type: "Field", leaf: formField.id }] },
        { id: "submit", type: "Submit" }
      ]
    });
    await gristApi(gristBaseUrl, apiKey, `${docPath}/apply`, {
      method: "POST",
      body: JSON.stringify([
        ["UpdateRecord", "_grist_Tables_column", column.id, {
          widgetOptions: JSON.stringify({
            question: "Your name", formRequired: true, formAcceptFromUrl: true,
            dropdownCondition: { text: 'choice.Status == "active"' }
          })
        }],
        ["UpdateRecord", "_grist_Views_section_field", formField.id, {
          widgetOptions: JSON.stringify({ question: "Preferred name" })
        }],
        ["UpdateRecord", "_grist_Views_section", formSection.id, {
          parentKey: "form", layoutSpec, options: "", shareOptions: '{"form":true,"publish":true}'
        }]
      ])
    });
    // #295: publish a real native Form only after explicit confirmation and Owner proof.
    // Start from a synthetic unpublished Form, without changing any user document.
    await gristApi(gristBaseUrl, apiKey, `${docPath}/apply`, {
      method: "POST",
      body: JSON.stringify([["UpdateRecord", "_grist_Views_section", formSection.id, {
        shareOptions: '{"form":true,"publish":false}'
      }]])
    });
    await callToolExpectError(bridgeBaseUrl, "grist_change_ui", {
      action: "publish_form", documentId, pageId, widgetId: formSection.id
    });
    const publishedForm = resultJson(await callTool(bridgeBaseUrl, "grist_change_ui", {
      action: "publish_form", documentId, pageId, widgetId: formSection.id, confirmPublic: true
    }), "native_publish_form") as {
      changed: boolean; publicationRequested: boolean; persistedPublicationIntentVerified: boolean;
      persistedPageShareVerified: boolean; publicSubmissionQualified: boolean
    };
    assert(publishedForm.changed && publishedForm.publicationRequested &&
      publishedForm.persistedPublicationIntentVerified && publishedForm.persistedPageShareVerified &&
      publishedForm.publicSubmissionQualified === false,
      "native_form_publication_not_verified");
    const publishedFormRecords = await gristApi(gristBaseUrl, apiKey,
      `${docPath}/tables/_grist_Views_section/records?hidden=true`) as MetaRecords;
    assert(JSON.parse(String(publishedFormRecords.records.find(
      row => row.id === formSection.id)?.fields.shareOptions)).publish === true,
      "native_form_publication_not_persisted");
    const [publishedPages, publishedShares] = await Promise.all(
      ["_grist_Pages", "_grist_Shares"].map(table => gristApi(gristBaseUrl, apiKey,
        `${docPath}/tables/${table}/records?hidden=true`) as Promise<MetaRecords>)
    );
    assert(publishedPages && publishedShares, "native_form_share_snapshot_unavailable");
    const pageShareRef = publishedPages.records.find(row => row.fields.viewRef === pageId)?.fields.shareRef;
    assert(typeof pageShareRef === "number" && pageShareRef > 0 &&
      publishedShares.records.some(row => row.id === pageShareRef &&
        JSON.parse(String(row.fields.options)).publish === true &&
        typeof row.fields.linkId === "string"), "native_published_form_missing_page_share");
    // Native _grist_Shares.linkId is an internal document-local ID, not the
    // public capability key created separately in Grist's home database.
    // Never construct an anonymous Form URL from this metadata-only identifier.
    const internalLinkId = publishedShares.records.find(row => row.id === pageShareRef)?.fields.linkId;
    assert(typeof internalLinkId === "string" && /^[a-zA-Z0-9_-]{1,100}$/.test(internalLinkId),
      "native_form_internal_link_id_missing");
    const sharePolicy = resultJson(await callTool(bridgeBaseUrl, "grist_inspect", {
      action: "access_rules", documentId
    }), "native_persisted_share_policy_context");
    assert(isDeepStrictEqual(sharePolicy.sharePolicyContext,
      {metadataObservation: "row_observed", effectiveRulesObserved: false}),
      "native_share_policy_context_missing");
    assert(!JSON.stringify(sharePolicy).includes(internalLinkId),
      "native_share_policy_context_disclosed_link_id");
    const internalLinkPath = "/api/s/" + internalLinkId;
    const wrongPublicRead = await fetch(
      new URL(internalLinkPath + "/forms/" + formSection.id, gristBaseUrl), {
        redirect: "manual", signal: AbortSignal.timeout(20_000)
      }
    );
    assert(wrongPublicRead.status === 404,
      "native_internal_link_id_must_not_be_used_as_public_share_key");
    const wrongPublicWrite = await fetch(
      new URL(internalLinkPath + "/tables/" + TABLE_ID + "/records", gristBaseUrl), {
        method: "POST", redirect: "manual",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ records: [{ fields: { Name: "gia-wrong-form-key-negative" } }] }),
        signal: AbortSignal.timeout(20_000)
      }
    );
    assert(wrongPublicWrite.status === 404,
      "native_internal_link_id_record_write_must_be_denied");
    const publicNegativeRecords = await gristApi(gristBaseUrl, apiKey,
      docPath + "/tables/" + TABLE_ID + "/records") as MetaRecords;
    assert(!publicNegativeRecords.records.some(row =>
      row.fields.Name === "gia-wrong-form-key-negative"),
      "native_internal_link_id_attempt_mutated_synthetic_table");

    const repeatedPublish = resultJson(await callTool(bridgeBaseUrl, "grist_change_ui", {
      action: "publish_form", documentId, pageId, widgetId: formSection.id, confirmPublic: true
    }), "native_publish_form_replay") as { changed: boolean };
    assert(repeatedPublish.changed === false, "native_form_publication_replay_wrote");
    // Native reversible Form disablement: preserve the existing page share and ACLs.
    await callToolExpectError(bridgeBaseUrl, "grist_change_ui", {
      action: "unpublish_form", documentId, pageId, widgetId: formSection.id
    });
    const unpublished = resultJson(await callTool(bridgeBaseUrl, "grist_change_ui", {
      action: "unpublish_form", documentId, pageId, widgetId: formSection.id,
      confirmUnpublish: true
    }), "native_form_unpublication") as {
      changed:boolean; persistedUnpublicationIntentVerified:boolean;
      nativePageSharePreserved:boolean; publicAccessRevocationQualified:boolean
    };
    assert(unpublished.changed && unpublished.persistedUnpublicationIntentVerified &&
      unpublished.nativePageSharePreserved && !unpublished.publicAccessRevocationQualified,
      "native_form_unpublication_not_verified");
    const [unpublishedSections, unpublishedPages, unpublishedShares] = await Promise.all(
      ["_grist_Views_section", "_grist_Pages", "_grist_Shares"].map(table =>
        gristApi(gristBaseUrl, apiKey,
          `${docPath}/tables/${table}/records?hidden=true`) as Promise<MetaRecords>)
    );
    assert(isDeepStrictEqual(unpublishedPages, publishedPages) &&
      isDeepStrictEqual(unpublishedShares, publishedShares),
      "native_unpublication_changed_page_or_share");
    const unpublishedFlags = JSON.parse(String(unpublishedSections?.records.find(
      row => row.id === formSection.id)?.fields.shareOptions));
    assert(unpublishedFlags.form === true && unpublishedFlags.publish === false,
      "native_form_unpublication_flag_not_persisted");
    const repeatedUnpublish = resultJson(await callTool(bridgeBaseUrl, "grist_change_ui", {
      action: "unpublish_form", documentId, pageId, widgetId: formSection.id,
      confirmUnpublish: true
    }), "native_form_unpublication_noop") as { changed:boolean };
    assert(!repeatedUnpublish.changed, "native_form_unpublication_noop_wrote");
    const republished = resultJson(await callTool(bridgeBaseUrl, "grist_change_ui", {
      action: "publish_form", documentId, pageId, widgetId: formSection.id,
      confirmPublic: true
    }), "native_republish_existing_form") as { changed:boolean };
    assert(republished.changed, "native_republication_did_not_change");

    const nativePreview = await gristApi(gristBaseUrl, apiKey, `${docPath}/forms/${formSection.id}`) as {
      formTableId: string;
      formFieldsById: Record<number, { colId: string; question: string }>;
    };
    assert(nativePreview.formTableId === TABLE_ID, "native_form_table_id_mismatch");
    const previewField = nativePreview.formFieldsById[formField.id];
    assert(previewField?.colId === "Name", "native_form_leaf_column_id_mismatch");
    assert(previewField.question === "Preferred name", "native_form_field_override_mismatch");
    const currentFormFields = await relationFieldInventory();
    console.log("native Form field inventory: "+currentFormFields.length+
      "; with retained relation control: "+(currentFormFields.length+unrelatedFields.length)+
      "; bound: "+COMPAT_TOOL_LIMITS.maxReadRecords);
    assert(currentFormFields.length<COMPAT_TOOL_LIMITS.maxReadRecords,
      `native_form_field_inventory_saturated:${currentFormFields.length}/${COMPAT_TOOL_LIMITS.maxReadRecords}`);
    const widgets = resultJson(await callTool(bridgeBaseUrl, "grist_inspect", {
      action: "page_widgets", documentId, pageId
    }), "native_form_inspection").widgets as Array<{ id: number; form?: unknown }>;
    const form = widgets.find(widget => widget.id === formSection.id)?.form;
    assert(isDeepStrictEqual(form, {
      status: "protected", sectionPublicationIntent: "requested", publicationQualification: "not_tested",
      tableId: TABLE_ID, submission: { submitText: "Send", successText: "Thank you", successUrlConfigured: true },
      layout: { type: "layout", children: [
        { type: "paragraph", text: "Application" },
        { type: "section", children: [
          { type: "field", columnId: "Name",
            columnOptions: { question: "Your name", required: true, acceptFromUrl: true },
            fieldOptions: { question: "Preferred name" }, dropdownConditionConfigured: true }
        ] },
        { type: "submit" }
      ] }
    }), "native_form_projection_mismatch");
    assert(!JSON.stringify(widgets).includes("synthetic-private-form-marker"),
      "native_form_secret_exposed");
    const dropdownDiscovery = resultJson(await callTool(bridgeBaseUrl, "grist_discover", {
      action: "columns", documentId, tableId: TABLE_ID
    }), "native_dropdown_column_inspection");
    const discoveredName = (dropdownDiscovery.columns as Array<{
      id: string; fields: Record<string, unknown>
    }>).find(item => item.id === "Name");
    assert(isDeepStrictEqual(discoveredName?.fields.dropdownCondition, { status: "protected" }),
      "native_dropdown_column_presence_missing");
    assert(isDeepStrictEqual(discoveredName?.fields.formColumnOptions, {
      status: "protected", question: "Your name", required: true, acceptFromUrl: true
    }), "native_form_column_options_projection_mismatch");
    const afterInspection = await gristApi(gristBaseUrl, apiKey,
      `${docPath}/tables/_grist_Views_section/records?hidden=true`) as MetaRecords;
    assert(afterInspection.records.find(row => row.id === formSection.id)?.fields.layoutSpec === layoutSpec,
      "form_inspection_modified_native_layout");

    // #295: write Form column options and preserve an existing opaque dropdown condition.
    const formOptionMetadata=()=>Promise.all(["_grist_Tables_column","_grist_Views_section","_grist_Views_section_field"]
      .map(table=>gristApi(gristBaseUrl,apiKey,`${docPath}/tables/${table}/records?hidden=true`)));
    const formColumnPreviewTarget={documentId,tableId:TABLE_ID,columnId:"Name"};
    const formColumnExpected={question:"Your name",required:true,acceptFromUrl:true};
    const formColumnPreview=async(pendingChange:boolean)=>{
      const before=await formOptionMetadata();
      const observed=resultJson(await callTool(bridgeBaseUrl,"grist_change_structure",{
        action:"update_form_column_options",...formColumnPreviewTarget,preview:true,
        update:{question:"Contact name",required:false,acceptFromUrl:false},expected:formColumnExpected
      }),"native_form_column_options_preview");
      assert(isDeepStrictEqual(observed,{...formColumnPreviewTarget,preview:true,pendingChange})&&
        isDeepStrictEqual(await formOptionMetadata(),before),"native_form_column_preview_changed_state");
    };
    const formGuardBefore=await formOptionMetadata();
    for(const preview of [false,true]){
      await callToolExpectError(bridgeBaseUrl,"grist_change_structure",{
        action:"update_form_column_options",...formColumnPreviewTarget,
        update:{question:"Contact name"},expected:{question:null},...(preview?{preview:true}:{})
      });
      assert(isDeepStrictEqual(await formOptionMetadata(),formGuardBefore),"native_form_column_guard_changed_state");
    }
    await formColumnPreview(true);
    const configuredForm = resultJson(await callTool(bridgeBaseUrl, "grist_change_structure", {
      action: "update_form_column_options", documentId, tableId: TABLE_ID, columnId: "Name",
      update: { question: "Contact name", required: false, acceptFromUrl: false },expected:formColumnExpected
    }), "native_form_column_options_write") as { changed: boolean; persistedOptionsVerified: boolean };
    assert(configuredForm.changed && configuredForm.persistedOptionsVerified,
      "native_form_column_options_not_verified");
    const persistedFormColumn = await gristApi(gristBaseUrl, apiKey,
      `${docPath}/tables/_grist_Tables_column/records?hidden=true`) as MetaRecords;
    const persistedFormOptions = JSON.parse(String(persistedFormColumn.records.find(
      row => row.id === column.id)?.fields.widgetOptions)) as Record<string, unknown>;
    assert(persistedFormOptions.question === "Contact name" &&
      persistedFormOptions.formRequired === false &&
      persistedFormOptions.formAcceptFromUrl === false &&
      (persistedFormOptions.dropdownCondition as { text: string }).text === 'choice.Status == "active"',
      "native_form_column_options_preservation_failed");
    const repeatedForm = resultJson(await callTool(bridgeBaseUrl, "grist_change_structure", {
      action: "update_form_column_options", documentId, tableId: TABLE_ID, columnId: "Name",
      update: { question: "Contact name", required: false, acceptFromUrl: false },expected:formColumnExpected
    }), "native_form_column_options_noop") as { changed: boolean };
    assert(repeatedForm.changed === false, "native_form_column_options_repeat_wrote");
    await formColumnPreview(false);

    // #295: native form layout creation from stable column IDs, after an
    // explicit fixture-only removal of the protected legacy redirect URL.
    const sanitizedFormLayout = JSON.parse(layoutSpec) as Record<string, unknown>;
    delete sanitizedFormLayout.successURL;
    sanitizedFormLayout.anotherResponse = false;
    await gristApi(gristBaseUrl, apiKey, `${docPath}/apply`, {
      method: "POST",
      body: JSON.stringify([["UpdateRecord", "_grist_Views_section", formSection.id, {
        layoutSpec: JSON.stringify(sanitizedFormLayout)
      }]])
    });
    const semanticFormLayout = {
      children: [
        { type: "paragraph", text: "Informations\u202f: stage synthétique" },
        { type: "section", children: [{ type: "field", columnId: "Name" }] },
        { type: "submit" }
      ],
      submitText: "Envoyer"
    };
    const layoutPreviewTarget={documentId,pageId,widgetId:formSection.id};
    const layoutPreview=async(pendingChange:boolean)=>{
      const before=await formOptionMetadata();
      const result=resultJson(await callTool(bridgeBaseUrl,"grist_change_ui",{
        action:"update_form_layout",...layoutPreviewTarget,layout:semanticFormLayout,preview:true
      }),"native_form_layout_preview");
      assert(isDeepStrictEqual(result,{...layoutPreviewTarget,preview:true,pendingChange})&&
        isDeepStrictEqual(await formOptionMetadata(),before),"native_form_layout_preview_changed_state");
    };
    await layoutPreview(true);
    const createdFormLayout = resultJson(await callTool(bridgeBaseUrl, "grist_change_ui", {
      action: "update_form_layout", documentId, pageId, widgetId: formSection.id,
      layout: semanticFormLayout
    }), "native_form_layout_write") as { changed: boolean; persistedLayoutVerified: boolean };
    assert(createdFormLayout.changed && createdFormLayout.persistedLayoutVerified,
      "native_form_layout_write_not_verified");
    await callToolExpectError(bridgeBaseUrl, "grist_change_ui", {
      action: "update_form_layout", documentId, pageId, widgetId: formSection.id,
      layout: { ...semanticFormLayout, successText: "tel: 0155550000" }
    });
    const persistedLayoutSections = await gristApi(gristBaseUrl, apiKey,
      `${docPath}/tables/_grist_Views_section/records?hidden=true`) as MetaRecords;
    const persistedFormLayout = JSON.parse(String(persistedLayoutSections.records.find(
      row => row.id === formSection.id)?.fields.layoutSpec)) as {
      children: Array<{ text?: string; children?: Array<{ leaf?: number }> }>;
      submitText?: string;
      successText?: string;
      anotherResponse?: boolean;
    };
    assert(persistedFormLayout.children[0]?.text === "Informations\u202f: stage synthétique" &&
      persistedFormLayout.children[1]?.children?.[0]?.leaf === formField.id &&
      persistedFormLayout.submitText === "Envoyer" && persistedFormLayout.successText === "Thank you" &&
      persistedFormLayout.anotherResponse === false,
      "native_form_layout_stable_field_reference_mismatch");
    const repeatedLayout = resultJson(await callTool(bridgeBaseUrl, "grist_change_ui", {
      action: "update_form_layout", documentId, pageId, widgetId: formSection.id,
      layout: semanticFormLayout
    }), "native_form_layout_noop") as { changed: boolean };
    assert(repeatedLayout.changed === false, "native_form_layout_repeat_wrote");
    await layoutPreview(false);
    const formPreviewAfterWrite = await gristApi(gristBaseUrl, apiKey,
      `${docPath}/forms/${formSection.id}`) as { formFieldsById: Record<number, { colId: string }> };
    assert(formPreviewAfterWrite.formFieldsById[formField.id]?.colId === "Name",
      "native_form_layout_broke_form_field");
    
    // #295: change the Form's own field overrides without changing column defaults.
    const formFieldPreviewTarget={documentId,pageId,widgetId:formSection.id,columnId:"Name"};
    const fieldGuardIntent={action:"update_form_field_options",...formFieldPreviewTarget,
      update:{question:"Participant name"},expected:{question:"Preferred name"}};
    const formFieldGuardBefore=await formOptionMetadata();
    await callToolExpectError(bridgeBaseUrl,"grist_change_ui",{...fieldGuardIntent,expected:{question:null}});
    await callToolExpectError(bridgeBaseUrl,"grist_change_ui",{...fieldGuardIntent,expected:{question:null},preview:true});
    const fieldGuardPreview=resultJson(await callTool(bridgeBaseUrl,"grist_change_ui",{...fieldGuardIntent,preview:true}),"native_form_field_guard_preview");
    assert(isDeepStrictEqual(fieldGuardPreview,{...formFieldPreviewTarget,preview:true,pendingChange:true})&&
      isDeepStrictEqual(await formOptionMetadata(),formFieldGuardBefore),"native_form_field_guard_changed_state");
    const fieldGuardApplied=resultJson(await callTool(bridgeBaseUrl,"grist_change_ui",fieldGuardIntent),"native_form_field_guard_applied");
    assert(fieldGuardApplied.changed===true&&fieldGuardApplied.persistedOptionsVerified===true,"native_form_field_guard_not_verified");
    const fieldGuardAfter=await formOptionMetadata();
    const fieldGuardReplay=resultJson(await callTool(bridgeBaseUrl,"grist_change_ui",{...fieldGuardIntent,preview:true}),"native_form_field_guard_replay");
    assert(isDeepStrictEqual(fieldGuardReplay,{...formFieldPreviewTarget,preview:true,pendingChange:false})&&
      isDeepStrictEqual(await formOptionMetadata(),fieldGuardAfter),"native_form_field_guard_replayed");
    const formFieldPreview=async(pendingChange:boolean)=>{
      const before=await formOptionMetadata();
      const observed=resultJson(await callTool(bridgeBaseUrl,"grist_change_ui",{
        action:"update_form_field_options",...formFieldPreviewTarget,preview:true,
        update:{question:"Participant name",required:true,acceptFromUrl:false}
      }),"native_form_field_options_preview");
      assert(isDeepStrictEqual(observed,{...formFieldPreviewTarget,preview:true,pendingChange})&&
        isDeepStrictEqual(await formOptionMetadata(),before),"native_form_field_preview_changed_state");
    };
    await formFieldPreview(true);
    const formFieldChange = resultJson(await callTool(bridgeBaseUrl, "grist_change_ui", {
      action: "update_form_field_options", documentId, pageId,
      widgetId: formSection.id, columnId: "Name",
      update: { question: "Participant name", required: true, acceptFromUrl: false }
    }), "native_form_field_options_write") as {
      changed: boolean; persistedOptionsVerified: boolean
    };
    assert(formFieldChange.changed && formFieldChange.persistedOptionsVerified,
      "native_form_field_options_write_not_verified");
    const nativeFieldOverrides = await gristApi(gristBaseUrl, apiKey,
      `${docPath}/tables/_grist_Views_section_field/records?hidden=true`) as MetaRecords;
    const persistedFieldOptions = JSON.parse(String(nativeFieldOverrides.records.find(
      row => row.id === formField.id)?.fields.widgetOptions)) as Record<string, unknown>;
    assert(persistedFieldOptions.question === "Participant name" &&
      persistedFieldOptions.formRequired === true &&
      persistedFieldOptions.formAcceptFromUrl === false,
      "native_form_field_options_persistence_failed");
    const repeatFieldChange = resultJson(await callTool(bridgeBaseUrl, "grist_change_ui", {
      action: "update_form_field_options", documentId, pageId,
      widgetId: formSection.id, columnId: "Name",
      update: { question: "Participant name", required: true, acceptFromUrl: false }
    }), "native_form_field_options_noop") as { changed: boolean };
    assert(repeatFieldChange.changed === false, "native_form_field_options_repeat_wrote");
    await formFieldPreview(false);
    const nativeFormPreviewAfterFieldUpdate = await gristApi(gristBaseUrl, apiKey,
      `${docPath}/forms/${formSection.id}`) as {
      formFieldsById: Record<number, { colId: string; question: string }>
    };
    assert(nativeFormPreviewAfterFieldUpdate.formFieldsById[formField.id]?.question === "Participant name",
      "native_form_field_override_not_rendered_in_preview");

    // #295: construct a real native conditional-format rule from an existing column.
    // Use the same formula capability as Grist columns, never ACL formulas.
    await callToolExpectError(bridgeBaseUrl, "grist_change_structure", {
      action: "style_rules", documentId, tableId: TABLE_ID, columnId: "Name",
      conditionFormula: "$Qty > 10", style: { fillColor: "red" }
    });
    const readStylePreviewMetadata=()=>Promise.all(["_grist_Tables_column","_grist_Views_section","_grist_Views_section_field"]
      .map(table=>gristApi(gristBaseUrl,apiKey,`${docPath}/tables/${table}/records?hidden=true`)));
    const verifyStylePreview=async(target:Record<string,unknown>,patch:Record<string,unknown>,source:string,pendingChange:boolean)=>{
      const before=await readStylePreviewMetadata();
      const preview=resultJson(await callTool(bridgeBaseUrl,"grist_change_structure",{
        action:"patch_style_rules",documentId,tableId:TABLE_ID,...target,patch,preview:true
      }),"native_style_patch_preview");
      assert(isDeepStrictEqual(preview,{documentId,tableId:TABLE_ID,...target,source,preview:true,pendingChange})&&
        isDeepStrictEqual(await readStylePreviewMetadata(),before),"native_style_patch_preview_changed_state");
    };
    const qualifyGuardedStyle=async(target:Record<string,unknown>,source:string,conditionFormula:string,
      expected:Record<string,unknown>,style:Record<string,unknown>,conflicting:Record<string,unknown>)=>{
      const intent={action:"patch_style_rules",documentId,tableId:TABLE_ID,...target,
        patch:{kind:"update",conditionFormula,style},expected};
      const before=await readStylePreviewMetadata();
      for(const preview of [false,true]){
        await callToolExpectError(bridgeBaseUrl,"grist_change_structure",{...intent,expected:conflicting,...(preview?{preview:true}:{})});
        assert(isDeepStrictEqual(await readStylePreviewMetadata(),before),"native_style_guard_conflict_changed_state");
      }
      const pending=resultJson(await callTool(bridgeBaseUrl,"grist_change_structure",{...intent,preview:true}),"native_style_guard_preview");
      assert(isDeepStrictEqual(pending,{documentId,tableId:TABLE_ID,...target,source,preview:true,pendingChange:true})&&
        isDeepStrictEqual(await readStylePreviewMetadata(),before),"native_style_guard_preview_changed_state");
      const written=resultJson(await callTool(bridgeBaseUrl,"grist_change_structure",intent),"native_style_guard_write");
      assert(written.changed===true&&written.persistedStyleVerified===true,"native_style_guard_write_unverified");
      const after=await readStylePreviewMetadata();
      const replay=resultJson(await callTool(bridgeBaseUrl,"grist_change_structure",intent),"native_style_guard_replay");
      assert(replay.changed===false&&isDeepStrictEqual(await readStylePreviewMetadata(),after),"native_style_guard_replay_changed_state");
      await callTool(bridgeBaseUrl,"grist_change_structure",{...intent,patch:{...intent.patch,style:expected},expected:style});
      assert(isDeepStrictEqual(await readStylePreviewMetadata(),before),"native_style_guard_restore_changed_state");
    };
    await verifyStylePreview({columnId:"Name"},{kind:"append",conditionFormula:"$Qty > 10",style:{fillColor:"#112233",fontBold:true}},"column",true);
    const styleCreated = resultJson(await callTool(bridgeBaseUrl, "grist_change_structure", {
      action: "style_rules", documentId, tableId: TABLE_ID, columnId: "Name",
      conditionFormula: "$Qty > 10", style: { fillColor: "#112233", fontBold: true }
    }), "native_style_rule_create") as {changed:boolean;persistedStyleVerified:boolean};
    assert(styleCreated.changed && styleCreated.persistedStyleVerified,
      "native_style_rule_create_not_verified");
    const rereadStyleColumns = await gristApi(gristBaseUrl, apiKey,
      `${docPath}/tables/_grist_Tables_column/records?hidden=true`) as MetaRecords;
    const styledColumn = rereadStyleColumns.records.find(row => row.id === column.id);
    const nativeStyleRules = styledColumn?.fields.rules;
    assert(Array.isArray(nativeStyleRules) && nativeStyleRules[0] === "L" &&
      nativeStyleRules.length === 2, "native_conditional_style_rule_not_persisted");
    const helper = rereadStyleColumns.records.find(row => row.id === nativeStyleRules[1]);
    assert(helper?.fields.formula === "$Qty > 10", "native_style_formula_not_persisted");
    const nativeStyleOptions = styledColumn?.fields.widgetOptions;
    assert(typeof nativeStyleOptions === "string" &&
      JSON.parse(nativeStyleOptions).rulesOptions?.[0]?.fillColor === "#112233" &&
      JSON.parse(nativeStyleOptions).rulesOptions?.[0]?.fontBold === true,
      "native_conditional_style_options_missing");
    await qualifyGuardedStyle({columnId:"Name"},"column","$Qty > 10",
      {fontBold:true,fillColor:"#112233"},{fontBold:false,fillColor:"#445566"},{fontBold:true,fillColor:"#000000"});
    const styleIncoming=resultJson(await callTool(bridgeBaseUrl,"grist_inspect",{
      action:"column_dependencies",documentId,tableId:TABLE_ID,columnId:"Qty"
    }),"native_incoming_common_style") as {columnStyleLexical:{basis:string;references:unknown[];completeNativeDependencies:boolean}};
    assert(styleIncoming.columnStyleLexical.basis==="advisory_lexical"&&
      styleIncoming.columnStyleLexical.completeNativeDependencies===false&&
      styleIncoming.columnStyleLexical.references.some(ref=>isDeepStrictEqual(ref,{
        tableId:TABLE_ID,columnId:"Name",ruleIndex:0,role:"same_table"
      }))&&!JSON.stringify(styleIncoming.columnStyleLexical).includes("$Qty"),
      "native_incoming_common_style_wrong");
    const styleRepeated = resultJson(await callTool(bridgeBaseUrl, "grist_change_structure", {
      action: "style_rules", documentId, tableId: TABLE_ID, columnId: "Name",
      conditionFormula: "$Qty > 10", style: { fillColor: "#112233" }
    }), "native_style_rule_noop") as {changed:boolean};
    assert(styleRepeated.changed === false, "native_style_rule_idempotence_failed");
    const styleModified = resultJson(await callTool(bridgeBaseUrl, "grist_change_structure", {
      action: "style_rules", documentId, tableId: TABLE_ID, columnId: "Name",
      conditionFormula: "$Qty >= 10", style: { fillColor: "#112233", textColor: "#FFFFFF" }
    }), "native_style_rule_modify") as {changed:boolean};
    assert(styleModified.changed, "native_style_rule_change_not_persisted");
    const styleAppended = resultJson(await callTool(bridgeBaseUrl, "grist_change_structure", {
      action: "append_style_rule", documentId, tableId: TABLE_ID, columnId: "Name",
      conditionFormula: "$Qty < 0", style: { fillColor: "#ABCDEF" }
    }), "native_style_rule_append") as {changed:boolean;persistedStyleVerified:boolean;styleRuleCount:number};
    assert(styleAppended.changed && styleAppended.persistedStyleVerified &&
      styleAppended.styleRuleCount === 2, "native_style_append_not_verified");
    const twoRuleColumns = await gristApi(gristBaseUrl, apiKey,
      `${docPath}/tables/_grist_Tables_column/records?hidden=true`) as MetaRecords;
    const twoRuleOwner = twoRuleColumns.records.find(row => row.id === column.id);
    const twoRuleRefs = twoRuleOwner?.fields.rules;
    assert(Array.isArray(twoRuleRefs) && twoRuleRefs[0] === "L" &&
      twoRuleRefs.length === 3 && twoRuleRefs[1] === nativeStyleRules[1],
      "native_style_append_replaced_prior_helper");
    const appendedHelper = twoRuleColumns.records.find(row => row.id === twoRuleRefs[2]);
    assert(appendedHelper?.fields.formula === "$Qty < 0",
      "native_style_append_formula_missing");
    const newOptions = JSON.parse(twoRuleOwner?.fields.widgetOptions as string);
    assert(newOptions.rulesOptions.length === 2 &&
      newOptions.rulesOptions[0].textColor === "#FFFFFF" &&
      newOptions.rulesOptions[0].fontBold === true &&
      newOptions.rulesOptions[1].fillColor === "#ABCDEF",
      "native_style_append_failed_to_preserve_existing_colors");
    const inspectNativeStyles = async (columnId?: string) => {
      const result = resultJson(await callTool(bridgeBaseUrl, "grist_inspect", {
        action: "style_rules", documentId, tableId: TABLE_ID,
        ...(columnId !== undefined ? {columnId} : {})
      }), "native_style_semantic_inspection");
      assert(result.persistedStyleVerified === true, "native_style_inspection_not_verified");
      return result.rules;
    };
    assert(isDeepStrictEqual(await inspectNativeStyles("Name"), [
      {conditionFormula:"$Qty >= 10",style:newOptions.rulesOptions[0]},
      {conditionFormula:"$Qty < 0",style:newOptions.rulesOptions[1]}
    ]), "native_style_inspection_lost_pair_or_order");
    const fieldPatch = async (patch: Record<string, unknown>, changed = true) => {
      await verifyStylePreview({columnId:"Name",widgetId:formSection.id},patch,"field",changed);
      const result = resultJson(await callTool(bridgeBaseUrl,"grist_change_structure",{
        action:"patch_style_rules",documentId,tableId:TABLE_ID,columnId:"Name",widgetId:formSection.id,patch
      }), "native_field_style_patch");
      assert(result.persistedStyleVerified === true && result.changed === changed,
        "native_field_style_patch_not_verified");
    };
    const firstFieldRule = {kind:"append",conditionFormula:"$Qty < 1",style:{fontItalic:true}};
    await fieldPatch(firstFieldRule);
    await fieldPatch(firstFieldRule, false);
    const fieldStyle = resultJson(await callTool(bridgeBaseUrl, "grist_inspect", {
      action:"style_rules",documentId,tableId:TABLE_ID,columnId:"Name",widgetId:formSection.id,
      includeDependencies:true
    }), "native_field_style_inspection");
    assert(fieldStyle.source === "field" && fieldStyle.persistedStyleVerified === true &&
      Array.isArray(fieldStyle.rules) && fieldStyle.rules.length === 1 &&
      fieldStyle.rules[0]?.conditionFormula === "$Qty < 1" &&
      isDeepStrictEqual(fieldStyle.rules[0]?.style,{fontItalic:true}),
      "native_field_style_inspection_not_verified");
    const fieldStyleIncoming=resultJson(await callTool(bridgeBaseUrl,"grist_inspect",{
      action:"column_dependencies",documentId,tableId:TABLE_ID,columnId:"Qty"
    }),"native_incoming_local_style") as {fieldStyleLexical:{basis:string;references:unknown[];completeNativeDependencies:boolean}};
    assert(fieldStyleIncoming.fieldStyleLexical.basis==="advisory_lexical"&&
      fieldStyleIncoming.fieldStyleLexical.completeNativeDependencies===false&&
      fieldStyleIncoming.fieldStyleLexical.references.some(ref=>isDeepStrictEqual(ref,{
        pageId,widgetId:formSection.id,tableId:TABLE_ID,columnId:"Name",ruleIndex:0,role:"same_table"
      }))&&!JSON.stringify(fieldStyleIncoming.fieldStyleLexical).includes("$Qty"),
      "native_incoming_local_style_wrong");
    await verifyStylePreview({columnId:"Name",widgetId:formSection.id},
      {kind:"update",conditionFormula:"$Qty < 1",style:{fontBold:true}},"field",true);
    const patchedFieldStyle = resultJson(await callTool(bridgeBaseUrl,"grist_change_structure",{
      action:"patch_style_rules",documentId,tableId:TABLE_ID,columnId:"Name",widgetId:formSection.id,
      patch:{kind:"update",conditionFormula:"$Qty < 1",style:{fontBold:true}}
    }),"native_patch_local_style");
    assert(patchedFieldStyle.persistedStyleVerified === true && patchedFieldStyle.changed === true,
      "native_local_style_patch_not_verified");
    const patchedFieldObservation=resultJson(await callTool(bridgeBaseUrl,"grist_inspect",{
      action:"style_rules",documentId,tableId:TABLE_ID,columnId:"Name",widgetId:formSection.id
    }),"native_patched_local_style");
    assert(Array.isArray(patchedFieldObservation.rules) &&
      isDeepStrictEqual(patchedFieldObservation.rules[0]?.style,{fontItalic:true,fontBold:true}),
      "native_local_style_patch_lost_attribute");
    await qualifyGuardedStyle({columnId:"Name",widgetId:formSection.id},"field","$Qty < 1",
      {fontItalic:true,fontBold:true},{fontItalic:false,fontBold:false},{fontItalic:true,fontBold:false});
    // Exercise every differential operation through the public MCP path on the
    // newly supported field owner, including a non-targeted neighbor.
    await fieldPatch({kind:"append",conditionFormula:"$Qty > 5",style:{fontUnderline:true}});
    await fieldPatch({kind:"move_before",conditionFormula:"$Qty > 5",beforeFormula:"$Qty < 1"});
    await fieldPatch({kind:"move_before",conditionFormula:"$Qty > 5",beforeFormula:"$Qty < 1"},false);
    await fieldPatch({kind:"replace_formula",previousFormula:"$Qty > 5",conditionFormula:"$Qty > 7"});
    const reorderedFieldStyle = resultJson(await callTool(bridgeBaseUrl,"grist_inspect",{
      action:"style_rules",documentId,tableId:TABLE_ID,columnId:"Name",widgetId:formSection.id
    }),"native_reordered_field_style");
    assert(reorderedFieldStyle.persistedStyleVerified === true &&
      isDeepStrictEqual(reorderedFieldStyle.rules,[
        {conditionFormula:"$Qty > 7",style:{fontUnderline:true}},
        {conditionFormula:"$Qty < 1",style:{fontItalic:true,fontBold:true}}
      ]), "native_field_style_order_or_neighbor_lost");
    await fieldPatch({kind:"remove",conditionFormula:"$Qty > 7",confirmRemoveRule:true});
    const localFieldOptions = await gristApi(gristBaseUrl,apiKey,
      `${docPath}/tables/_grist_Views_section_field/records?hidden=true`) as MetaRecords;
    const localOptions = JSON.parse(String(localFieldOptions.records.find(row=>row.id===formField.id)?.fields.widgetOptions));
    assert(isDeepStrictEqual(localOptions,{...persistedFieldOptions,rulesOptions:[{fontItalic:true,fontBold:true}]}),
      "native_field_style_changed_unrelated_options");
    // Native calculation oracle: known synthetic input rows, read actual typed helper results.
    const calcFixture=await gristApi(gristBaseUrl,apiKey,`${docPath}/tables/${TABLE_ID}/records`,{
      method:"POST",body:JSON.stringify({records:[{fields:{Name:"GiaStyleCalc0",Qty:0}},
        {fields:{Name:"GiaStyleCalc20",Qty:20}}]})
    }) as {records:Array<{id:number}>};
    const calcIds=calcFixture.records.map(row=>row.id);
    assert(calcIds.length===2,"native_style_calculation_fixture_missing");
    const calc=async(columnId?:string,widgetId?:number)=>{
      const result=resultJson(await callTool(bridgeBaseUrl,"grist_inspect",{
        action:"style_rules",documentId,tableId:TABLE_ID,
        ...(columnId?{columnId}:{}),...(widgetId?{widgetId}:{}),recordIds:calcIds
      }),"native_style_calculation");
      return result.calculation as {status:string;source:string;renderingQualified:boolean;rows:Array<{results:string[]}>};
    };
    const fieldCalc=await calc("Name",formSection.id);
    assert(fieldCalc.status==="observed"&&fieldCalc.source==="field"&&fieldCalc.renderingQualified===false&&
      isDeepStrictEqual(fieldCalc.rows.map(row=>row.results),[["true"],["false"]]),
      "native_field_calculation_not_observed");
    const columnCalc=await calc("Name");
    assert(columnCalc.status==="observed"&&columnCalc.source==="column"&&
      isDeepStrictEqual(columnCalc.rows.map(row=>row.results),[["false","false"],["true","false"]]),
      "native_column_calculation_not_observed");
    const groupedStyleCalc=resultJson(await callTool(bridgeBaseUrl,"grist_inspect",{
      action:"style_rule_set",documentId,tableId:TABLE_ID,
      targets:[{columnId:"Name",widgetId:formSection.id},{columnId:"Name"}],recordIds:calcIds
    }),"native_style_rule_set");
    assert(isDeepStrictEqual((groupedStyleCalc.observations as Array<{calculation:unknown}>).map(o=>o.calculation),
      [fieldCalc,columnCalc]),"native_style_rule_set_calculation_differs");
    await gristApi(gristBaseUrl,apiKey,`${docPath}/tables/${TABLE_ID}/records/delete`,{
      method:"POST",body:JSON.stringify(calcIds)
    });
    // Remove the final rule through Gia and verify that common column styles
    // and unrelated local options survive before restoring the fixture.
    await fieldPatch({kind:"remove",conditionFormula:"$Qty < 1",confirmRemoveRule:true});
    const emptyFieldStyle = resultJson(await callTool(bridgeBaseUrl,"grist_inspect",{
      action:"style_rules",documentId,tableId:TABLE_ID,columnId:"Name",widgetId:formSection.id
    }),"native_empty_field_style");
    assert(emptyFieldStyle.source === "field" && emptyFieldStyle.persistedStyleVerified === true &&
      isDeepStrictEqual(emptyFieldStyle.rules,[]),"native_final_field_style_removal_not_verified");
    assert(isDeepStrictEqual(await inspectNativeStyles("Name"),[
      {conditionFormula:"$Qty >= 10",style:newOptions.rulesOptions[0]},
      {conditionFormula:"$Qty < 0",style:newOptions.rulesOptions[1]}
    ]),"native_local_field_style_changed_common_column");
    const finalFieldOptions = await gristApi(gristBaseUrl,apiKey,
      `${docPath}/tables/_grist_Views_section_field/records?hidden=true`) as MetaRecords;
    const finalLocalOptions = JSON.parse(String(finalFieldOptions.records.find(row=>row.id===formField.id)?.fields.widgetOptions));
    assert(isDeepStrictEqual(finalLocalOptions,{...persistedFieldOptions,rulesOptions:[]}),
      "native_final_field_style_changed_unrelated_options");
    await gristApi(gristBaseUrl,apiKey,`${docPath}/apply`,{
      method:"POST",body:JSON.stringify([
        ["UpdateRecord","_grist_Views_section_field",formField.id,{widgetOptions:JSON.stringify(persistedFieldOptions)}]
      ])
    });
    const repeatedAppend = resultJson(await callTool(bridgeBaseUrl, "grist_change_structure", {
      action: "append_style_rule", documentId, tableId: TABLE_ID, columnId: "Name",
      conditionFormula: "$Qty < 0", style: { fillColor: "#ABCDEF" }
    }), "native_style_append_idempotent") as {changed:boolean};
    assert(!repeatedAppend.changed, "native_style_append_replayed");
    await callToolExpectError(bridgeBaseUrl, "grist_change_structure", {
      action: "append_style_rule", documentId, tableId: TABLE_ID, columnId: "Name",
      conditionFormula: "$Qty < 0", style: { textColor: "#000000" }
    });


    const multiRuleStyleUpdated = resultJson(await callTool(bridgeBaseUrl, "grist_change_structure", {
      action: "style_rules", documentId, tableId: TABLE_ID, columnId: "Name",
      conditionFormula: "$Qty >= 10",
      style: { fillColor: "#445566", textColor: "#FFFFFF" }
    }), "native_multi_style_update") as {
      changed: boolean; persistedStyleVerified: boolean; styleRuleCount: number
    };
    assert(multiRuleStyleUpdated.changed && multiRuleStyleUpdated.persistedStyleVerified &&
      multiRuleStyleUpdated.styleRuleCount === 2, "native_multi_style_update_unverified");
    const updatedMultiRuleColumns = await gristApi(gristBaseUrl, apiKey,
      `${docPath}/tables/_grist_Tables_column/records?hidden=true`) as MetaRecords;
    const updatedMultiRuleOwner = updatedMultiRuleColumns.records.find(row => row.id === column.id);
    const updatedRefs = updatedMultiRuleOwner?.fields.rules;
    assert(Array.isArray(updatedRefs) && updatedRefs.length === 3 &&
      updatedRefs[1] === twoRuleRefs[1] && updatedRefs[2] === twoRuleRefs[2],
      "native_multi_style_update_changed_helper_order");
    const updatedOptions = JSON.parse(updatedMultiRuleOwner?.fields.widgetOptions as string);
    assert(updatedOptions.rulesOptions.length === 2 &&
      updatedOptions.rulesOptions[0].fillColor === "#445566" &&
      updatedOptions.rulesOptions[0].textColor === "#FFFFFF" &&
      updatedOptions.rulesOptions[1].fillColor === "#ABCDEF",
      "native_multi_style_update_changed_other_rule");
    const repeatedStyleUpdate = resultJson(await callTool(bridgeBaseUrl, "grist_change_structure", {
      action: "style_rules", documentId, tableId: TABLE_ID, columnId: "Name",
      conditionFormula: "$Qty >= 10",
      style: { fillColor: "#445566", textColor: "#FFFFFF" }
    }), "native_multi_style_update_repeat") as {changed:boolean};
    assert(!repeatedStyleUpdate.changed, "native_multi_style_update_not_idempotent");
    const toggledBold = resultJson(await callTool(bridgeBaseUrl, "grist_change_structure", {
      action: "style_rules", documentId, tableId: TABLE_ID, columnId: "Name",
      conditionFormula: "$Qty >= 10", style: { fontBold: false }
    }), "native_multi_style_bold_only");
    const afterBold = await gristApi(gristBaseUrl, apiKey,
      `${docPath}/tables/_grist_Tables_column/records?hidden=true`) as MetaRecords;
    const boldOwner = afterBold.records.find(row => row.id === column.id);
    const boldOptions = JSON.parse(boldOwner?.fields.widgetOptions as string);
    assert(toggledBold.changed === true && toggledBold.persistedStyleVerified === true &&
      isDeepStrictEqual(boldOwner?.fields.rules, updatedRefs) &&
      isDeepStrictEqual(boldOptions.rulesOptions, [
        { ...updatedOptions.rulesOptions[0], fontBold: false }, updatedOptions.rulesOptions[1]
      ]), "native_multi_style_bold_changed_untargeted_state");
    await callToolExpectError(bridgeBaseUrl, "grist_change_structure", {
      action: "style_rules", documentId, tableId: TABLE_ID, columnId: "Name",
      conditionFormula: "$Qty === 17", style: {fillColor:"#112233"}
    });

    // Replace one predicate among two native conditional rules without rewriting
    // the owner column's options or changing either helper identity.
    const replacedStyleFormula = resultJson(await callTool(
      bridgeBaseUrl, "grist_change_structure", {
        action: "replace_style_formula", documentId, tableId: TABLE_ID, columnId: "Name",
        previousFormula: "$Qty >= 10", conditionFormula: "$Qty > 20"
      }), "native_style_formula_replacement") as {
        changed: boolean; persistedStyleVerified: boolean; styleRuleCount: number
      };
    assert(replacedStyleFormula.changed && replacedStyleFormula.persistedStyleVerified &&
      replacedStyleFormula.styleRuleCount === 2, "native_style_formula_replacement_not_verified");
    const formulaReplacedColumns = await gristApi(gristBaseUrl, apiKey,
      `${docPath}/tables/_grist_Tables_column/records?hidden=true`) as MetaRecords;
    const replacedOwner = formulaReplacedColumns.records.find(row => row.id === column.id);
    const replacementRefs = replacedOwner?.fields.rules;
    assert(isDeepStrictEqual(replacementRefs, updatedRefs),
      "native_formula_replacement_changed_helper_order");
    assert(replacedOwner?.fields.widgetOptions === boldOwner?.fields.widgetOptions,
      "native_formula_replacement_changed_owner_options");
    assert(formulaReplacedColumns.records.find(row => row.id === updatedRefs[1])?.fields.formula === "$Qty > 20" &&
      formulaReplacedColumns.records.find(row => row.id === updatedRefs[2])?.fields.formula === "$Qty < 0",
      "native_formula_replacement_changed_other_predicate");
    const repeatedFormula = resultJson(await callTool(bridgeBaseUrl, "grist_change_structure", {
      action: "replace_style_formula", documentId, tableId: TABLE_ID, columnId: "Name",
      previousFormula: "$Qty > 20", conditionFormula: "$Qty > 20"
    }), "native_style_formula_noop") as {changed:boolean};
    assert(!repeatedFormula.changed, "native_style_formula_noop_failed");
    await callToolExpectError(bridgeBaseUrl, "grist_change_structure", {
      action: "replace_style_formula", documentId, tableId: TABLE_ID, columnId: "Name",
      previousFormula: "$Qty >= 10", conditionFormula: "$Qty == 0"
    });
    await callToolExpectError(bridgeBaseUrl, "grist_change_structure", {
      action: "replace_style_formula", documentId, tableId: TABLE_ID, columnId: "Name",
      previousFormula: "$Qty > 20", conditionFormula: "$Qty < 0"
    });

    // Reorder the two already qualified column rules while preserving each
    // immutable helper/formula identity, paired colors and unrelated options.
    await callToolExpectError(bridgeBaseUrl,"grist_change_structure",{
      action:"reorder_column_style_rules",documentId,tableId:TABLE_ID,columnId:"Name",
      orderedFormulas:["$Qty < 0","$Qty < 0"]
    });
    await callToolExpectError(bridgeBaseUrl,"grist_change_structure",{
      action:"reorder_column_style_rules",documentId,tableId:TABLE_ID,columnId:"Name",
      orderedFormulas:["$Qty < 0","$Qty == 999"]
    });
    const reorderedColumn = resultJson(await callTool(bridgeBaseUrl,"grist_change_structure",{
      action:"reorder_column_style_rules",documentId,tableId:TABLE_ID,columnId:"Name",
      orderedFormulas:["$Qty < 0","$Qty > 20"]
    }),"native_column_style_reorder") as {changed:boolean;persistedStyleVerified:boolean;styleRuleCount:number};
    assert(reorderedColumn.changed && reorderedColumn.persistedStyleVerified &&
      reorderedColumn.styleRuleCount===2,"native_column_style_reorder_not_verified");
    const columnAfterReorder = await gristApi(gristBaseUrl,apiKey,
      `${docPath}/tables/_grist_Tables_column/records?hidden=true`) as MetaRecords;
    const reorderedOwner = columnAfterReorder.records.find(row=>row.id===column.id);
    assert(isDeepStrictEqual(reorderedOwner?.fields.rules,["L",updatedRefs[2],updatedRefs[1]]),
      "native_column_style_reorder_did_not_change_refs");
    const reorderedColumnOptions = JSON.parse(reorderedOwner?.fields.widgetOptions as string);
    const oldOptionsWithoutRules = {...boldOptions};
    const newOptionsWithoutRules = {...reorderedColumnOptions};
    delete oldOptionsWithoutRules.rulesOptions;
    delete newOptionsWithoutRules.rulesOptions;
    assert(isDeepStrictEqual(oldOptionsWithoutRules,newOptionsWithoutRules) &&
      reorderedColumnOptions.rulesOptions[0].fillColor==="#ABCDEF" &&
      reorderedColumnOptions.rulesOptions[1].fillColor==="#445566" &&
      reorderedColumnOptions.rulesOptions[1].textColor==="#FFFFFF",
      "native_column_style_reorder_broke_color_pairing_or_options");
    assert(columnAfterReorder.records.find(row=>row.id===updatedRefs[1])?.fields.formula==="$Qty > 20" &&
      columnAfterReorder.records.find(row=>row.id===updatedRefs[2])?.fields.formula==="$Qty < 0",
      "native_column_style_reorder_mutated_helper_formulas");
    assert(isDeepStrictEqual(await inspectNativeStyles("Name"), [
      {conditionFormula:"$Qty < 0",style:reorderedColumnOptions.rulesOptions[0]},
      {conditionFormula:"$Qty > 20",style:reorderedColumnOptions.rulesOptions[1]}
    ]), "native_style_inspection_after_reorder_mismatch");
    const repeatedColumn = resultJson(await callTool(bridgeBaseUrl,"grist_change_structure",{
      action:"reorder_column_style_rules",documentId,tableId:TABLE_ID,columnId:"Name",
      orderedFormulas:["$Qty < 0","$Qty > 20"]
    }),"native_column_style_reorder_noop") as {changed:boolean};
    assert(repeatedColumn.changed===false,"native_column_style_reorder_noop_wrote");
    const restoredColumn = resultJson(await callTool(bridgeBaseUrl,"grist_change_structure",{
      action:"reorder_column_style_rules",documentId,tableId:TABLE_ID,columnId:"Name",
      orderedFormulas:["$Qty > 20","$Qty < 0"]
    }),"native_column_style_reorder_restore") as {changed:boolean};
    assert(restoredColumn.changed,"native_column_style_reorder_restore_failed");
    const restoredColumnRows = await gristApi(gristBaseUrl,apiKey,
      `${docPath}/tables/_grist_Tables_column/records?hidden=true`) as MetaRecords;
    const restoredColumnOwner = restoredColumnRows.records.find(row=>row.id===column.id);
    assert(isDeepStrictEqual(restoredColumnOwner?.fields.rules,updatedRefs) &&
      isDeepStrictEqual(JSON.parse(restoredColumnOwner?.fields.widgetOptions as string),boldOptions),
      "native_column_style_reorder_restore_mismatch");

    // Remove exactly one existing column conditional rule via the bounded
    // Grist RemoveColumn helper action and preserve all surviving state.
    await callToolExpectError(bridgeBaseUrl, "grist_change_structure", {
      action: "remove_column_style_rule", documentId, tableId: TABLE_ID,
      columnId: "Name", conditionFormula: "$Qty == 999", confirmRemoveRule: true
    });
    const removed = resultJson(await callTool(bridgeBaseUrl, "grist_change_structure", {
      action: "remove_column_style_rule", documentId, tableId: TABLE_ID,
      columnId: "Name", conditionFormula: "$Qty < 0", confirmRemoveRule: true
    }), "native_column_style_remove") as {
      changed: boolean; persistedStyleVerified: boolean; remainingStyleRuleCount: number
    };
    assert(removed.changed && removed.persistedStyleVerified &&
      removed.remainingStyleRuleCount === 1, "native_column_style_remove_unverified");
    const columnsAfterRemove = await gristApi(gristBaseUrl, apiKey,
      docPath + "/tables/_grist_Tables_column/records?hidden=true") as MetaRecords;
    const remainingOwner = columnsAfterRemove.records.find(row => row.id === column.id);
    const remainingOptions = JSON.parse(remainingOwner?.fields.widgetOptions as string);
    assert(isDeepStrictEqual(remainingOwner?.fields.rules, ["L", updatedRefs[1]]) &&
      remainingOptions.rulesOptions.length === 1 &&
      remainingOptions.rulesOptions[0].fillColor === "#445566" &&
      remainingOptions.rulesOptions[0].textColor === "#FFFFFF" &&
      !columnsAfterRemove.records.some(row => row.id === updatedRefs[2]),
      "native_column_style_remove_broke_survivor_or_left_helper");
    assert(isDeepStrictEqual(await inspectNativeStyles("Name"), [
      {conditionFormula:"$Qty > 20",style:remainingOptions.rulesOptions[0]}
    ]), "native_style_inspection_after_remove_mismatch");
    const originalOtherOptions = { ...boldOptions };
    delete originalOtherOptions.rulesOptions;
    delete remainingOptions.rulesOptions;
    assert(isDeepStrictEqual(originalOtherOptions, remainingOptions),
      "native_column_style_remove_broke_unrelated_options");

    // Native raw-row style: AddEmptyRule(tableId, null, null) must attach to
    // _grist_Tables.rawViewSectionRef, not to any visible grid or column.
    await callToolExpectError(bridgeBaseUrl, "grist_change_structure", {
      action: "append_row_style_rule", documentId, tableId: TABLE_ID,
      conditionFormula: "$Qty > 10", style: { fillColor: "not-a-color" }
    });
    const rowAdded = resultJson(await callTool(bridgeBaseUrl, "grist_change_structure", {
      action: "append_row_style_rule", documentId, tableId: TABLE_ID,
      conditionFormula: "$Qty > 10", style: { fillColor: "#ABCDEF", fontBold: true }
    }), "native_row_style_create") as {
      changed:boolean;persistedStyleVerified:boolean;styleRuleCount:number
    };
    assert(rowAdded.changed && rowAdded.persistedStyleVerified &&
      rowAdded.styleRuleCount === 1, "native_row_style_create_unverified");
    await qualifyGuardedStyle({},"raw_row","$Qty > 10",
      {fontBold:true,fillColor:"#ABCDEF"},{fontBold:false,fillColor:"#123456"},{fontBold:true,fillColor:"#000000"});
    const rawIncoming=resultJson(await callTool(bridgeBaseUrl,"grist_inspect",{
      action:"column_dependencies",documentId,tableId:TABLE_ID,columnId:"Qty"
    }),"native_incoming_raw_style") as {rawRowStyleLexical:{basis:string;references:unknown[];completeNativeDependencies:boolean}};
    assert(rawIncoming.rawRowStyleLexical.basis==="advisory_lexical"&&
      rawIncoming.rawRowStyleLexical.completeNativeDependencies===false&&
      rawIncoming.rawRowStyleLexical.references.some(ref=>isDeepStrictEqual(ref,{
        tableId:TABLE_ID,ruleIndex:0,role:"same_table"
      }))&&!JSON.stringify(rawIncoming.rawRowStyleLexical).includes("$Qty"),
      "native_incoming_raw_style_wrong");
    const [rowTables,rowSections,rowColumns] = await Promise.all(
      ["_grist_Tables","_grist_Views_section","_grist_Tables_column"].map(
        async table => await gristApi(gristBaseUrl, apiKey,
          `${docPath}/tables/${table}/records?hidden=true`) as MetaRecords
      )
    );
    assert(rowTables && rowSections && rowColumns,
      "native_row_style_metadata_snapshots_missing");
    const rowTable = rowTables.records.find(row => row.fields.tableId === TABLE_ID);
    const rawSectionRef = rowTable?.fields.rawViewSectionRef;
    assert(typeof rawSectionRef === "number" && rawSectionRef > 0,
      "native_row_style_raw_section_missing");
    const rowOwner = rowSections.records.find(row => row.id === rawSectionRef);
    assert(rowOwner?.fields.tableRef === rowTable?.id, "native_row_style_owner_mismatch");
    const rowRefs = rowOwner?.fields.rules;
    assert(Array.isArray(rowRefs) && rowRefs[0] === "L" && rowRefs.length === 2,
      "native_row_style_rule_not_linked");
    const rowHelper = rowColumns.records.find(row => row.id === rowRefs[1]);
    assert(rowHelper?.fields.colId === "gristHelper_RowConditionalRule" &&
      rowHelper.fields.formula === "$Qty > 10", "native_row_style_helper_invalid");
    const rowOptions = JSON.parse(String(rowOwner?.fields.options)) as {
      rulesOptions?: Array<{fillColor?:string; fontBold?:boolean}>
    };
    assert(rowOptions.rulesOptions?.[0]?.fillColor === "#ABCDEF" && rowOptions.rulesOptions[0].fontBold === true,
      "native_row_style_colors_missing");
    const rowCalcFixture=await gristApi(gristBaseUrl,apiKey,`${docPath}/tables/${TABLE_ID}/records`,{
      method:"POST",body:JSON.stringify({records:[{fields:{Name:"GiaRowCalc0",Qty:0}},
        {fields:{Name:"GiaRowCalc20",Qty:20}}]})
    }) as {records:Array<{id:number}>};
    const rowCalcIds=rowCalcFixture.records.map(row=>row.id);
    const rowCalc=resultJson(await callTool(bridgeBaseUrl,"grist_inspect",{
      action:"style_rules",documentId,tableId:TABLE_ID,recordIds:rowCalcIds
    }),"native_row_style_calculation").calculation as {status:string;source:string;renderingQualified:boolean;rows:Array<{results:string[]}>};
    assert(rowCalc.status==="observed"&&rowCalc.source==="raw_row"&&rowCalc.renderingQualified===false&&
      isDeepStrictEqual(rowCalc.rows.map(row=>row.results),[["false"],["true"]]),"native_row_calculation_not_observed");
    const columnRowControl=resultJson(await callTool(bridgeBaseUrl,"grist_inspect",{
      action:"style_rules",documentId,tableId:TABLE_ID,columnId:"Name",recordIds:rowCalcIds
    }),"native_style_row_set_control");
    const groupedRowCalc=resultJson(await callTool(bridgeBaseUrl,"grist_inspect",{
      action:"style_rule_set",documentId,tableId:TABLE_ID,targets:[{}, {columnId:"Name"}],recordIds:rowCalcIds
    }),"native_style_row_set");
    assert(isDeepStrictEqual((groupedRowCalc.observations as Array<{calculation:unknown}>).map(o=>o.calculation),
      [rowCalc,columnRowControl.calculation]),"native_style_row_set_calculation_differs");
    await gristApi(gristBaseUrl,apiKey,`${docPath}/tables/${TABLE_ID}/records/delete`,{
      method:"POST",body:JSON.stringify(rowCalcIds)
    });
    const rowRepeat = resultJson(await callTool(bridgeBaseUrl, "grist_change_structure", {
      action: "append_row_style_rule", documentId, tableId: TABLE_ID,
      conditionFormula: "$Qty > 10", style: { fillColor: "#ABCDEF", fontBold: true }
    }), "native_row_style_noop") as {changed:boolean};
    assert(!rowRepeat.changed, "native_row_style_repeat_replayed");
    await callToolExpectError(bridgeBaseUrl, "grist_change_structure", {
      action: "append_row_style_rule", documentId, tableId: TABLE_ID,
      conditionFormula: "$Qty > 10", style: { fillColor: "#445566" }
    });


    // Changing one verified raw-row style must retain the native formula helper.
    await verifyStylePreview({},{kind:"update",conditionFormula:"$Qty > 10",style:{fillColor:"#556677"}},"raw_row",true);
    const changedRowStyle = resultJson(await callTool(bridgeBaseUrl,
      "grist_change_structure", {
        action: "update_row_style_rule", documentId, tableId: TABLE_ID,
        conditionFormula: "$Qty > 10", style: { fillColor: "#556677" }
      }), "native_row_style_color_update") as {
        changed: boolean; persistedStyleVerified: boolean; styleRuleCount: number
      };
    assert(changedRowStyle.changed && changedRowStyle.persistedStyleVerified &&
      changedRowStyle.styleRuleCount === 1, "native_row_style_color_update_unverified");
    const sectionAfterColor = await gristApi(gristBaseUrl, apiKey,
      `${docPath}/tables/_grist_Views_section/records?hidden=true`) as MetaRecords;
    const ownerAfterColor = sectionAfterColor.records.find(row => row.id === rawSectionRef);
    assert(isDeepStrictEqual(ownerAfterColor?.fields.rules, rowRefs),
      "native_row_style_color_update_changed_helper_refs");
    const optionsAfterColor = JSON.parse(String(ownerAfterColor?.fields.options)) as {
      rulesOptions?: Array<{fillColor?:string; fontBold?:boolean}>
    };
    assert(optionsAfterColor.rulesOptions?.[0]?.fillColor === "#556677" &&
      optionsAfterColor.rulesOptions[0].fontBold === true,
      "native_row_style_color_update_did_not_persist");
    const rowNoop = resultJson(await callTool(bridgeBaseUrl,
      "grist_change_structure", {
        action: "update_row_style_rule", documentId, tableId: TABLE_ID,
        conditionFormula: "$Qty > 10", style: { fillColor: "#556677" }
      }), "native_row_style_color_noop") as {changed:boolean};
    assert(rowNoop.changed === false, "native_row_style_color_repeat_wrote");
    await callToolExpectError(bridgeBaseUrl, "grist_change_structure", {
      action: "update_row_style_rule", documentId, tableId: TABLE_ID,
      conditionFormula: "$Qty == 0", style: {fillColor:"#556677"}
    });


    // Replace only the verified raw-row formula helper, never its native
    // _grist_Views_section rules or any conditional-style colors/options.
    const formulaChanged = resultJson(await callTool(bridgeBaseUrl,
      "grist_change_structure", {
        action: "replace_row_style_formula", documentId, tableId: TABLE_ID,
        previousFormula: "$Qty > 10", conditionFormula: "$Qty > 11"
      }), "native_row_style_formula_replace") as {
        changed:boolean;persistedStyleVerified:boolean;styleRuleCount:number
      };
    assert(formulaChanged.changed && formulaChanged.persistedStyleVerified &&
      formulaChanged.styleRuleCount === 1, "native_row_formula_unverified");
    const [rowAfterFormula,columnsAfterRowFormula] = await Promise.all([
      gristApi(gristBaseUrl, apiKey,
        `${docPath}/tables/_grist_Views_section/records?hidden=true`) as Promise<MetaRecords>,
      gristApi(gristBaseUrl, apiKey,
        `${docPath}/tables/_grist_Tables_column/records?hidden=true`) as Promise<MetaRecords>
    ]);
    const rawAfterFormula = rowAfterFormula.records.find(row => row.id === rawSectionRef);
    assert(isDeepStrictEqual(rawAfterFormula?.fields.rules, rowRefs),
      "native_row_formula_changed_rule_refs");
    assert(isDeepStrictEqual(JSON.parse(String(rawAfterFormula?.fields.options)),optionsAfterColor),
      "native_row_formula_changed_style_options");
    assert(columnsAfterRowFormula.records.find(row => row.id === rowRefs[1])?.fields.formula ===
      "$Qty > 11", "native_row_formula_did_not_persist");
    const formulaNoop = resultJson(await callTool(bridgeBaseUrl,
      "grist_change_structure", {
        action: "replace_row_style_formula", documentId, tableId: TABLE_ID,
        previousFormula: "$Qty > 11", conditionFormula: "$Qty > 11"
      }), "native_row_style_formula_noop") as {changed:boolean};
    assert(!formulaNoop.changed,"native_row_formula_noop_failed");
    await callToolExpectError(bridgeBaseUrl, "grist_change_structure", {
      action: "replace_row_style_formula", documentId, tableId: TABLE_ID,
      previousFormula: "$Qty > 10", conditionFormula: "$Qty > 12"
    });


    // A two-rule native reorder must move each formula with its own colors,
    // not merely reorder the display list or overwrite helper formula bodies.
    const secondRow = resultJson(await callTool(bridgeBaseUrl,"grist_change_structure", {
      action:"append_row_style_rule",documentId,tableId:TABLE_ID,
      conditionFormula:"$Qty < 0",style:{textColor:"#112233"}
    }),"native_row_style_second_rule") as {changed:boolean;styleRuleCount:number};
    assert(secondRow.changed && secondRow.styleRuleCount===2,"native_row_style_second_rule_missing");
    await callToolExpectError(bridgeBaseUrl,"grist_change_structure",{
      action:"reorder_row_style_rules",documentId,tableId:TABLE_ID,
      orderedFormulas:["$Qty < 0","$Qty < 0"]
    });
    await callToolExpectError(bridgeBaseUrl,"grist_change_structure",{
      action:"reorder_row_style_rules",documentId,tableId:TABLE_ID,
      orderedFormulas:["$Qty < 0","$Qty == 3"]
    });
    const priorRowSections = await gristApi(gristBaseUrl,apiKey,
      `${docPath}/tables/_grist_Views_section/records?hidden=true`) as MetaRecords;
    const originalRow = priorRowSections.records.find(row=>row.id===rawSectionRef);
    assert(Array.isArray(originalRow?.fields.rules) &&
      originalRow.fields.rules.length===3,"native_row_style_pair_not_present");
    const originalRefs = originalRow.fields.rules as number[]; // first item is the native L tag
    const originalOptions = JSON.parse(String(originalRow.fields.options)) as {
      rulesOptions:Array<Record<string,string>>
    };
    const helperSnapshotBefore = await gristApi(gristBaseUrl,apiKey,
      `${docPath}/tables/_grist_Tables_column/records?hidden=true`) as MetaRecords;
    const reversedRow = resultJson(await callTool(bridgeBaseUrl,"grist_change_structure",{
      action:"reorder_row_style_rules",documentId,tableId:TABLE_ID,
      orderedFormulas:["$Qty < 0","$Qty > 11"]
    }),"native_row_style_reorder") as {changed:boolean;persistedStyleVerified:boolean;styleRuleCount:number};
    assert(reversedRow.changed && reversedRow.persistedStyleVerified &&
      reversedRow.styleRuleCount===2,"native_row_style_reorder_unverified");
    const afterReorderSections = await gristApi(gristBaseUrl,apiKey,
      `${docPath}/tables/_grist_Views_section/records?hidden=true`) as MetaRecords;
    const reorderedRow = afterReorderSections.records.find(row=>row.id===rawSectionRef);
    assert(isDeepStrictEqual(reorderedRow?.fields.rules,["L",originalRefs[2],originalRefs[1]]),
      "native_row_style_reorder_did_not_reorder_refs");
    const reorderedOptions = JSON.parse(String(reorderedRow?.fields.options));
    assert(isDeepStrictEqual(reorderedOptions.rulesOptions,originalOptions.rulesOptions.slice().reverse()),
      "native_row_style_reorder_did_not_pair_colors");
    assert(isDeepStrictEqual(await inspectNativeStyles(), [
      {conditionFormula:"$Qty < 0",style:reorderedOptions.rulesOptions[0]},
      {conditionFormula:"$Qty > 11",style:reorderedOptions.rulesOptions[1]}
    ]), "native_raw_row_style_inspection_after_reorder_mismatch");
    const helperSnapshotAfter = await gristApi(gristBaseUrl,apiKey,
      `${docPath}/tables/_grist_Tables_column/records?hidden=true`) as MetaRecords;
    for (const ref of originalRefs.slice(1)) {
      assert(isDeepStrictEqual(
        helperSnapshotAfter.records.find(row=>row.id===ref),
        helperSnapshotBefore.records.find(row=>row.id===ref)),
        "native_row_style_reorder_modified_existing_formula_helper");
    }
    const repeatReorder = resultJson(await callTool(bridgeBaseUrl,"grist_change_structure",{
      action:"reorder_row_style_rules",documentId,tableId:TABLE_ID,
      orderedFormulas:["$Qty < 0","$Qty > 11"]
    }),"native_row_style_reorder_repeat") as {changed:boolean};
    assert(!repeatReorder.changed,"native_row_style_reorder_repeat_wrote");
    const restoredRow = resultJson(await callTool(bridgeBaseUrl,"grist_change_structure",{
      action:"reorder_row_style_rules",documentId,tableId:TABLE_ID,
      orderedFormulas:["$Qty > 11","$Qty < 0"]
    }),"native_row_style_reorder_restore") as {changed:boolean;persistedStyleVerified:boolean};
    assert(restoredRow.changed && restoredRow.persistedStyleVerified,
      "native_row_style_reorder_restore_unverified");

    // Native raw-row conditional helper removal: exact owner, stable surviving
    // color/formula pair, absent helper and preserved unrelated section options.
    await callToolExpectError(bridgeBaseUrl, "grist_change_structure", {
      action: "remove_row_style_rule", documentId, tableId: TABLE_ID,
      conditionFormula: "$Qty < 0"
    });
    await callToolExpectError(bridgeBaseUrl, "grist_change_structure", {
      action: "remove_row_style_rule", documentId, tableId: TABLE_ID,
      conditionFormula: "$Qty == 999", confirmRemoveRule: true
    });
    const removedRowStyle = resultJson(await callTool(bridgeBaseUrl, "grist_change_structure", {
      action: "remove_row_style_rule", documentId, tableId: TABLE_ID,
      conditionFormula: "$Qty < 0", confirmRemoveRule: true
    }), "native_row_style_remove") as {
      changed: boolean; persistedStyleVerified: boolean; remainingStyleRuleCount: number
    };
    assert(removedRowStyle.changed && removedRowStyle.persistedStyleVerified &&
      removedRowStyle.remainingStyleRuleCount === 1,
      "native_row_style_remove_unverified");
    const [removedRowSections, removedRowColumns] = await Promise.all([
      gristApi(gristBaseUrl, apiKey,
        `${docPath}/tables/_grist_Views_section/records?hidden=true`) as Promise<MetaRecords>,
      gristApi(gristBaseUrl, apiKey,
        `${docPath}/tables/_grist_Tables_column/records?hidden=true`) as Promise<MetaRecords>
    ]);
    const sectionAfterRemove = removedRowSections.records.find(row => row.id === rawSectionRef);
    const rowOptionsAfterRemove = JSON.parse(String(sectionAfterRemove?.fields.options));
    assert(isDeepStrictEqual(sectionAfterRemove?.fields.rules, ["L", originalRefs[1]]) &&
      isDeepStrictEqual(rowOptionsAfterRemove.rulesOptions, [originalOptions.rulesOptions[0]]) &&
      removedRowColumns.records.some(row => row.id === originalRefs[1]) &&
      !removedRowColumns.records.some(row => row.id === originalRefs[2]),
      "native_row_style_remove_lost_survivor_or_left_helper");
    assert(isDeepStrictEqual(
      Object.fromEntries(Object.entries(rowOptionsAfterRemove).filter(([key]) => key !== "rulesOptions")),
      Object.fromEntries(Object.entries(originalOptions).filter(([key]) => key !== "rulesOptions"))
    ), "native_row_style_remove_changed_unrelated_options");


    assert(isDeepStrictEqual(await inspectNativeStyles(), [
      {conditionFormula:"$Qty > 11",style:rowOptionsAfterRemove.rulesOptions[0]}
    ]), "native_raw_row_style_inspection_after_remove_mismatch");
    const schemaWithStyle = resultJson(await callTool(bridgeBaseUrl, "grist_discover", {
      action: "columns", documentId, tableId: TABLE_ID
    }), "native_conditional_style_inspection");
    const publicStyledColumn = (schemaWithStyle.columns as Array<{
      id: string; fields: Record<string, unknown>
    }>).find(item => item.id === "Name");
    assert(isDeepStrictEqual(publicStyledColumn?.fields.conditionalStyleRules, { status: "protected" }),
      "native_conditional_style_projection_mismatch");
    assert(isDeepStrictEqual(publicStyledColumn?.fields.conditionalStyleOptions, { status: "protected" }),
      "native_conditional_style_options_projection_mismatch");
    assert(!JSON.stringify(publicStyledColumn?.fields.conditionalStyleOptions).includes("#112233"),
      "native_conditional_style_options_leaked");
    assert(!Object.hasOwn(publicStyledColumn?.fields ?? {}, "rules"),
      "native_conditional_style_refs_exposed");

    // Native removal of the last rule must leave an empty style sequence,
    // preserve other options, delete only the selected helper and refuse replay.
    for (const target of [
      { action: "remove_column_style_rule", columnId: "Name", conditionFormula: "$Qty > 20" },
      { action: "remove_row_style_rule", conditionFormula: "$Qty > 11" }
    ]) {
      const request = { ...target, documentId, tableId: TABLE_ID, confirmRemoveRule: true };
      const result = resultJson(await callTool(bridgeBaseUrl, "grist_change_structure", request),
        "native_final_style_remove") as {
          changed: boolean; persistedStyleVerified: boolean; remainingStyleRuleCount: number
        };
      assert(result.changed && result.persistedStyleVerified && result.remainingStyleRuleCount === 0,
        "native_final_style_remove_unverified");
      await callToolExpectError(bridgeBaseUrl, "grist_change_structure", request);
    }
    const [finalStyleColumns, finalStyleSections] = await Promise.all([
      gristApi(gristBaseUrl, apiKey,
        `${docPath}/tables/_grist_Tables_column/records?hidden=true`) as Promise<MetaRecords>,
      gristApi(gristBaseUrl, apiKey,
        `${docPath}/tables/_grist_Views_section/records?hidden=true`) as Promise<MetaRecords>
    ]);
    const finalColumnOwner = finalStyleColumns.records.find(row => row.id === column.id);
    const finalRowOwner = finalStyleSections.records.find(row => row.id === rawSectionRef);
    const noRules = (value: unknown) => value === null || isDeepStrictEqual(value, ["L"]);
    assert(noRules(finalColumnOwner?.fields.rules) && noRules(finalRowOwner?.fields.rules) &&
      !finalStyleColumns.records.some(row => row.id === updatedRefs[1] || row.id === originalRefs[1]) &&
      isDeepStrictEqual(JSON.parse(String(finalColumnOwner?.fields.widgetOptions)),
        { ...originalOtherOptions, rulesOptions: [] }) &&
      isDeepStrictEqual(JSON.parse(String(finalRowOwner?.fields.options)),
        { ...originalOptions, rulesOptions: [] }),
      "native_final_style_remove_failed_preservation");

    // Qualify an actual Bool user attribute with two authenticated synthetic
    // viewers. Both can read the control table, and only the true flag may
    // read the protected table.
    const allowedFlagEmail = "compat-flag-allowed@example.invalid";
    const deniedFlagEmail = "compat-flag-denied@example.invalid";
    const allowedFlagKey = await createTestApiKey(gristBaseUrl, allowedFlagEmail, "Flag Allowed");
    const deniedFlagKey = await createTestApiKey(gristBaseUrl, deniedFlagEmail, "Flag Denied");
    await gristApi(gristBaseUrl, apiKey, `${docPath}/access`, {
      method: "PATCH",
      body: JSON.stringify({
        delta: { users: { [allowedFlagEmail]: "viewers", [deniedFlagEmail]: "viewers" } }
      })
    });
    await gristApi(gristBaseUrl, apiKey, nativeRecordPath, {
      method: "POST",
      body: JSON.stringify({
        records: [
          { fields: { ShareToken: allowedFlagEmail, Enabled: true } },
          { fields: { ShareToken: deniedFlagEmail, Enabled: false } }
        ]
      })
    });
    const flagTarget = { tableId: TABLE_ID };
    const nonOwner = { kind: "user_access", operator: "not_equals", role: "owner" };
    const flagRule = resultJson(await callTool(bridgeBaseUrl, "grist_change_structure", {
      action: "access_rule_group", documentId, mode: "create", target: flagTarget,
      rules: [{
        condition: { kind: "all", conditions: [nonOwner, { kind: "not", condition: {
          kind: "user_attribute_flag", attributeName: "CompatMember", attributeColumnId: "Enabled"
        } }] },
        permissions: { read: "deny", update: "unspecified" }
      }]
    }), "native_bool_user_attribute_create");
    assert(flagRule.persistedDefinitionVerified === true && flagRule.effectiveEnforcementVerified === false,
      "native_bool_user_attribute_postcondition");
    assert((await readNativeAcl()).some(row => typeof row.fields.aclFormula === "string" &&
      row.fields.aclFormula.includes("not (user.CompatMember.Enabled)") &&
      row.fields.aclFormula.includes("user.Access != OWNER")),
      "native_bool_user_attribute_formula_missing");
    const controlPath = `${docPath}/tables/Compat_Events/records`;
    const protectedPath = `${docPath}/tables/${TABLE_ID}/records`;
    for (const key of [allowedFlagKey, deniedFlagKey]) {
      assert(await gristStatus(gristBaseUrl, key, controlPath, { method: "GET" }) === 200,
        "native_bool_user_attribute_viewer_control");
    }
    const authorizedFlagRows = await gristApi(gristBaseUrl, allowedFlagKey, protectedPath) as {
      records: Array<{ id: number; fields: Record<string, unknown> }>;
    };
    const alpha = authorizedFlagRows.records.find(row => row.fields.Name === "Alpha");
    assert(alpha, "native_bool_user_attribute_allowed_row_missing");
    assert(await gristStatus(gristBaseUrl, deniedFlagKey, protectedPath, { method: "GET" }) === 403,
      "native_bool_user_attribute_denial_missing");

    await gristApi(gristBaseUrl, apiKey, `${docPath}/apply`, {
      method: "POST",
      body: JSON.stringify([["AddColumn", ACL_TABLE_ID, "AllowedItems", {
        type: `RefList:${TABLE_ID}`, isFormula: false
      }]])
    });
    const principals = await gristApi(gristBaseUrl, apiKey, nativeRecordPath) as MetaRecords;
    const allowedPrincipal = principals.records.find(row => row.fields.ShareToken === allowedFlagEmail);
    assert(allowedPrincipal, "native_ref_list_user_attribute_fixture_missing");
    await gristApi(gristBaseUrl, apiKey, nativeRecordPath, {
      method: "PATCH",
      body: JSON.stringify({ records: [{ id: allowedPrincipal.id, fields: { AllowedItems: ["L", alpha.id] } }] })
    });
    const membership = { kind: "record_in_user_attribute_ref_list", operator: "not_in", columnId: "id",
      attributeName: "CompatMember", attributeColumnId: "AllowedItems" };
    const memberRule = resultJson(await callTool(bridgeBaseUrl, "grist_change_structure", {
      action: "access_rule_group", documentId, mode: "replace", target: flagTarget,
      rules: [{
        condition: { kind: "all", conditions: [nonOwner, membership] },
        permissions: { read: "deny", update: "unspecified" }
      }]
    }), "native_ref_list_user_attribute_replace");
    assert(memberRule.persistedDefinitionVerified === true && memberRule.effectiveEnforcementVerified === false,
      "native_ref_list_user_attribute_postcondition");
    const allowedMembers = await gristApi(gristBaseUrl, allowedFlagKey, protectedPath) as MetaRecords;
    const deniedMembers = await gristApi(gristBaseUrl, deniedFlagKey, protectedPath) as MetaRecords;
    assert(allowedMembers.records.length === 1 && allowedMembers.records[0]?.id === alpha.id &&
      deniedMembers.records.length === 0, "native_ref_list_user_attribute_row_filter_mismatch");

    // The stage witness uses rec.id == user.Personnel.id on the lookup table
    // itself. Test real viewer isolation, including unrelated control access.
    const identityRule = {
      action: "access_rule_group", documentId, mode: "ensure",
      target: {tableId: ACL_TABLE_ID},
      rules: [{condition: {kind: "all", conditions: [nonOwner, {
        kind: "match_user_attribute", operator: "not_equals", columnId: "id",
        attributeName: "CompatMember", attributeColumnId: "id"
      }]}, permissions: {read: "deny", update: "unspecified"}}]
    };
    const identityCreated = resultJson(await callTool(bridgeBaseUrl, "grist_change_structure",
      identityRule), "native_same_table_attribute_identity_create");
    const identityRepeated = resultJson(await callTool(bridgeBaseUrl, "grist_change_structure",
      identityRule), "native_same_table_attribute_identity_replay");
    assert(identityCreated.changed === true && identityCreated.persistedDefinitionVerified === true &&
      identityRepeated.changed === false && identityRepeated.persistedDefinitionVerified === true,
      "native_same_table_attribute_identity_not_reconciled");
    const deniedPrincipal = principals.records.find(row => row.fields.ShareToken === deniedFlagEmail);
    assert(deniedPrincipal, "native_same_table_attribute_identity_fixture_missing");
    for (const [key, expectedId] of [[allowedFlagKey, allowedPrincipal.id],
      [deniedFlagKey, deniedPrincipal.id]] as const) {
      assert(await gristStatus(gristBaseUrl, key, controlPath, {method: "GET"}) === 200,
        "native_same_table_attribute_identity_control_denied");
      const own = await gristApi(gristBaseUrl, key, nativeRecordPath) as MetaRecords;
      assert(own.records.length === 1 && own.records[0]?.id === expectedId,
        "native_same_table_attribute_identity_isolation_failed");
    }
    assert((await readNativeAcl()).some(row => typeof row.fields.aclFormula === "string" &&
      row.fields.aclFormula.includes("rec.id != user.CompatMember.id")),
      "native_same_table_attribute_identity_formula_missing");
    await callToolExpectError(bridgeBaseUrl, "grist_change_structure", {
      ...identityRule, mode: "replace", target: flagTarget
    });

    // Local patch on a mixed native group: neither the opaque literal nor its
    // memo is a public input; verify unchanged row identity and every ACL field.
    const patchTable = "Compat_PatchAcl";
    const startPos = Math.floor(Math.max(0, ...(await readNativeAcl()).map(r =>
      typeof r.fields.rulePos === "number" ? r.fields.rulePos : 0))) + 1;
    await gristApi(gristBaseUrl, apiKey, `${docPath}/apply`, {
      method: "POST", body: JSON.stringify([
        ["AddTable", patchTable, [{id: "Name", type: "Text"}]],
        ["AddRecord", patchTable, 1, {Name: "synthetic"}],
        ["AddRecord", "_grist_ACLResources", -1, {tableId: patchTable, colIds: "*"}],
        ["AddRecord", "_grist_ACLRules", null, {resource: -1, rulePos: startPos,
          aclFormula: "user.Access == VIEWER", permissionsText: "+R"}],
        ["AddRecord", "_grist_ACLRules", null, {resource: -1, rulePos: startPos + 1,
          aclFormula: "rec.Name == 'synthetic-opaque'", permissionsText: "-U", memo: "opaque"}],
        ["AddRecord", "_grist_ACLRules", null, {resource: -1, rulePos: startPos + 2,
          aclFormula: "user.Access != OWNER", permissionsText: "+R"}],
        ["AddRecord", "_grist_ACLRules", null, {resource: -1, rulePos: startPos + 3,
          aclFormula: "rec.Name == ''", permissionsText: "-U"}]
      ])
    });
    const mixedPatchInspection = resultJson(await callTool(bridgeBaseUrl, "grist_inspect", {
      action: "access_rules", documentId, schemaImpact: {kind: "column", tableId: patchTable, columnId: "Name"}
    }), "native_mixed_schema_impact");
    const mixedGroupDependencies = (mixedPatchInspection.groups as Array<{
      target: {tableId: string}; editable: boolean; dependencies: unknown;
    }>).find(group => group.target.tableId === patchTable);
    assert(mixedGroupDependencies?.editable === false &&
      isDeepStrictEqual(mixedGroupDependencies.dependencies, {
        coverage: "unknown", recordColumnIds: ["Name"], newRecordColumnIds: [],
        userProperties: ["Access"], linkKeyNames: [], userAttributeFields: []
      }), "native_mixed_group_dependencies_lost_known_reference");
    const mixedImpact = mixedPatchInspection.schemaChangeImpact as {
      affectedGroups: Array<{target: {tableId: string}; reasons: string[]; conditionCoverage: string}>;
      possibleConditionGroups: Array<{target: {tableId: string}; reasons: string[]; evidence: string}>;
      unknownCoverage: {protectedOrdinaryGroupCount: number};
    };
    assert(mixedImpact.affectedGroups.some(group => group.target.tableId === patchTable &&
      group.reasons.includes("record_condition") && group.conditionCoverage === "unknown") &&
      mixedImpact.unknownCoverage.protectedOrdinaryGroupCount > 0 &&
      !JSON.stringify(mixedImpact).includes("synthetic-opaque"), "native_mixed_schema_impact_lost_known_reference");
    assert(mixedImpact.possibleConditionGroups.some(group => group.target.tableId === patchTable &&
      group.reasons.includes("record_condition") && group.evidence === "persisted_parsed_ast"),
      "native_mixed_schema_impact_lost_possible_reference");
    const focusedTarget={kind:"column",tableId:patchTable,columnId:"Name"};
    const focusedCoverage={target:focusedTarget,operation:"read"};
    const mixedCoverage=resultJson(await callTool(bridgeBaseUrl,"grist_inspect",{
      action:"access_rules",documentId,policyCoverage:focusedCoverage
    }),"native_focused_acl_coverage_control");
    const focusedChecks=resultJson(await callTool(bridgeBaseUrl,"grist_inspect",{
      action:"access_rule_checks",documentId,checks:[
        {kind:"policy_coverage",...focusedCoverage},{kind:"schema_impact",target:focusedTarget}
      ]
    }),"native_focused_acl_checks");
    assert(isDeepStrictEqual(focusedChecks,{documentId,sharePolicyContext:mixedCoverage.sharePolicyContext,
      observations:[{kind:"policy_coverage",observation:mixedCoverage.policyCoverage},
        {kind:"schema_impact",observation:mixedPatchInspection.schemaChangeImpact}]}),
      "native_focused_acl_checks_not_equivalent");
    await callToolExpectError(bridgeBaseUrl,"grist_inspect",{action:"access_rule_checks",documentId,
      checks:[{kind:"schema_impact",target:{...focusedTarget,columnId:"Missing"}}]});
    const patchPath = `${docPath}/tables/${patchTable}/records`;
    const patchBefore = await readNativeAcl();
    const patchRow = patchBefore.find(r => r.fields.rulePos === startPos &&
      r.fields.aclFormula === "user.Access == VIEWER" && r.fields.permissionsText === "+R");
    assert(patchRow, "native_acl_patch_fixture_missing");
    assert((await gristApi(gristBaseUrl, allowedFlagKey, patchPath) as MetaRecords).records.length === 1,
      "native_acl_patch_viewer_baseline");
    const patchRequest = {action: "patch_access_rule_permissions", documentId,
      target: {tableId: patchTable},
      expected: {condition: {kind: "user_access", operator: "equals", role: "viewer"},
        permissions: {read: "allow", update: "unspecified"}},
      permissions: {read: "deny", update: "unspecified"}};
    await qualifyAclPreview(patchRequest,true);
    assert((await gristApi(gristBaseUrl,allowedFlagKey,patchPath) as MetaRecords).records.length===1,
      "native_acl_preview_changed_viewer_access");
    const patchResult = resultJson(await callTool(bridgeBaseUrl, "grist_change_structure", patchRequest),
      "native_acl_patch");
    assert(patchResult.changed === true && patchResult.persistedDefinitionVerified === true &&
      patchResult.effectiveEnforcementVerified === false, "native_acl_patch_unverified");
    const byId = (rows: Awaited<ReturnType<typeof readNativeAcl>>) => rows.sort((a,b) => a.id-b.id);
    assert(isDeepStrictEqual(byId(await readNativeAcl()), byId(patchBefore.map(r => r.id === patchRow.id
      ? {...r, fields: {...r.fields, permissionsText: "-R"}} : r))), "native_acl_patch_neighbor_changed");
    assert(await gristStatus(gristBaseUrl, allowedFlagKey, patchPath, {method: "GET"}) === 403,
      "native_acl_patch_viewer_not_denied");
    assert((await gristApi(gristBaseUrl, apiKey, patchPath) as MetaRecords).records.length === 1,
      "native_acl_patch_owner_data_changed");
    await callToolExpectError(bridgeBaseUrl, "grist_change_structure", patchRequest);
    await qualifyAclPreview({...patchRequest,expected:{...patchRequest.expected,permissions:patchRequest.permissions}},false);
    const patchNoop = resultJson(await callTool(bridgeBaseUrl, "grist_change_structure",
      {...patchRequest, expected: {...patchRequest.expected, permissions: patchRequest.permissions}}),
      "native_acl_patch_noop");
    assert(patchNoop.changed === false, "native_acl_patch_noop_changed");

    // Swap only two supported positions across the opaque neighbor. Real
    // viewer access changes with the native first matching permission.
    const orderBefore = await readNativeAcl();
    const later = orderBefore.find(r => r.fields.resource === patchRow.fields.resource &&
      r.fields.rulePos === startPos + 2 && r.fields.aclFormula === "user.Access != OWNER");
    assert(later, "native_acl_order_fixture_missing");
    const aclSwapRequest = {action: "swap_access_rule_order", documentId, target: patchRequest.target,
      expected: {...patchRequest.expected, permissions: patchRequest.permissions},
      swapWith: {condition: nonOwner, permissions: patchRequest.expected.permissions}};
    await qualifyAclPreview(aclSwapRequest,true);
    const orderResult = resultJson(await callTool(bridgeBaseUrl, "grist_change_structure", aclSwapRequest),
      "native_acl_order_swap");
    assert(orderResult.changed === true && orderResult.persistedDefinitionVerified === true &&
      orderResult.effectiveEnforcementVerified === false, "native_acl_order_unverified");
    const nativeOrder = (rows: Awaited<ReturnType<typeof readNativeAcl>>) =>
      [...rows].sort((a,b) => Number(a.fields.rulePos) - Number(b.fields.rulePos)).map(r => r.id);
    const otherFields = (rows: Awaited<ReturnType<typeof readNativeAcl>>) => byId(rows.map(r => {
      const fields = {...r.fields};
      if (r.id === patchRow.id || r.id === later.id) delete fields.rulePos;
      return {...r, fields};
    }));
    const orderAfter = await readNativeAcl();
    assert(isDeepStrictEqual(otherFields(orderAfter), otherFields(orderBefore)) &&
      isDeepStrictEqual(nativeOrder(orderAfter), nativeOrder(orderBefore).map(id =>
        id === patchRow.id ? later.id : id === later.id ? patchRow.id : id)),
      "native_acl_order_neighbor_changed");
    assert((await gristApi(gristBaseUrl, allowedFlagKey, patchPath) as MetaRecords).records.length === 1,
      "native_acl_order_viewer_not_restored");
    await callToolExpectError(bridgeBaseUrl, "grist_change_structure", aclSwapRequest);
    const reverseOrder = resultJson(await callTool(bridgeBaseUrl, "grist_change_structure",
      {...aclSwapRequest, expected: aclSwapRequest.swapWith, swapWith: aclSwapRequest.expected}),
      "native_acl_order_reverse");
    const reversed = await readNativeAcl();
    assert(reverseOrder.changed === true && reverseOrder.persistedDefinitionVerified === true &&
      isDeepStrictEqual(otherFields(reversed), otherFields(orderBefore)) &&
      isDeepStrictEqual(nativeOrder(reversed), nativeOrder(orderBefore)), "native_acl_order_reverse_unverified");
    assert(await gristStatus(gristBaseUrl, allowedFlagKey, patchPath, {method: "GET"}) === 403,
      "native_acl_order_viewer_not_denied");

    // Change only the predicate: native Grist derives its parsed tree; the
    // opaque neighbor, permissions and row identity must remain unchanged.
    const conditionBefore = await readNativeAcl();
    const aclConditionPatchRequest = {action: "patch_access_rule_condition", documentId,
      target: patchRequest.target,
      expected: {...patchRequest.expected, permissions: patchRequest.permissions},
      condition: {kind: "user_access", operator: "equals", role: "editor"}};
    await qualifyAclPreview(aclConditionPatchRequest,true);
    const conditionResult = resultJson(await callTool(bridgeBaseUrl, "grist_change_structure", aclConditionPatchRequest),
      "native_acl_condition_patch");
    assert(conditionResult.changed === true && conditionResult.persistedDefinitionVerified === true,
      "native_acl_condition_patch_unverified");
    const conditionAfter = await readNativeAcl();
    const conditionRow = conditionAfter.find(r => r.id === patchRow.id);
    assert(conditionRow && conditionRow.fields.aclFormula === "user.Access == EDITOR" &&
      typeof conditionRow.fields.aclFormulaParsed === "string" &&
      conditionRow.fields.aclFormulaParsed !== patchRow.fields.aclFormulaParsed,
      "native_acl_condition_patch_predicate");
    assert(isDeepStrictEqual(byId(conditionAfter), byId(conditionBefore.map(r => r.id === patchRow.id
      ? {...r, fields: {...r.fields, aclFormula: "user.Access == EDITOR",
        aclFormulaParsed: conditionRow.fields.aclFormulaParsed}} : r))), "native_acl_condition_patch_neighbor_changed");
    assert((await gristApi(gristBaseUrl, allowedFlagKey, patchPath) as MetaRecords).records.length === 1,
      "native_acl_condition_patch_viewer_not_restored");
    await callToolExpectError(bridgeBaseUrl, "grist_change_structure", aclConditionPatchRequest);
    const conditionNoop = resultJson(await callTool(bridgeBaseUrl, "grist_change_structure",
      {...aclConditionPatchRequest, expected: {...aclConditionPatchRequest.expected, condition: aclConditionPatchRequest.condition}}),
      "native_acl_condition_patch_noop");
    assert(conditionNoop.changed === false, "native_acl_condition_patch_noop_changed");

    // Restore the viewer denial, then remove only that rule. The native
    // fallback allow must take effect, with opaque and other rows untouched.
    await callTool(bridgeBaseUrl, "grist_change_structure", {
      ...aclConditionPatchRequest,
      expected: {...aclConditionPatchRequest.expected, condition: aclConditionPatchRequest.condition},
      condition: aclConditionPatchRequest.expected.condition
    });
    assert(await gristStatus(gristBaseUrl, allowedFlagKey, patchPath, {method: "GET"}) === 403,
      "native_acl_remove_viewer_baseline");
    const insertionBefore = await readNativeAcl();
    const insertionRequest = {action: "insert_access_rule_before", documentId,
      target: patchRequest.target, expected: aclConditionPatchRequest.expected,
      rule: patchRequest.expected};
    await qualifyAclPreview(insertionRequest,true);
    const insertionResult = resultJson(await callTool(bridgeBaseUrl, "grist_change_structure",
      insertionRequest), "native_acl_insert");
    const insertionAfter = await readNativeAcl();
    const addedAclRules = insertionAfter.filter(r => !insertionBefore.some(b => b.id === r.id));
    assert(insertionResult.changed === true && insertionResult.persistedDefinitionVerified === true &&
      insertionResult.effectiveEnforcementVerified === false && addedAclRules.length === 1 &&
      isDeepStrictEqual(byId(insertionAfter.filter(r => r.id !== addedAclRules[0]!.id)), byId(insertionBefore)),
      "native_acl_insert_preservation");
    const addedAclRule = addedAclRules[0]!;
    assert(addedAclRule.fields.resource === patchRow.fields.resource &&
      addedAclRule.fields.aclFormula === "user.Access == VIEWER" && addedAclRule.fields.permissionsText === "+R" &&
      nativeOrder(insertionAfter).indexOf(addedAclRule.id) + 1 === nativeOrder(insertionAfter).indexOf(patchRow.id),
      "native_acl_insert_order");
    assert((await gristApi(gristBaseUrl, allowedFlagKey, patchPath) as MetaRecords).records.length === 1,
      "native_acl_insert_viewer_not_allowed");
    await callToolExpectError(bridgeBaseUrl, "grist_change_structure", insertionRequest);
    const aclRemovalPreviewRequest={action:"remove_access_rule",documentId,target:patchRequest.target,expected:insertionRequest.rule};
    await qualifyAclPreview(aclRemovalPreviewRequest,true);
    await callTool(bridgeBaseUrl,"grist_change_structure",aclRemovalPreviewRequest);
    assert(isDeepStrictEqual(byId(await readNativeAcl()), byId(insertionBefore)) &&
      await gristStatus(gristBaseUrl, allowedFlagKey, patchPath, {method: "GET"}) === 403,
      "native_acl_insert_removal_not_restored");
    // Exercise the public observation tool through a separately started bridge
    // using only the already-authorized synthetic viewer, not the Owner.
    const observationTable = "Compat_ObserveCells";
    await gristApi(gristBaseUrl, apiKey, `${docPath}/apply`, {
      method: "POST", body: JSON.stringify([
        ["AddTable", observationTable, [{id: "Mask", type: "Bool"}, {id: "Payload", type: "Text"},
          {id: "Source", type: `Ref:${ACL_TABLE_ID}`},
          {id: "ExposedDerived", type: "Text", isFormula: true, formula: "$Source.ShareToken"},
          {id: "ProtectedDerived", type: "Text", isFormula: true, formula: "$Source.ShareToken"}]],
        ["AddRecord", observationTable, 1, {Mask: false, Payload: "synthetic-visible-cell", Source: allowedPrincipal.id}],
        ["AddRecord", observationTable, 2, {Mask: true, Payload: "synthetic-masked-cell", Source: deniedPrincipal.id}],
        ["AddRecord", "_grist_ACLResources", -1, {tableId: observationTable, colIds: "Payload"}],
        ["AddRecord", "_grist_ACLRules", null, {resource: -1,
          aclFormula: "user.Access != OWNER and rec.Mask == True", permissionsText: "-R"}],
        ["AddRecord", "_grist_ACLResources", -2, {tableId: observationTable, colIds: "ProtectedDerived"}],
        ["AddRecord", "_grist_ACLRules", null, {resource: -2,
          aclFormula: "user.Access != OWNER and rec.Mask == True", permissionsText: "-R"}]
      ])
    });
    const cellPath = `${docPath}/tables/${observationTable}/records?cellFormat=typed`;
    const ownerCells = (await gristApi(gristBaseUrl, apiKey, cellPath) as MetaRecords).records;
    const viewerCells = (await gristApi(gristBaseUrl, allowedFlagKey, cellPath) as MetaRecords).records;
    const ownerMasked = ownerCells.find(row => row.id === 2);
    const viewerVisible = viewerCells.find(row => row.id === 1);
    const viewerMasked = viewerCells.find(row => row.id === 2);
    assert(ownerMasked?.fields.Payload === "synthetic-masked-cell" &&
      viewerVisible?.fields.Payload === "synthetic-visible-cell" && viewerMasked?.fields.Mask === true,
      "native_field_observation_controls");
    const maskedField = Object.prototype.hasOwnProperty.call(viewerMasked!.fields, "Payload")
      ? "censored" : "not_returned";
    assert(maskedField === "not_returned" || isDeepStrictEqual(viewerMasked!.fields.Payload, ["C"]),
      "native_field_observation_masked_value_exposed_or_unrecognized");
    // A hidden source row does not imply confidentiality of its readable derivatives.
    // Check actual synthetic values independently; the MCP observation returns none.
    assert(ownerMasked?.fields.ExposedDerived === deniedFlagEmail &&
      ownerMasked?.fields.ProtectedDerived === deniedFlagEmail &&
      viewerMasked?.fields.ExposedDerived === deniedFlagEmail &&
      viewerVisible?.fields.ExposedDerived === allowedFlagEmail &&
      viewerVisible?.fields.ProtectedDerived === allowedFlagEmail,
      "native_indirect_formula_controls");
    const maskedDerived = Object.prototype.hasOwnProperty.call(viewerMasked!.fields, "ProtectedDerived")
      ? "censored" : "not_returned";
    assert(maskedDerived === "not_returned" || isDeepStrictEqual(viewerMasked!.fields.ProtectedDerived, ["C"]),
      "native_indirect_formula_protected_value_exposed_or_unrecognized");
    const observationPort = await freePort();
    const observationBase = `http://127.0.0.1:${observationPort}`;
    const observationBridge = startBridge({
      ...bridgeEnvironment({gristBaseUrl, apiKey: allowedFlagKey, documentId, workspaceId, port: observationPort}),
      MCP_CAPABILITIES: "doc:read"
    });
    try {
      await waitForUrl(`${observationBase}/healthz`);
      const observe = async (tableId: string, recordId: number, observation: string) => {
        const result = resultJson(await callTool(observationBase, "grist_query", {
          action: "observe_record_access", documentId, tableId, recordId
        }), "native_record_access_observation");
        assert(isDeepStrictEqual(result, {documentId, tableId, recordId, operation: "read",
          channel: "native_rest_api", identity: "current_grist_credential",
          policyAttested: false, observation}), "native_record_access_observation_wrong_scope_or_result");
      };
      await observe(ACL_TABLE_ID, allowedPrincipal.id, "visible");
      await observe(ACL_TABLE_ID, deniedPrincipal.id, "not_returned");
      await observe(ACL_TABLE_ID, Math.max(...principals.records.map(row => row.id)) + 1, "not_returned");
      await observe(patchTable, 1, "http_403");
      // Projection is local to the already authorized native REST response.
      // Compare against the same viewer's actual typed masked/omitted cell.
      const projected=resultJson(await callTool(observationBase,"grist_query",{
        documentId,tableId:observationTable,filter:{id:[1,2]},sort:"-id",limit:1,
        cellFormat:"typed",columnIds:["Payload","Unknown"]
      }),"native_record_projection");
      const projectedFields=Object.hasOwn(viewerMasked!.fields,"Payload")?
        {Payload:viewerMasked!.fields.Payload}:{};
      assert(isDeepStrictEqual(projected,{records:[{id:2,fields:projectedFields}],
        projection:{columnIds:["Payload","Unknown"],limit:1,limitReached:true}}),
        "native_record_projection_masked_or_limit_mismatch");
      const projectedIds=resultJson(await callTool(observationBase,"grist_query",{
        documentId,tableId:ACL_TABLE_ID,filter:{id:[allowedPrincipal.id,deniedPrincipal.id]},
        limit:3,columnIds:[]
      }),"native_record_projection_ids");
      assert(isDeepStrictEqual(projectedIds,{records:[{id:allowedPrincipal.id,fields:{}}],
        projection:{columnIds:[],limit:3,limitReached:false}}),
        "native_record_projection_acl_row_visibility");
      const paired = resultJson(await callTool(observationBase, "grist_query", {
        action: "observe_record_access", documentId, tableId: ACL_TABLE_ID,
        recordId: deniedPrincipal.id, controlRecordId: allowedPrincipal.id
      }), "native_paired_record_observation");
      assert(isDeepStrictEqual(paired, {documentId, tableId: ACL_TABLE_ID,
        recordId: deniedPrincipal.id, operation: "read", channel: "native_rest_api",
        identity: "current_grist_credential", policyAttested: false, observation: "not_returned",
        control: {recordId: allowedPrincipal.id, observation: "visible"}}),
        "native_paired_record_observation_mismatch");
      const pairedField = resultJson(await callTool(observationBase, "grist_query", {
        action: "observe_record_access", documentId, tableId: observationTable,
        recordId: 2, controlRecordId: 1, columnId: "Payload"
      }), "native_paired_field_observation");
      assert(isDeepStrictEqual(pairedField, {documentId, tableId: observationTable, recordId: 2,
        columnId: "Payload", operation: "read", channel: "native_rest_api",
        identity: "current_grist_credential", policyAttested: false, observation: "visible",
        fieldObservation: maskedField, control: {recordId: 1, observation: "visible", fieldObservation: "returned"}}),
        "native_paired_field_observation_mismatch");
      const matrix = resultJson(await callTool(observationBase, "grist_query", {
        action: "observe_records_access", documentId, tableId: observationTable,
        recordIds: [2, 1], columnIds: ["Payload", "ProtectedDerived", "ExposedDerived"]
      }), "native_access_matrix");
      const matrixRow = (recordId: number, observations: string[]) => ({
        recordId, observation: "visible", fields: ["Payload", "ProtectedDerived", "ExposedDerived"]
          .map((columnId, index) => ({columnId, observation: observations[index]}))
      });
      assert(isDeepStrictEqual(matrix, {documentId, tableId: observationTable, operation: "read",
        channel: "native_rest_api", identity: "current_grist_credential", policyAttested: false,
        columnIds: ["Payload", "ProtectedDerived", "ExposedDerived"],
        rows: [matrixRow(2,[maskedField,maskedDerived,"returned"]),matrixRow(1,["returned","returned","returned"])]}),
        "native_access_matrix_mismatch");
      const valueExpectations=[
        {recordId:2,columnId:"Payload",expected:"synthetic-masked-cell"},
        {recordId:2,columnId:"ProtectedDerived",expected:deniedFlagEmail},
        {recordId:2,columnId:"ExposedDerived",expected:deniedFlagEmail},
        {recordId:1,columnId:"Payload",expected:"wrong-synthetic-value"},
        {recordId:1,columnId:"ProtectedDerived",expected:allowedFlagEmail},
        {recordId:3,columnId:"Payload",expected:"synthetic-visible-cell"}
      ];
      const valueMatrix=resultJson(await callTool(observationBase,"grist_query",{
        action:"observe_records_access",documentId,tableId:observationTable,
        recordIds:[2,1,3],columnIds:["Payload","ProtectedDerived","ExposedDerived"],expectations:valueExpectations
      }),"native_record_value_expectations");
      assert(isDeepStrictEqual(valueMatrix,{...matrix,rows:[matrixRow(2,[maskedField,maskedDerived,"returned"]),
        matrixRow(1,["returned","returned","returned"]),
        {recordId:3,observation:"not_returned",fields:["Payload","ProtectedDerived","ExposedDerived"]
          .map(columnId=>({columnId,observation:"unknown"}))}],
        expectations:valueExpectations.map(({recordId,columnId},i)=>({recordId,columnId,
          result:["not_qualified","not_qualified","match","mismatch","match","not_qualified"][i]}))
      }),"native_record_value_expectations_wrong");
      const refusedValues=resultJson(await callTool(observationBase,"grist_query",{
        action:"observe_records_access",documentId,tableId:patchTable,recordIds:[1],columnIds:["Payload"],
        expectations:[{recordId:1,columnId:"Payload",expected:"synthetic"}]
      }),"native_record_value_refusal");
      assert(!Object.hasOwn(refusedValues,"expectations")&&isDeepStrictEqual(refusedValues.rows,
        [{recordId:1,observation:"http_403",fields:[{columnId:"Payload",observation:"unknown"}]}]),
        "native_record_value_refusal_wrong");
      const missingId = Math.max(...principals.records.map(row => row.id)) + 1;
      const rowMatrix = resultJson(await callTool(observationBase, "grist_query", {
        action: "observe_records_access", documentId, tableId: ACL_TABLE_ID,
        recordIds: [deniedPrincipal.id, allowedPrincipal.id, missingId], columnIds: []
      }), "native_row_access_matrix");
      assert(isDeepStrictEqual(rowMatrix, {documentId, tableId: ACL_TABLE_ID, operation: "read",
        channel: "native_rest_api", identity: "current_grist_credential", policyAttested: false,
        columnIds: [], rows: [
          {recordId: deniedPrincipal.id, observation: "not_returned", fields: []},
          {recordId: allowedPrincipal.id, observation: "visible", fields: []},
          {recordId: missingId, observation: "not_returned", fields: []}
        ]}), "native_row_access_matrix_mismatch");
      for (const [columnId, fieldObservation] of [
        ["ExposedDerived", "returned"], ["ProtectedDerived", maskedDerived]
      ] as const) {
        const result = resultJson(await callTool(observationBase, "grist_query", {
          action: "observe_record_access", documentId, tableId: observationTable,
          recordId: 2, controlRecordId: 1, columnId
        }), "native_indirect_field_observation");
        assert(isDeepStrictEqual(result, {documentId, tableId: observationTable, recordId: 2,
          columnId, operation: "read", channel: "native_rest_api",
          identity: "current_grist_credential", policyAttested: false, observation: "visible",
          fieldObservation, control: {recordId: 1, observation: "visible", fieldObservation: "returned"}}),
          "native_indirect_field_observation_mismatch");
      }
      for (const [recordId, fieldObservation] of [[1, "returned"], [2, maskedField]] as const) {
        const result = resultJson(await callTool(observationBase, "grist_query", {
          action: "observe_record_access", documentId, tableId: observationTable,
          recordId, columnId: "Payload"
        }), "native_field_access_observation");
        assert(isDeepStrictEqual(result, {documentId, tableId: observationTable, recordId,
          columnId: "Payload", operation: "read", channel: "native_rest_api",
          identity: "current_grist_credential", policyAttested: false,
          observation: "visible", fieldObservation}), "native_field_access_observation_wrong_result");
      }
    } finally {
      await stopBridge(observationBridge);
    }
    // Retarget a whole understood column group without rewriting any rule.
    // The formerly readable derivative becomes masked, then is restored.
    const readRetargetResources = async () => (await gristApi(gristBaseUrl, apiKey,
      `${docPath}/tables/_grist_ACLResources/records`) as MetaRecords).records;
    const retargetResources = await readRetargetResources();
    const retargetRules = await readNativeAcl();
    const retargetResource = retargetResources.find(r => r.fields.tableId === observationTable &&
      r.fields.colIds === "Payload");
    assert(retargetResource, "native_acl_retarget_fixture_missing");
    const retargetRequest = {action: "retarget_access_rule_columns", documentId,
      target: {tableId: observationTable, columnIds: ["Payload"]},
      expectedRules: [{condition: {kind: "all", conditions: [nonOwner,
        {kind: "match_boolean", columnId: "Mask", operator: "equals", value: true}]},
        permissions: {read: "deny", update: "unspecified"}}],
      newColumnIds: ["Payload", "ExposedDerived"]};
    await qualifyAclPreview(retargetRequest,true);
    const retargetResult = resultJson(await callTool(bridgeBaseUrl, "grist_change_structure", retargetRequest),
      "native_acl_column_retarget");
    const expectedResources = retargetResources.map(r => r.id === retargetResource.id
      ? {...r, fields: {...r.fields, colIds: "ExposedDerived,Payload"}} : r);
    assert(retargetResult.changed === true && retargetResult.persistedDefinitionVerified === true &&
      retargetResult.effectiveEnforcementVerified === false &&
      isDeepStrictEqual(byId(await readNativeAcl()), byId(retargetRules)) &&
      isDeepStrictEqual(byId(await readRetargetResources()), byId(expectedResources)), "native_acl_retarget_preservation");
    const narrowedCells = (await gristApi(gristBaseUrl, allowedFlagKey, cellPath) as MetaRecords).records;
    const narrowed = narrowedCells.find(r => r.id === 2);
    assert(narrowed && narrowedCells.find(r => r.id === 1)?.fields.ExposedDerived === allowedFlagEmail &&
      (!Object.prototype.hasOwnProperty.call(narrowed.fields, "ExposedDerived") ||
        isDeepStrictEqual(narrowed.fields.ExposedDerived, ["C"])) &&
      isDeepStrictEqual((await gristApi(gristBaseUrl, apiKey, cellPath) as MetaRecords).records, ownerCells),
      "native_acl_retarget_not_enforced_or_owner_changed");
    await callToolExpectError(bridgeBaseUrl, "grist_change_structure", retargetRequest);
    const reverseRetarget = {...retargetRequest, target: {tableId: observationTable,
      columnIds: retargetRequest.newColumnIds}, newColumnIds: ["Payload"]};
    const restoredRetarget = resultJson(await callTool(bridgeBaseUrl, "grist_change_structure", reverseRetarget),
      "native_acl_column_retarget_restore");
    assert(restoredRetarget.changed === true &&
      isDeepStrictEqual(byId(await readNativeAcl()), byId(retargetRules)) &&
      isDeepStrictEqual(byId(await readRetargetResources()), byId(retargetResources)) &&
      isDeepStrictEqual((await gristApi(gristBaseUrl, allowedFlagKey, cellPath) as MetaRecords).records, viewerCells),
      "native_acl_retarget_restore_failed");
    // A native resource may exceed Gia's write width. Preserve the complete
    // read-only stable scope and independent groups, never relax mutations.
    const wideTable = "Compat_WideAclScope";
    const wideColumns = Array.from({length: 51}, (_, i) => "F" + String(i).padStart(2, "0"));
    const firstWideRulePos = Math.floor(Math.max(0, ...retargetRules.map(rule => Number(rule.fields.rulePos) || 0))) + 1;
    await gristApi(gristBaseUrl, apiKey, `${docPath}/apply`, {
      method: "POST", body: JSON.stringify([
        ["AddTable", wideTable, wideColumns.map(id => ({id, type: "Text"}))],
        ["AddRecord", "_grist_ACLResources", -1, {tableId: wideTable, colIds: wideColumns.join(",")}],
        ...Array.from({length: 21}, (_, i) => ["AddRecord", "_grist_ACLRules", null, {
          resource: -1, rulePos: firstWideRulePos + i,
          aclFormula: i === 0 ? "user.Access != OWNER" : i === 1
            ? 'rec.F50 == "synthetic-prefix-field"'
            : 'user.Email == "synthetic-prefix-' + i + '@example.invalid"',
          permissionsText: i % 2 === 0 ? "-R" : "+R"
        }])
      ])
    });
    const wideResources = await readRetargetResources();
    const wideRules = await readNativeAcl();
    const wideResource = wideResources.find(r => r.fields.tableId === wideTable);
    assert(wideResource, "native_wide_acl_resource_missing");
    // The shared compatibility bridge intentionally caps metadata reads at 100.
    // This fixture adds 51 columns to an already populated document. Use an
    // isolated bridge so the existing bounded-read regressions remain intact.
    const widePort = await freePort();
    const wideBridgeBase = `http://127.0.0.1:${widePort}`;
    const wideBridge = startBridge({
      ...bridgeEnvironment({gristBaseUrl, apiKey, documentId, workspaceId, port: widePort}),
      GRIST_MAX_READ_RECORDS: "200"
    });
    try {
      await waitForUrl(`${wideBridgeBase}/healthz`);
      const wideInspection = resultJson(await callTool(wideBridgeBase, "grist_inspect", {
        action: "access_rules", documentId,
        schemaImpact: {kind: "column", tableId: wideTable, columnId: wideColumns[50]}
      }), "native_wide_acl_inspection");
      const wideGroups = wideInspection.groups as Array<{target: {tableId: string; columnIds?: string[]};
        scopeOutsideWriteBounds?: boolean; editable: boolean; rules?: unknown; patchableRules?: unknown;
        nativeRuleObservations?: unknown; nativeRuleObservationPrefix?: {totalRuleCount: number;
          rules: Array<{condition: unknown; permissions: {read?: string} | null}>}}>;
      const wideGroup = wideGroups.find(group => group.target.tableId === wideTable);
      assert(wideInspection.mutationBlockedByWideScope === true && wideGroup?.scopeOutsideWriteBounds === true &&
        wideGroup.editable === false && wideGroup.rules === undefined && wideGroup.patchableRules === undefined &&
        isDeepStrictEqual(wideGroup.target.columnIds, wideColumns) &&
        wideGroups.some(group => group.target.tableId === observationTable && group.editable),
        "native_wide_acl_inspection_lost_independent_scope_or_exposed_selector");
      const prefix = wideGroup.nativeRuleObservationPrefix;
      assert(wideGroup.nativeRuleObservations === null && prefix?.totalRuleCount === 21 &&
        prefix.rules.length === 20 &&
        isDeepStrictEqual(prefix.rules[0]?.condition, ["NotEq", ["Attr", ["Name", "user"], "Access"], ["Name", "OWNER"]]) &&
        prefix.rules.every((rule, i) => rule.permissions?.read === (i % 2 === 0 ? "deny" : "allow")) &&
        !JSON.stringify(prefix).includes("synthetic-prefix-"),
        "native_over_limit_acl_prefix_not_ordered_bounded_or_redacted");
      const wideImpact = wideInspection.schemaChangeImpact as {
        affectedGroups: Array<{target: {tableId: string}; reasons: string[]; conditionCoverage: string}>;
        possibleConditionGroups: Array<{target: {tableId: string}; reasons: string[]; evidence: string}>;
        unknownCoverage: {protectedOrdinaryGroupCount: number};
      };
      assert(wideImpact.possibleConditionGroups.some(group => group.target.tableId === wideTable &&
        group.reasons.includes("record_condition") && group.evidence === "persisted_parsed_ast") &&
        wideImpact.affectedGroups.some(group => group.target.tableId === wideTable &&
          group.conditionCoverage === "unknown" && !group.reasons.includes("record_condition")) &&
        wideImpact.unknownCoverage.protectedOrdinaryGroupCount > 0 &&
        !JSON.stringify(wideImpact).includes("synthetic-prefix-"), "native_wide_acl_schema_impact_lost_partial_evidence");
      const refused = await callToolExpectError(wideBridgeBase, "grist_change_structure", retargetRequest);
      assert(JSON.stringify(refused).includes("at most 50 target columns"), "native_wide_acl_refusal_wrong_reason");
    } finally {
      await stopBridge(wideBridge);
    }
    assert(isDeepStrictEqual(byId(await readNativeAcl()), byId(wideRules)) &&
      isDeepStrictEqual(byId(await readRetargetResources()), byId(wideResources)), "native_wide_acl_mutation_not_refused");
    await gristApi(gristBaseUrl, apiKey, `${docPath}/apply`, {
      method: "POST", body: JSON.stringify([
        ...wideRules.filter(r => r.fields.resource === wideResource.id).map(r => ["RemoveRecord", "_grist_ACLRules", r.id]),
        ["RemoveRecord", "_grist_ACLResources", wideResource.id],
        ["RemoveTable", wideTable]
      ])
    });
    assert(isDeepStrictEqual(byId(await readNativeAcl()), byId(retargetRules)) &&
      isDeepStrictEqual(byId(await readRetargetResources()), byId(retargetResources)),
      "native_wide_acl_fixture_not_restored");
    const removalBefore = await readNativeAcl();
    const removalRequest = {action: "remove_access_rule", documentId,
      target: patchRequest.target, expected: aclConditionPatchRequest.expected};
    const removalResult = resultJson(await callTool(bridgeBaseUrl, "grist_change_structure", removalRequest),
      "native_acl_remove");
    assert(removalResult.changed === true && removalResult.persistedDefinitionVerified === true &&
      removalResult.effectiveEnforcementVerified === false, "native_acl_remove_unverified");
    const removalAfter = await readNativeAcl();
    assert(isDeepStrictEqual(byId(removalAfter), byId(removalBefore.filter(r => r.id !== patchRow.id))),
      "native_acl_remove_neighbor_changed");
    assert((await gristApi(gristBaseUrl, allowedFlagKey, patchPath) as MetaRecords).records.length === 1,
      "native_acl_remove_viewer_not_restored");
    await callToolExpectError(bridgeBaseUrl, "grist_change_structure", removalRequest);
    assert(isDeepStrictEqual(byId(await readNativeAcl()), byId(removalAfter)), "native_acl_remove_replay_changed");

    // Fixed native -S policy is independent of ordinary typed table/column ACLs.
    // Exercise a real editor schema mutation BEFORE the guard and its denial AFTER.
    await callToolExpectError(bridgeBaseUrl, "grist_change_structure", {
      action: "ensure_owner_schema_guard", documentId, confirmSchemaRestriction: false
    });
    const schemaEditor = "compat-schema-editor@example.invalid";
    const schemaEditorKey = await createTestApiKey(gristBaseUrl, schemaEditor, "Schema Editor");
    await gristApi(gristBaseUrl, apiKey, `${docPath}/access`, {
      method: "PATCH", body: JSON.stringify({
        delta: { users: { [schemaEditor]: "editors" } }
      })
    });
    const schemaWrite = (name: string) => ({
      method: "POST", body: JSON.stringify([
        ["AddColumn", "Compat_Events", name, { type: "Text" }]
      ])
    });
    const editorBefore = await gristStatus(gristBaseUrl, schemaEditorKey,
      `${docPath}/apply`, schemaWrite("BeforeSchemaGuard"));
    assert(editorBefore === 200, `native_schema_editor_baseline:${editorBefore}`);
    // Qualify create/delete via the actual MCP tools under the separately
    // authorized synthetic editor. The Owner only seeds and observes this
    // disposable fixture; the tested writes never use the Owner credential.
    const writeTable = "Compat_ObserveWrites";
    await gristApi(gristBaseUrl, apiKey, `${docPath}/apply`, {
      method: "POST", body: JSON.stringify([
        ["AddTable", writeTable, [{id: "Protected", type: "Bool"}]],
        ["AddRecord", writeTable, 1, {Protected: true}],
        ["AddRecord", "_grist_ACLResources", -1, {tableId: writeTable, colIds: "*"}],
        ["AddRecord", "_grist_ACLRules", null, {resource: -1,
          aclFormula: "user.Access != OWNER and newRec.Protected == True", permissionsText: "-C"}],
        ["AddRecord", "_grist_ACLRules", null, {resource: -1,
          aclFormula: "user.Access != OWNER and rec.Protected == True", permissionsText: "-D"}],
        ["AddRecord", "_grist_ACLRules", null, {resource: -1,
          aclFormula: "user.Access != OWNER and rec.Protected == True", permissionsText: "-U"}]
      ])
    });
    const writePath = `${docPath}/tables/${writeTable}/records`;
    const ownerWriteRows = async () =>
      (await gristApi(gristBaseUrl, apiKey, writePath) as MetaRecords).records;
    const writeBefore = await ownerWriteRows();
    assert(writeBefore.length === 1 && writeBefore[0]!.id === 1 &&
      writeBefore[0]!.fields.Protected === true, "native_client_cd_fixture");
    const writePort = await freePort();
    const writeBase = `http://127.0.0.1:${writePort}`;
    const writeBridge = startBridge({
      ...bridgeEnvironment({gristBaseUrl, apiKey: schemaEditorKey, documentId, workspaceId, port: writePort}),
      MCP_CAPABILITIES: "doc:read,doc:write"
    });
    try {
      await waitForUrl(`${writeBase}/healthz`);
      const createArgs = (protectedRow: boolean) => ({
        documentId, tableId: writeTable, records: [{fields: {Protected: protectedRow}}]
      });
      const deleteArgs = (id: number) => ({
        action: "delete", documentId, tableId: writeTable, recordIds: [id]
      });
      const expectNativeRefusal = async (tool: string, args: Record<string, unknown>, operation: string) => {
        const body = resultJson(await callToolExpectError(writeBase, tool, args), "native_client_cd_refusal");
        assert(body.code === "uncertain_write" && body.operation === operation &&
          body.status === 403 && body.effectState === "UNCERTAIN" &&
          body.retryWholeOperation === false && body.completedItems === 0,
          "native_client_cd_refusal_wrong_evidence");
      };
      // The synthetic editor has Gia doc:write but native update is denied.
      // The reconciliation action also requires native Owner, not elevation.
      const nativeUpdateDenied=await gristStatus(gristBaseUrl,schemaEditorKey,writePath,{
        method:"PATCH",body:JSON.stringify({records:[{id:1,fields:{Protected:false}}]})
      });
      assert(nativeUpdateDenied===403,"native_reconcile_editor_acl_fixture");
      const reconcileDenied=resultJson(await callToolExpectError(writeBase,"grist_change_records",{
        action:"reconcile_record",documentId,tableId:writeTable,recordId:1,
        expected:{Protected:true},fields:{Protected:false}
      }),"native_reconcile_editor_refusal");
      assert(reconcileDenied.code==="operation_failed"&&
        String(reconcileDenied.error).includes("document owner access is required")&&
        isDeepStrictEqual(await ownerWriteRows(),writeBefore),
        "native_reconcile_editor_refusal_or_mutation");
      await expectNativeRefusal("grist_add_records", createArgs(true), "createRecords");
      assert(isDeepStrictEqual(await ownerWriteRows(), writeBefore), "native_client_create_denial_changed_rows");
      const created = resultJson(await callTool(writeBase, "grist_add_records", createArgs(false)),
        "native_client_create_allowed");
      const createdRows = created.records as Array<{id: number}>;
      assert(createdRows?.length === 1 && created.resultNormalizationIncomplete !== true,
        "native_client_create_result");
      const createdId = positiveResultId(createdRows[0]!.id, "native_client_create_id");
      const afterCreate = await ownerWriteRows();
      assert(createdId !== 1 && afterCreate.length === 2 &&
        afterCreate.some(row => isDeepStrictEqual(row, writeBefore[0])) &&
        afterCreate.some(row => row.id === createdId && row.fields.Protected === false),
        "native_client_create_owner_readback");
      await expectNativeRefusal("grist_change_records", deleteArgs(1), "deleteRecords");
      assert(isDeepStrictEqual(await ownerWriteRows(), afterCreate), "native_client_delete_denial_changed_rows");
      const deleted = resultJson(await callTool(writeBase, "grist_change_records", deleteArgs(createdId)),
        "native_client_delete_allowed");
      assert(isDeepStrictEqual(deleted, {tableId: writeTable, recordIds: [createdId], deleted: true}) &&
        isDeepStrictEqual(await ownerWriteRows(), writeBefore), "native_client_delete_owner_readback");
      console.log("native client ACL create/delete: allowed and denied operations with Owner controls and restoration: PASS");
    } finally {
      await stopBridge(writeBridge);
    }
    // Exercise the same schema permission through the public MCP operation.
    // Only the disposable synthetic editor performs the tested mutation.
    const probeSchemaWrite = async (columnId: string, allowed: boolean) => {
      const tableId = "Compat_Events";
      const columnsPath = `${docPath}/tables/${tableId}/columns?hidden=true`;
      const ownerColumns = async () => (await gristApi(gristBaseUrl, apiKey, columnsPath) as {
        columns: Array<{id: string; fields: Record<string, unknown>}>
      }).columns;
      const before = await ownerColumns();
      assert(!before.some(column => column.id === columnId), "native_client_schema_fixture");
      const port = await freePort();
      const base = `http://127.0.0.1:${port}`;
      const bridge = startBridge({
        ...bridgeEnvironment({gristBaseUrl, apiKey: schemaEditorKey, documentId, workspaceId, port}),
        MCP_CAPABILITIES: "doc:read,doc.schema:write"
      });
      try {
        await waitForUrl(`${base}/healthz`);
        const args = {action: "create_columns", documentId, tableId,
          columns: [{id: columnId, fields: {type: "Text"}}]};
        if (allowed) {
          const result = resultJson(await callTool(base, "grist_add_structure", args),
            "native_client_schema_allowed");
          assert(isDeepStrictEqual(result.columns, [{id: columnId}]) &&
            result.resultNormalizationIncomplete !== true, "native_client_schema_result");
          const after = await ownerColumns();
          assert(after.length === before.length + 1 &&
            after.some(column => column.id === columnId && column.fields.type === "Text") &&
            isDeepStrictEqual(after.filter(column => column.id !== columnId), before),
            "native_client_schema_owner_readback");
        } else {
          const result = resultJson(await callToolExpectError(base, "grist_add_structure", args),
            "native_client_schema_denied");
          assert(result.code === "uncertain_write" && result.status === 403 &&
            result.effectState === "UNCERTAIN" && result.retryWholeOperation === false,
            "native_client_schema_refusal_wrong_evidence");
          assert(isDeepStrictEqual(await ownerColumns(), before), "native_client_schema_denial_changed_columns");
        }
      } finally {
        await stopBridge(bridge);
      }
    };
    await probeSchemaWrite("ClientBeforeSchemaGuard", true);
    // Qualify the same bounded metadata observation with a real restricted
    // editor and an independently hidden neighbor; no Owner write substitution.
    const deletionTable = "Compat_DeleteSource", deletionHidden = "Compat_DeleteHidden";
    await gristApi(gristBaseUrl, apiKey, `${docPath}/apply`, {
      method:"POST",body:JSON.stringify([
        ["AddTable",deletionTable,[{id:"Name",type:"Text"},
          {id:"RemoveA",type:"Text"},{id:"RemoveB",type:"Text"}]],
        ["AddTable",deletionHidden,[{id:"Name",type:"Text"}]],
        ["AddRecord","_grist_ACLResources",-1,{tableId:deletionHidden,colIds:"*"}],
        ["AddRecord","_grist_ACLRules",null,{resource:-1,aclFormula:"user.Access != OWNER",permissionsText:"-R"}]
      ])
    });
    const deletionSummary = resultJson(await callTool(bridgeBaseUrl,"grist_add_ui",{
      action:"add_widget",documentId,pageId,tableId:deletionTable,type:"record",groupByColumnIds:["Name"]
    }),"native_delete_summary_fixture") as {summary:{summaryTableId:string}};
    const deletionMetadata = async (key:string) => (await gristApi(gristBaseUrl,key,
      `${docPath}/tables/_grist_Tables/records?hidden=true&limit=5000`) as MetaRecords).records;
    const deletionBefore = await deletionMetadata(apiKey);
    const deletionTarget = deletionBefore.find(r=>r.fields.tableId===deletionTable);
    const deletionControl = deletionBefore.find(r=>r.fields.tableId===deletionHidden);
    const deletionSummaryRow = deletionBefore.find(r=>r.fields.tableId===deletionSummary.summary.summaryTableId);
    assert(deletionTarget&&deletionControl&&deletionSummaryRow,"native_delete_metadata_fixture");
    const restrictedMetadata = await deletionMetadata(schemaEditorKey);
    assert(restrictedMetadata.some(r=>r.id===deletionControl.id&&r.fields.tableId==="")&&
      restrictedMetadata.some(r=>r.id===deletionTarget.id&&r.fields.tableId===deletionTable),
      "native_delete_censored_identity_not_retained");
    const deletionPort = await freePort(), deletionBase = `http://127.0.0.1:${deletionPort}`;
    const deletionBridge = startBridge({
      ...bridgeEnvironment({gristBaseUrl,apiKey:schemaEditorKey,documentId,workspaceId,port:deletionPort}),
      MCP_CAPABILITIES:"doc:read,doc.schema:write",GRIST_MAX_READ_RECORDS:"5000"
    });
    try {
      await waitForUrl(`${deletionBase}/healthz`);
      const readDeletionColumns = async (key:string) => (await gristApi(gristBaseUrl,key,
        `${docPath}/tables/_grist_Tables_column/records?hidden=true&limit=5000`) as MetaRecords).records;
      const beforeColumns = await readDeletionColumns(apiKey);
      const targetColumns = beforeColumns.filter(r=>r.fields.parentId===deletionTarget.id&&
        (r.fields.colId==="RemoveA"||r.fields.colId==="RemoveB"));
      const hiddenColumn = beforeColumns.find(r=>r.fields.parentId===deletionControl.id&&r.fields.colId==="Name");
      const preservedName = beforeColumns.find(r=>r.fields.parentId===deletionTarget.id&&r.fields.colId==="Name");
      assert(targetColumns.length===2&&hiddenColumn&&preservedName,"native_delete_columns_fixture");
      const restrictedColumns = await readDeletionColumns(schemaEditorKey);
      assert(restrictedColumns.some(r=>r.id===hiddenColumn.id&&r.fields.parentId===0&&r.fields.colId==="")&&
        targetColumns.every(target=>restrictedColumns.some(r=>r.id===target.id&&
          r.fields.parentId===deletionTarget.id&&r.fields.colId===target.fields.colId)),
        "native_delete_columns_censored_ref_not_retained");
      const columnDeletionPreview=resultJson(await callTool(deletionBase,"grist_change_structure",{
        action:"delete_columns",documentId,tableId:deletionTable,columnIds:["RemoveA","RemoveB"],preview:true
      }),"native_delete_columns_preview");
      assert(isDeepStrictEqual(columnDeletionPreview,{documentId,tableId:deletionTable,preview:true,
        pendingDeletionColumnIds:["RemoveA","RemoveB"]})&&
        isDeepStrictEqual(await readDeletionColumns(apiKey),beforeColumns),"native_delete_columns_preview_changed_schema");
      await callToolExpectError(deletionBase,"grist_change_structure",{
        action:"delete_columns",documentId,tableId:deletionHidden,columnIds:["Name"],preview:true
      });
      const columnsResult = resultJson(await callTool(deletionBase,"grist_change_structure",{
        action:"delete_columns",documentId,tableId:deletionTable,columnIds:["RemoveA","RemoveB"]
      }),"native_delete_columns_restricted_editor");
      assert(isDeepStrictEqual(columnsResult,{tableId:deletionTable,columnIds:["RemoveA","RemoveB"],
        deleted:true,persistedIdentityVerified:true}),"native_delete_columns_restricted_result");
      const afterColumns = await readDeletionColumns(apiKey);
      assert(targetColumns.every(target=>!afterColumns.some(r=>r.id===target.id||
        (r.fields.parentId===deletionTarget.id&&r.fields.colId===target.fields.colId)))&&
        afterColumns.some(r=>isDeepStrictEqual(r,hiddenColumn))&&
        afterColumns.some(r=>isDeepStrictEqual(r,preservedName)),"native_delete_columns_control_or_target_mismatch");
      const tablesBeforePreview=await deletionMetadata(apiKey);
      const tableDeletionPreview=resultJson(await callTool(deletionBase,"grist_change_structure",{
        action:"delete_table",documentId,tableId:deletionTable,preview:true
      }),"native_delete_table_preview");
      assert(isDeepStrictEqual(tableDeletionPreview,{documentId,tableId:deletionTable,preview:true,
        pendingDeletionTableId:deletionTable})&&
        isDeepStrictEqual(await deletionMetadata(apiKey),tablesBeforePreview),"native_delete_table_preview_changed_schema");
      await callToolExpectError(deletionBase,"grist_change_structure",{
        action:"delete_table",documentId,tableId:deletionHidden,preview:true
      });
      const result = resultJson(await callTool(deletionBase,"grist_change_structure",{
        action:"delete_table",documentId,tableId:deletionTable
      }),"native_delete_restricted_editor");
      assert(isDeepStrictEqual(result,{tableId:deletionTable,deleted:true,persistedIdentityVerified:true}),
        "native_delete_restricted_result");
      const deletionAfter = await deletionMetadata(apiKey);
      assert(!deletionAfter.some(r=>r.id===deletionTarget.id||r.id===deletionSummaryRow.id)&&
        !deletionAfter.some(r=>r.fields.tableId===deletionTable)&&
        deletionAfter.some(r=>isDeepStrictEqual(r,deletionControl)),
        "native_delete_target_summary_or_control_mismatch");
    } finally { await stopBridge(deletionBridge); }
    const deletionResource = (await readRetargetResources()).find(r=>r.fields.tableId===deletionHidden);
    assert(deletionResource,"native_delete_hidden_acl_missing");
    await gristApi(gristBaseUrl,apiKey,`${docPath}/apply`,{
      method:"POST",body:JSON.stringify([
        ...(await readNativeAcl()).filter(r=>r.fields.resource===deletionResource.id)
          .map(r=>["RemoveRecord","_grist_ACLRules",r.id]),
        ["RemoveRecord","_grist_ACLResources",deletionResource.id],
        ["RemoveTable",deletionHidden]
      ])
    });
    const priorRules = await readNativeAcl();
    const guardResult = await callTool(bridgeBaseUrl, "grist_change_structure", {
      action: "ensure_owner_schema_guard", documentId, confirmSchemaRestriction: true
    });
    const nativeSchemaGuard = resultJson(guardResult, "native_owner_schema_guard_create") as {
        changed: boolean; persistedDefinitionVerified: boolean;
        effectiveEnforcementVerified: boolean;
      };
    assert(nativeSchemaGuard.changed && nativeSchemaGuard.persistedDefinitionVerified &&
      nativeSchemaGuard.effectiveEnforcementVerified === false,
      "native_schema_guard_created_without_proof");
    const currentRules = await readNativeAcl();
    const nativeGuard = currentRules.filter(rule =>
      rule.fields.aclFormula === "user.Access != OWNER" &&
      rule.fields.permissionsText === "-S");
    assert(nativeGuard.length === 1 &&
      currentRules.length === priorRules.length + 1,
      "native_special_acl_not_uniquely_persisted");
    assert(priorRules.every(original => currentRules.some(row =>
      row.id === original.id && isDeepStrictEqual(row.fields, original.fields))),
      "native_special_acl_modified_other_rules");
    const generalInspection = resultJson(await callTool(bridgeBaseUrl, "grist_inspect", {
      action: "access_rules", documentId
    }), "native_general_policy_observation");
    const generalPolicy = generalInspection.generalPolicy as {
      state: string; nativeRuleObservations: Array<{kind: string; condition: unknown; permissions: {schema?: string} | null}> | null
    };
    assert(generalPolicy?.state === "persisted" && generalPolicy.nativeRuleObservations?.some(rule =>
      rule.kind === "rule" && rule.permissions?.schema === "deny" &&
      JSON.stringify(rule.condition) === JSON.stringify(["NotEq", ["Attr", ["Name", "user"], "Access"], ["Name", "OWNER"]])),
      "native_general_schema_policy_not_observed");
    const repeatedSchemaGuard = resultJson(await callTool(bridgeBaseUrl,
      "grist_change_structure", {
        action: "ensure_owner_schema_guard", documentId, confirmSchemaRestriction: true
      }), "native_owner_schema_guard_idempotent") as { changed: boolean };
    assert(repeatedSchemaGuard.changed === false, "native_schema_guard_repeat_modified_policy");
    const editorAfter = await gristStatus(gristBaseUrl, schemaEditorKey,
      `${docPath}/apply`, schemaWrite("DeniedAfterSchemaGuard"));
    assert(editorAfter === 403, `native_schema_guard_editor_not_denied:${editorAfter}`);
    await probeSchemaWrite("ClientAfterSchemaGuard", false);
    console.log("native client ACL schema permission: allowed and denied operations with Owner controls: PASS");
    await gristApi(gristBaseUrl, apiKey, `${docPath}/apply`,
      schemaWrite("OwnerAfterSchemaGuard"));

    // SeedRule is persisted special metadata, not an effective document grant.
    // Native test-only actions; the public Gia boundary remains read-only.
    await gristApi(gristBaseUrl, apiKey, `${docPath}/apply`, {
      method: "POST", body: JSON.stringify([
        ["AddRecord", "_grist_ACLResources", -71, { tableId: "*SPECIAL", colIds: "SeedRule" }],
        ["AddRecord", "_grist_ACLRules", null, { resource: -71, rulePos: 1000,
          aclFormula: "user.Access == OWNER", permissionsText: "+R" }],
        ["AddRecord", "_grist_ACLRules", null, { resource: -71, rulePos: 1001,
          aclFormula: 'user.Access == OWNER and user.CompatMember.RequiredText == "synthetic-document-policy-private"',
          permissionsText: "+R" }],
        ["AddRecord", "_grist_ACLRules", null, { resource: defaultAclResource.id, rulePos: 1002,
          aclFormula: 'user.Access == OWNER and user.CompatMember.RequiredText == "synthetic-document-policy-private"',
          permissionsText: "+R" }]
      ])
    });
    const specialInspection = resultJson(await callTool(bridgeBaseUrl, "grist_inspect", {
      action: "access_rules", documentId
    }), "native_special_policy_observation");
    const specialPolicy = specialInspection.specialPolicy as {
      resources: Array<{name: string; observation: {state: string;
        nativeRuleObservations: Array<{kind: string; condition: unknown; permissions: {read?: string} | null}> | null}}>
    };
    const seed = specialPolicy?.resources.find(entry => entry.name === "SeedRule")?.observation;
    assert(seed?.state === "persisted" && seed.nativeRuleObservations?.some(rule =>
      rule.kind === "rule" && rule.permissions?.read === "allow" &&
      JSON.stringify(rule.condition) === JSON.stringify(["Eq", ["Attr", ["Name", "user"], "Access"], ["Name", "OWNER"]])),
      "native_seed_policy_not_observed");
    const documentPolicyImpact = resultJson(await callTool(bridgeBaseUrl, "grist_inspect", {
      action: "access_rules", documentId,
      schemaImpact: {kind: "column", tableId: ACL_TABLE_ID, columnId: "RequiredText"}
    }), "native_document_policy_schema_impact").schemaChangeImpact as {
      possibleDocumentPolicyReferences: Array<{resource: string; reason: string; evidence: string}>;
    };
    assert(isDeepStrictEqual(documentPolicyImpact.possibleDocumentPolicyReferences, [
      {resource: "general", reason: "user_attribute_reference", evidence: "persisted_parsed_ast"},
      {resource: "SeedRule", reason: "user_attribute_reference", evidence: "persisted_parsed_ast"}
    ]) && !JSON.stringify(documentPolicyImpact).includes("synthetic-document-policy-private"),
      "native_document_policy_schema_impact_lost_reference_or_leaked_literal");

    // Native formatting is not a rebind: replay an equivalent definition
    // while the general and special rules depend on it; preserve every ACL row.
    const beforeAttributeReplay = await readNativeAcl();
    const originalMember = beforeAttributeReplay.find(row =>
      row.fields.userAttributes === JSON.stringify({
        charId: "Email", lookupColId: "ShareToken",
        name: "CompatMember", tableId: ACL_TABLE_ID
      }, null, 2));
    assert(originalMember, "native_noncanonical_attribute_fixture_missing");
    const memberReplay = resultJson(await callTool(bridgeBaseUrl, "grist_change_structure", {
      action: "access_rule_group", documentId, mode: "replace",
      target: { userAttributeName: "CompatMember" },
      definition: { tableId: ACL_TABLE_ID, lookupColId: "ShareToken",
        source: { kind: "user_property", property: "Email" } }
    }), "native_semantic_attribute_replace");
    assert(memberReplay.changed === false && memberReplay.persistedDefinitionVerified === true &&
      memberReplay.effectiveEnforcementVerified === false &&
      isDeepStrictEqual(await readNativeAcl(), beforeAttributeReplay),
      "native_semantic_attribute_replace_changed_policy");

    // #295: one bounded native batch makes mixed Form/Custom/Grid sections from zero.
    const batchPageResponse = resultJson(await callTool(bridgeBaseUrl, "grist_add_ui", {
      action:"create_page",documentId,tableId:TABLE_ID,name:"Compat Widget Batch"
    }), "native_widget_batch_page") as {page?: {id?:number}};
    const batchPageId = positiveResultId(batchPageResponse.page?.id,"native_widget_batch_page_id");
    await callToolExpectError(bridgeBaseUrl,"grist_add_ui",{
      action:"add_widgets",documentId,pageId:batchPageId,
      widgets:[{tableId:TABLE_ID,type:"record"}]
    });
    const batchResult = resultJson(await callTool(bridgeBaseUrl,"grist_add_ui",{
      action:"add_widgets",documentId,pageId:batchPageId,
      widgets:[
        {tableId:TABLE_ID,type:"record"},
        {tableId:"Compat_Events",type:"form"},
        {tableId:TABLE_ID,type:"custom"}
      ]
    }), "native_widget_batch") as {
      widgets?:Array<{id?:number;type?:string;tableId?:string}>;
      createdWidgetIds?:number[];
    };
    assert(batchResult.widgets?.length===3 &&
      batchResult.createdWidgetIds?.length===3 &&
      new Set(batchResult.createdWidgetIds).size===3 &&
      batchResult.widgets.every((widget,i)=>
        widget.id===batchResult.createdWidgetIds?.[i] &&
        widget.type===["record","form","custom"][i] &&
        widget.tableId===[TABLE_ID,"Compat_Events",TABLE_ID][i]),
      "native_widget_batch_return_mismatch");
    const batchSections = await gristApi(gristBaseUrl,apiKey,
      `/api/docs/${encodeURIComponent(documentId)}/tables/_grist_Views_section/records?hidden=true`) as MetaRecords;
    assert(batchResult.createdWidgetIds.every(sectionId=>
      batchSections.records.some(row=>row.id===sectionId && row.fields.parentId===batchPageId)),
      "native_widget_batch_missing_persisted_sections");

    const originalSections = batchSections.records.filter(row => row.fields.parentId === batchPageId);
    const pageLayoutIntent={
      action: "update_layout", documentId, pageId: batchPageId,
      layout: { root: { kind: "group", children: originalSections.map(row => ({kind: "widget", widgetId: row.id})) } }
    };
    const layoutPreviewBefore=await constructionUiRead();
    const pageLayoutPlanPreview=resultJson(await callTool(bridgeBaseUrl,"grist_change_ui",{...pageLayoutIntent,preview:true}),"native_page_layout_preview");
    assert(isDeepStrictEqual(pageLayoutPlanPreview,{documentId,pageId:batchPageId,preview:true,pendingChange:pageLayoutPlanPreview.pendingChange})&&typeof pageLayoutPlanPreview.pendingChange==="boolean"&&isDeepStrictEqual(await constructionUiRead(),layoutPreviewBefore),"native_page_layout_preview_changed_state");
    const pageLayoutApplied=resultJson(await callTool(bridgeBaseUrl,"grist_change_ui",pageLayoutIntent),"native_page_layout_applied");
    assert(pageLayoutApplied.changed===pageLayoutPlanPreview.pendingChange,"native_page_layout_preview_not_equivalent");
    assert(resultJson(await callTool(bridgeBaseUrl,"grist_change_ui",{...pageLayoutIntent,preview:true}),"native_page_layout_replay_preview").pendingChange===false,"native_page_layout_replay_preview_wrong");
    const readBatchPageLayout = async () => {
      const views = await gristApi(gristBaseUrl, apiKey,
        `${docPath}/tables/_grist_Views/records?hidden=true`) as MetaRecords;
      return views.records.find(row => row.id === batchPageId)?.fields.layoutSpec;
    };
    const guardLayoutBefore=await constructionUiRead();
    const guardLayoutPrior=pageLayoutIntent.layout;
    const guardLayoutChildren=guardLayoutPrior.root.children;
    assert(guardLayoutChildren.length===3,"native_page_layout_guard_fixture");
    const guardLayoutDesired={root:{kind:"group",children:[guardLayoutChildren[1],guardLayoutChildren[0]]},
      collapsedWidgetIds:[guardLayoutChildren[2]!.widgetId]};
    const guardLayoutThird={root:{kind:"group",children:[...guardLayoutChildren].reverse()}};
    const guardLayout={...pageLayoutIntent,layout:guardLayoutDesired,expected:guardLayoutPrior};
    for(const preview of [true,undefined]){
      await callToolExpectError(bridgeBaseUrl,"grist_change_ui",{...guardLayout,expected:guardLayoutThird,...(preview?{preview}:{})});
      assert(isDeepStrictEqual(await constructionUiRead(),guardLayoutBefore),"native_page_layout_guard_conflict_changed");
    }
    const guardLayoutPreview=resultJson(await callTool(bridgeBaseUrl,"grist_change_ui",{...guardLayout,preview:true}),"native_page_layout_guard_preview");
    assert(guardLayoutPreview.pendingChange===true&&isDeepStrictEqual(await constructionUiRead(),guardLayoutBefore),"native_page_layout_guard_preview_changed");
    const guardLayoutApplied=resultJson(await callTool(bridgeBaseUrl,"grist_change_ui",guardLayout),"native_page_layout_guard_apply");
    const guardLayoutAfter=await constructionUiRead();
    const withoutBatchLayout=(snapshot:unknown[])=>snapshot.map((entry,index)=>index===1?
      (entry as MetaRecords).records.map(row=>row.id===batchPageId?{...row,fields:{...row.fields,layoutSpec:undefined}}:row):entry);
    assert(guardLayoutApplied.changed===true&&guardLayoutApplied.persistedPageLayoutVerified===true&&
      isDeepStrictEqual(JSON.parse(String(await readBatchPageLayout())),{
        children:[{leaf:guardLayoutChildren[1]!.widgetId},{leaf:guardLayoutChildren[0]!.widgetId}],
        collapsed:[{leaf:guardLayoutChildren[2]!.widgetId}]} )&&
      isDeepStrictEqual(withoutBatchLayout(guardLayoutAfter),withoutBatchLayout(guardLayoutBefore)),"native_page_layout_guard_apply_wrong");
    const guardLayoutReplay=resultJson(await callTool(bridgeBaseUrl,"grist_change_ui",guardLayout),"native_page_layout_guard_replay");
    assert(guardLayoutReplay.changed===false&&guardLayoutReplay.persistedPageLayoutVerified===true&&
      isDeepStrictEqual(await constructionUiRead(),guardLayoutAfter),"native_page_layout_guard_replay_changed");
    const guardLayoutRestore=resultJson(await callTool(bridgeBaseUrl,"grist_change_ui",{...guardLayout,layout:guardLayoutPrior,expected:guardLayoutDesired}),"native_page_layout_guard_restore");
    assert(guardLayoutRestore.changed===true&&guardLayoutRestore.persistedPageLayoutVerified===true&&
      isDeepStrictEqual(JSON.parse(String(await readBatchPageLayout())),{children:guardLayoutChildren.map(item=>({leaf:item.widgetId}))})&&
      isDeepStrictEqual(withoutBatchLayout(await constructionUiRead()),withoutBatchLayout(guardLayoutBefore)),"native_page_layout_guard_restore_wrong");
    const originalLayout = await readBatchPageLayout();
    assert(typeof originalLayout === "string" && originalLayout.length > 0,
      "native_widget_reconciliation_missing_configured_layout");
    const reconcileWidgets = (widgets: Array<{ tableId: string; type: string }>) =>
      callTool(bridgeBaseUrl, "grist_add_ui", {
        action: "ensure_widgets", documentId, pageId: batchPageId, widgets
      }).then(result => resultJson(result, "native_widget_reconciliation") as {
        changed: boolean; persistedWidgetsVerified: boolean;
        widgets: Array<{ id: number; created: boolean }>;
      });
    const wanted = [{ tableId: TABLE_ID, type: "record" },
      { tableId: TABLE_ID, type: "chart" }, { tableId: TABLE_ID, type: "single" }];
    const beforeWidgetBatchPreview=await constructionUiRead();
    const widgetBatchPreview=resultJson(await callTool(bridgeBaseUrl,"grist_add_ui",{
      action:"ensure_widgets",documentId,pageId:batchPageId,widgets:wanted,preview:true
    }),"native_widget_batch_preview");
    assert(isDeepStrictEqual(widgetBatchPreview,{documentId,pageId:batchPageId,preview:true,
      widgetIds:[batchResult.createdWidgetIds[0],null,null],pendingCreationIndices:[1,2]})&&
      isDeepStrictEqual(await constructionUiRead(),beforeWidgetBatchPreview),"native_widget_batch_preview_preservation");
    const reconciled = await reconcileWidgets(wanted);
    assert(reconciled.changed && reconciled.persistedWidgetsVerified &&
      reconciled.widgets[0]?.id === batchResult.createdWidgetIds[0] &&
      isDeepStrictEqual(reconciled.widgets.map(widget => widget.created), [false, true, true]),
      "native_widget_reconciliation_created_wrong_sections");
    const widgetBatchReplay = await reconcileWidgets(wanted);
    assert(!widgetBatchReplay.changed && widgetBatchReplay.persistedWidgetsVerified &&
      isDeepStrictEqual(widgetBatchReplay.widgets.map(widget => widget.id),
        reconciled.widgets.map(widget => widget.id)) &&
      widgetBatchReplay.widgets.every(widget => !widget.created),
      "native_widget_reconciliation_replay_duplicated_sections");
    const incremental = await reconcileWidgets([...wanted, { tableId: TABLE_ID, type: "detail" }]);
    assert(incremental.changed && incremental.persistedWidgetsVerified &&
      isDeepStrictEqual(incremental.widgets.slice(0, 3).map(widget => widget.id),
        reconciled.widgets.map(widget => widget.id)) &&
      isDeepStrictEqual(incremental.widgets.map(widget => widget.created), [false, false, false, true]),
      "native_widget_reconciliation_incremental_created_wrong_sections");
    // Two independent custom widgets on the same table are a real application
    // shape (#295). This qualifies native sections, not external widget code.
    const customSpec = { tableId: TABLE_ID, type: "custom" };
    const repeatedSpec = [customSpec, { tableId: TABLE_ID, type: "record" }, customSpec];
    const customPair = await reconcileWidgets(repeatedSpec);
    assert(customPair.changed && customPair.persistedWidgetsVerified &&
      customPair.widgets[0]?.id === batchResult.createdWidgetIds[2] &&
      customPair.widgets[1]?.id === batchResult.createdWidgetIds[0] &&
      isDeepStrictEqual(customPair.widgets.map(widget => widget.created), [false, false, true]) &&
      new Set(customPair.widgets.map(widget => widget.id)).size === 3,
      "native_repeated_widget_identity_partial_reconciliation_failed");
    const customReplay = await reconcileWidgets(repeatedSpec);
    assert(!customReplay.changed && customReplay.persistedWidgetsVerified &&
      isDeepStrictEqual(customReplay.widgets.map(widget => widget.id),
        customPair.widgets.map(widget => widget.id)),
      "native_repeated_widget_identity_replay_failed");
    await callToolExpectError(bridgeBaseUrl, "grist_add_ui", {
      action: "ensure_widgets", documentId, pageId: batchPageId,
      widgets: [customSpec, { tableId: TABLE_ID, type: "record" }]
    });
    assert(!(await reconcileWidgets(repeatedSpec)).changed,
      "native_repeated_widget_identity_excess_changed_state");
    const duplicatePage = resultJson(await callTool(bridgeBaseUrl, "grist_add_ui", {
      action: "ensure_page", documentId, tableId: TABLE_ID, name: "Compat Repeated Widgets"
    }), "native_repeated_widget_page") as {page: {id: number}};
    const ensurePair = async () => resultJson(await callTool(bridgeBaseUrl, "grist_add_ui", {
      action: "ensure_widgets", documentId, pageId: duplicatePage.page.id,
      widgets: [customSpec, customSpec]
    }), "native_repeated_widget_pair") as {
      changed: boolean; persistedWidgetsVerified: boolean;
      widgets: Array<{id:number;created:boolean}>;
    };
    const createdPair = await ensurePair();
    const replayPair = await ensurePair();
    assert(createdPair.changed && createdPair.persistedWidgetsVerified &&
      createdPair.widgets.length === 2 && createdPair.widgets.every(widget => widget.created) &&
      new Set(createdPair.widgets.map(widget => widget.id)).size === 2 &&
      !replayPair.changed && replayPair.persistedWidgetsVerified &&
      isDeepStrictEqual(replayPair.widgets.map(widget => widget.id),
        createdPair.widgets.map(widget => widget.id)),
      "native_repeated_widget_identity_from_empty_failed");
    assert(await readBatchPageLayout() === originalLayout,
      "native_widget_reconciliation_overwrote_page_layout");

    // Native value formatting oracle: a disposable document with one synthetic row.
    {
      const formatDoc=createdDocumentId(resultJson(await callTool(bridgeBaseUrl,"grist_add_structure",{
        action:"create_document",workspaceId,name:"Compatibility Scalar Formats"}),"native_format_doc"),"create_document");
      const formatTarget={documentId:formatDoc,tableId:"Formats"};
      await callTool(bridgeBaseUrl,"grist_add_structure",{
        action:"ensure_tables",documentId:formatDoc,tables:[{id:"Formats",columns:[
          {id:"Rate",fields:{type:"Numeric",isFormula:false}},{id:"Year",fields:{type:"Date",isFormula:false}},
          {id:"Moment",fields:{type:"DateTime:Europe/Paris",isFormula:false}},{id:"Count",fields:{type:"Int",isFormula:false}},
          {id:"Balance",fields:{type:"Numeric",isFormula:false}}
        ]}]
      });
      await callTool(bridgeBaseUrl,"grist_change_structure",{action:"update_document",documentId:formatDoc,update:{locale:"en-US"}});
      await callTool(bridgeBaseUrl,"grist_add_records",{...formatTarget,records:[{fields:{
        Rate:0.25,Year:1735689600,Moment:1735689600,Count:7,Balance:-12.5}}]});
      const docPath="/api/docs/"+encodeURIComponent(formatDoc);
      const readValues=()=>gristApi(gristBaseUrl,apiKey,docPath+"/tables/Formats/records") as Promise<MetaRecords>;
      const before=await readValues();
      const readFormatColumns=()=>gristApi(gristBaseUrl,apiKey,docPath+"/tables/Formats/columns");
      const specs=[{columnId:"Rate",update:{numMode:"percent",decimals:1,maxDecimals:1}},
        {columnId:"Year",update:{dateFormat:"YYYY"}},{columnId:"Moment",update:{dateFormat:"YYYY-MM-DD",timeFormat:"HH:mm"}},
        {columnId:"Count",update:{numMode:"decimal",decimals:0,maxDecimals:0}},
        {columnId:"Balance",update:{numMode:"currency",currency:"EUR",numSign:"parens",decimals:2,maxDecimals:2}}];
      for(const spec of specs) {
        const request={...formatTarget,action:"patch_format_options",...spec};
        const beforePreview=await readFormatColumns();
        const preview=resultJson(await callTool(bridgeBaseUrl,"grist_change_structure",{...request,preview:true}),"native_common_format_preview");
        assert(isDeepStrictEqual(preview,{...formatTarget,columnId:spec.columnId,source:"column",preview:true,pendingChange:true})&&
          isDeepStrictEqual(await readFormatColumns(),beforePreview),"native_common_format_preview_changed_state");
        const changed=resultJson(await callTool(bridgeBaseUrl,"grist_change_structure",request),"native_format_change");
        const noChange=resultJson(await callTool(bridgeBaseUrl,"grist_change_structure",{...request,preview:true}),"native_common_format_preview_noop");
        assert(noChange.pendingChange===false&&noChange.preview===true,"native_common_format_preview_noop_wrong");
        const replay=resultJson(await callTool(bridgeBaseUrl,"grist_change_structure",request),"native_format_replay");
        assert(changed.changed===true&&changed.persistedOptionsVerified===true&&replay.changed===false,
          "native_format_not_reconciled");
        const observed=resultJson(await callTool(bridgeBaseUrl,"grist_inspect",{
          ...formatTarget,action:"format_options",columnId:spec.columnId}),"native_format_inspection");
        assert(observed.status==="observed"&&Object.entries(spec.update).every(([key,value])=>
          (observed.format as Record<string,unknown>)[key]===value),"native_format_observation_wrong");
      }
      assert(isDeepStrictEqual((await readValues()).records,before.records),"native_format_changed_values");
      const exportCsv=async(query:string)=>{
        const response=await fetch(new URL(docPath+"/download/csv?"+query,gristBaseUrl),{
          headers:{Authorization:"Bearer "+apiKey},signal:AbortSignal.timeout(20_000)});
        assert(response.ok,"native_format_export_failed_"+response.status);
        return (await response.text()).replace(/^\uFEFF/,"").trim().split(/\r?\n/);
      };
      const commonCsv=await exportCsv("tableId=Formats");
      assert(commonCsv.length===2&&commonCsv[1]==="25.0%,2025,2025-01-01 01:00,7,(€12.50)",
        "native_common_format_csv_wrong_"+JSON.stringify(commonCsv));
      const page=resultJson(await callTool(bridgeBaseUrl,"grist_add_ui",{
        action:"create_page",...formatTarget,name:"Local format"}),"native_format_page") as {page:{id:number}};
      const widget=resultJson(await callTool(bridgeBaseUrl,"grist_add_ui",{
        action:"add_widget",...formatTarget,pageId:page.page.id,type:"record"}),"native_format_widget") as {widget:{id:number}};
      const target={...formatTarget,columnId:"Rate",widgetId:widget.widget.id};
      const inherited=resultJson(await callTool(bridgeBaseUrl,"grist_inspect",{...target,action:"format_options"}),"native_format_inherited");
      assert(inherited.source==="column"&&inherited.status==="observed","native_format_inheritance_wrong");
      await callToolExpectError(bridgeBaseUrl,"grist_change_structure",{...target,action:"patch_format_options",update:{numMode:"decimal"}});
      const commonMeta=await gristApi(gristBaseUrl,apiKey,docPath+"/tables/Formats/columns") as
        {columns:Array<{id:string;fields:{colRef:number;widgetOptions:string}}>};
      const ref=commonMeta.columns.find(c=>c.id==="Rate")!.fields.colRef;
      const fields=await gristApi(gristBaseUrl,apiKey,docPath+"/tables/_grist_Views_section_field/records?hidden=true") as MetaRecords;
      const field=fields.records.find(r=>r.fields.parentId===widget.widget.id&&r.fields.colRef===ref);
      assert(field,"native_format_field_missing");
      const sourceRequest={...target,action:"set_field_presentation_source",change:{source:"field"}};
      const inheritedSource=resultJson(await callTool(bridgeBaseUrl,"grist_inspect",{
        ...target,action:"field_presentation_source"}),"native_field_source_before");
      assert(inheritedSource.source==="column"&&inheritedSource.transitionSupported===true,"native_field_source_before_wrong");
      const separate=resultJson(await callTool(bridgeBaseUrl,"grist_change_structure",sourceRequest),"native_separate_field");
      const separateReplay=resultJson(await callTool(bridgeBaseUrl,"grist_change_structure",sourceRequest),"native_separate_field_replay");
      assert(separate.changed===true&&separate.persistedOptionsVerified===true&&separateReplay.changed===false,
        "native_field_source_not_reconciled");
      const separateObservation=resultJson(await callTool(bridgeBaseUrl,"grist_inspect",{
        ...target,action:"format_options"}),"native_separate_format");
      assert(separateObservation.source==="field"&&isDeepStrictEqual(separateObservation.format,
        {numMode:"percent",decimals:1,maxDecimals:1}),"native_separate_format_copy_wrong");
      assert(isDeepStrictEqual(await exportCsv("viewSection="+widget.widget.id),commonCsv),"native_separate_changed_format");
      const localPatch={...target,action:"patch_format_options",update:{numMode:"decimal",decimals:2,maxDecimals:2}};
      const local=resultJson(await callTool(bridgeBaseUrl,"grist_change_structure",localPatch),"native_format_local");
      const repeated=resultJson(await callTool(bridgeBaseUrl,"grist_change_structure",localPatch),"native_format_local_replay");
      assert(local.changed===true&&local.source==="field"&&repeated.changed===false,"native_format_local_not_verified");
      const localCsv=await exportCsv("viewSection="+widget.widget.id);
      assert(localCsv.length===2&&localCsv[1]==="0.25,2025,2025-01-01 01:00,7,(€12.50)",
        "native_local_format_csv_wrong_"+JSON.stringify(localCsv));
      assert(isDeepStrictEqual(await exportCsv("tableId=Formats"),commonCsv)&&
        isDeepStrictEqual((await readValues()).records,before.records),"native_local_format_changed_common_or_values");
      await callToolExpectError(bridgeBaseUrl,"grist_change_structure",{...sourceRequest,change:{source:"column"}});
      const revertRequest={...sourceRequest,change:{source:"column",confirmDiscardLocal:true}};
      const reverted=resultJson(await callTool(bridgeBaseUrl,"grist_change_structure",revertRequest),"native_revert_field");
      const revertReplay=resultJson(await callTool(bridgeBaseUrl,"grist_change_structure",revertRequest),"native_revert_field_replay");
      assert(reverted.changed===true&&reverted.source==="column"&&revertReplay.changed===false,
        "native_field_revert_not_reconciled");
      assert(isDeepStrictEqual(await exportCsv("viewSection="+widget.widget.id),commonCsv)&&
        isDeepStrictEqual((await readValues()).records,before.records),"native_revert_changed_common_or_values");
      const scientific={...formatTarget,action:"patch_format_options",columnId:"Balance",
        update:{numMode:"scientific",currency:null,numSign:null,decimals:2,maxDecimals:2}};
      const scientificChanged=resultJson(await callTool(bridgeBaseUrl,"grist_change_structure",scientific),"native_scientific_format");
      assert(scientificChanged.changed===true&&scientificChanged.persistedOptionsVerified===true,
        "native_scientific_format_not_verified");
      const scientificCsv=await exportCsv("tableId=Formats");
      assert(scientificCsv[1]==="25.0%,2025,2025-01-01 01:00,7,-1.25E1",
        "native_scientific_format_csv_wrong_"+JSON.stringify(scientificCsv));
      const scientificObserved=resultJson(await callTool(bridgeBaseUrl,"grist_inspect",{
        ...formatTarget,columnId:"Balance",action:"format_options"}),"native_scientific_format_inspected");
      assert(isDeepStrictEqual(scientificObserved.format,{numMode:"scientific",decimals:2,maxDecimals:2}),
        "native_numeric_overrides_not_cleared");
      assert(isDeepStrictEqual((await readValues()).records,before.records),"native_scientific_format_changed_values");
      await callTool(bridgeBaseUrl,"grist_change_structure",{...formatTarget,action:"patch_style_rules",columnId:"Rate",
        patch:{kind:"append",conditionFormula:"$Rate > 0",style:{fontBold:true}}});
      await qualifyCombinedPresentation({...formatTarget,columnId:"Rate"});
      const commonAppearance={...formatTarget,columnId:"Rate",action:"patch_appearance_options",
        update:{textColor:"#123456",fillColor:"#ABCDEF",fontBold:true,headerFillColor:"#112233",wrap:true,alignment:"center"}};
      const appearanceFirst=resultJson(await callTool(bridgeBaseUrl,"grist_change_structure",commonAppearance),"native_base_appearance");
      const appearanceReplay=resultJson(await callTool(bridgeBaseUrl,"grist_change_structure",commonAppearance),"native_base_appearance_replay");
      assert(appearanceFirst.changed===true&&appearanceFirst.persistedOptionsVerified===true&&appearanceReplay.changed===false,
        "native_base_appearance_not_reconciled");
      const appearanceRequest={...formatTarget,columnId:"Rate",action:"appearance_options"};
      const commonAppearanceState=resultJson(await callTool(bridgeBaseUrl,"grist_inspect",appearanceRequest),"native_base_appearance_inspected");
      assert(isDeepStrictEqual(commonAppearanceState.appearance,commonAppearance.update),"native_base_appearance_wrong");
      const combinedCommon={...formatTarget,columnId:"Rate",action:"patch_presentation_options",
        format:{decimals:2,maxDecimals:2},appearance:{alignment:"right"}};
      const combinedBefore=await readFormatColumns();
      const guardedCommon={...combinedCommon,expected:{format:{decimals:1,maxDecimals:1},appearance:{alignment:"center"}}};
      const conflictingCommon={...guardedCommon,expected:{format:{decimals:0,maxDecimals:0},appearance:{alignment:"center"}}};
      for(const preview of [false,true]){
        await callToolExpectError(bridgeBaseUrl,"grist_change_structure",{...conflictingCommon,...(preview?{preview:true}:{})});
        assert(isDeepStrictEqual(await readFormatColumns(),combinedBefore),"native_expected_common_conflict_changed_state");
      }
      const combinedPreview=resultJson(await callTool(bridgeBaseUrl,"grist_change_structure",{...guardedCommon,preview:true}),"native_combined_common_preview");
      assert(combinedPreview.pendingChange===true&&isDeepStrictEqual(await readFormatColumns(),combinedBefore),
        "native_combined_common_preview_changed_state");
      const combinedChanged=resultJson(await callTool(bridgeBaseUrl,"grist_change_structure",guardedCommon),"native_combined_common_write");
      const combinedReplay=resultJson(await callTool(bridgeBaseUrl,"grist_change_structure",guardedCommon),"native_combined_common_replay");
      const combinedObserved=resultJson(await callTool(bridgeBaseUrl,"grist_inspect",{
        ...formatTarget,columnId:"Rate",action:"presentation_options"}),"native_combined_common_observed");
      assert(combinedChanged.changed===true&&combinedChanged.persistedOptionsVerified===true&&combinedReplay.changed===false&&
        (combinedObserved.formatOptions as {format:{decimals:number}}).format.decimals===2&&
        (combinedObserved.appearanceOptions as {appearance:{alignment:string}}).appearance.alignment==="right",
        "native_combined_common_not_reconciled");
      await callTool(bridgeBaseUrl,"grist_change_structure",{...combinedCommon,format:{decimals:1,maxDecimals:1},appearance:{alignment:"center"}});
      assert(isDeepStrictEqual(await readFormatColumns(),combinedBefore),"native_combined_common_restore_changed_metadata");
      const commonStylesRequest={...formatTarget,columnId:"Rate",action:"style_rules"};
      const commonStyles=resultJson(await callTool(bridgeBaseUrl,"grist_inspect",commonStylesRequest),"native_common_style_before_detach");
      const inheritedRules=resultJson(await callTool(bridgeBaseUrl,"grist_inspect",{
        ...target,action:"field_presentation_source"}),"native_field_source_with_inherited_rules");
      assert(inheritedRules.source==="column"&&inheritedRules.transitionSupported===true&&
        inheritedRules.commonRuleCount===1&&inheritedRules.separationRequiresExcludeInheritedRules===true,
        "native_field_rule_transition_not_qualified");
      await callToolExpectError(bridgeBaseUrl,"grist_change_structure",sourceRequest);
      const detachRequest={...sourceRequest,change:{source:"field",confirmExcludeInheritedRules:true}};
      const detached=resultJson(await callTool(bridgeBaseUrl,"grist_change_structure",detachRequest),"native_detach_rules");
      const detachReplay=resultJson(await callTool(bridgeBaseUrl,"grist_change_structure",detachRequest),"native_detach_rules_replay");
      assert(detached.changed===true&&detached.source==="field"&&detachReplay.changed===false,"native_detach_rules_not_reconciled");
      const fieldAppearanceRequest={...target,action:"appearance_options"};
      const detachedAppearance=resultJson(await callTool(bridgeBaseUrl,"grist_inspect",fieldAppearanceRequest),"native_detached_base_appearance");
      assert(detachedAppearance.source==="field"&&isDeepStrictEqual(detachedAppearance.appearance,commonAppearance.update),
        "native_detached_base_appearance_not_copied");
      await qualifyCombinedPresentation(target);
      const localAppearance={...target,action:"patch_appearance_options",update:{fontBold:false,headerFillColor:null,wrap:false}};
      const readFormatFields=()=>gristApi(gristBaseUrl,apiKey,docPath+"/tables/_grist_Views_section_field/records?hidden=true");
      const beforeAppearancePreview=await readFormatFields(),beforeAppearanceColumns=await readFormatColumns();
      const appearancePreview=resultJson(await callTool(bridgeBaseUrl,"grist_change_structure",{...localAppearance,preview:true}),"native_local_appearance_preview");
      assert(isDeepStrictEqual(appearancePreview,{...target,source:"field",preview:true,pendingChange:true})&&
        isDeepStrictEqual(await readFormatFields(),beforeAppearancePreview)&&
        isDeepStrictEqual(await readFormatColumns(),beforeAppearanceColumns),"native_local_appearance_preview_changed_state");
      const combinedLocal={...target,action:"patch_presentation_options",format:{decimals:2,maxDecimals:2},appearance:localAppearance.update,
        expected:{format:{decimals:1,maxDecimals:1},appearance:{fontBold:true,headerFillColor:"#112233",wrap:true}}};
      const conflictingLocal={...combinedLocal,expected:{...combinedLocal.expected,appearance:{fontBold:true,headerFillColor:"#FFFFFF",wrap:true}}};
      for(const preview of [false,true]){
        await callToolExpectError(bridgeBaseUrl,"grist_change_structure",{...conflictingLocal,...(preview?{preview:true}:{})});
        assert(isDeepStrictEqual(await readFormatFields(),beforeAppearancePreview)&&
          isDeepStrictEqual(await readFormatColumns(),beforeAppearanceColumns),"native_expected_local_conflict_changed_state");
      }
      const combinedLocalPreview=resultJson(await callTool(bridgeBaseUrl,"grist_change_structure",{...combinedLocal,preview:true}),"native_combined_local_preview");
      assert(isDeepStrictEqual(combinedLocalPreview,{...target,source:"field",preview:true,pendingChange:true})&&
        isDeepStrictEqual(await readFormatFields(),beforeAppearancePreview)&&
        isDeepStrictEqual(await readFormatColumns(),beforeAppearanceColumns),"native_combined_local_preview_changed_state");
      const localAppearanceFirst=resultJson(await callTool(bridgeBaseUrl,"grist_change_structure",combinedLocal),"native_local_base_appearance");
      const combinedLocalAfter=await readFormatFields();
      const combinedLocalNoopPreview=resultJson(await callTool(bridgeBaseUrl,"grist_change_structure",{...combinedLocal,preview:true}),"native_expected_local_noop_preview");
      assert(isDeepStrictEqual(combinedLocalNoopPreview,{...target,source:"field",preview:true,pendingChange:false})&&
        isDeepStrictEqual(await readFormatFields(),combinedLocalAfter),"native_expected_local_noop_preview_changed_state");
      const combinedLocalReplay=resultJson(await callTool(bridgeBaseUrl,"grist_change_structure",combinedLocal),"native_combined_local_replay");
      assert(localAppearanceFirst.persistedOptionsVerified===true&&combinedLocalReplay.changed===false&&
        combinedLocalReplay.persistedOptionsVerified===true&&isDeepStrictEqual(await readFormatFields(),combinedLocalAfter),
        "native_combined_local_replay_changed_state");
      const combinedLocalObserved=resultJson(await callTool(bridgeBaseUrl,"grist_inspect",{...target,action:"presentation_options"}),"native_combined_local_observed");
      assert(combinedLocalObserved.source==="field"&&
        (combinedLocalObserved.formatOptions as {format:{decimals:number;maxDecimals:number}}).format.decimals===2&&
        (combinedLocalObserved.formatOptions as {format:{decimals:number;maxDecimals:number}}).format.maxDecimals===2&&
        isDeepStrictEqual(await readFormatColumns(),beforeAppearanceColumns),"native_combined_local_not_preserved");
      const localAppearanceReplay=resultJson(await callTool(bridgeBaseUrl,"grist_change_structure",localAppearance),"native_local_base_appearance_replay");
      assert(localAppearanceFirst.changed===true&&localAppearanceReplay.changed===false,"native_local_base_appearance_not_reconciled");
      const localAppearanceState=resultJson(await callTool(bridgeBaseUrl,"grist_inspect",fieldAppearanceRequest),"native_local_base_appearance_inspected");
      assert(isDeepStrictEqual(localAppearanceState.appearance,{textColor:"#123456",fillColor:"#ABCDEF",fontBold:false,
        wrap:false,alignment:"center"}),"native_local_base_appearance_wrong");
      const fieldStylesRequest={...target,action:"style_rules"};
      const styleRowIds=before.records.map(row=>row.id);
      const detachedStyles=resultJson(await callTool(bridgeBaseUrl,"grist_inspect",fieldStylesRequest),"native_detached_styles");
      assert(detachedStyles.source==="field"&&Array.isArray(detachedStyles.rules)&&detachedStyles.rules.length===0,
        "native_detach_rules_aliased_helpers");
      const noRules=resultJson(await callTool(bridgeBaseUrl,"grist_inspect",{
        ...fieldStylesRequest,recordIds:styleRowIds}),"native_detached_calculation").calculation as {status:string;source:string};
      assert(noRules.status==="no_rules"&&noRules.source==="field","native_detached_rule_effect_wrong");
      const localStylePatch={...target,action:"patch_style_rules",patch:{kind:"append",conditionFormula:"$Rate > 1",style:{fontItalic:true}}};
      await callTool(bridgeBaseUrl,"grist_change_structure",localStylePatch);
      const localStyleState=resultJson(await callTool(bridgeBaseUrl,"grist_inspect",fieldStylesRequest),"native_independent_styles");
      assert(localStyleState.source==="field"&&Array.isArray(localStyleState.rules)&&localStyleState.rules.length===1&&
        localStyleState.rules[0]?.conditionFormula==="$Rate > 1","native_local_style_not_independent");
      const localCalculation=resultJson(await callTool(bridgeBaseUrl,"grist_inspect",{
        ...fieldStylesRequest,recordIds:styleRowIds}),"native_local_style_calculation").calculation as
        {status:string;source:string;rows:Array<{results:string[]}>};
      assert(localCalculation.status==="observed"&&localCalculation.source==="field"&&
        isDeepStrictEqual(localCalculation.rows.map(row=>row.results),[["false"]]),"native_local_style_effect_wrong");
      await callToolExpectError(bridgeBaseUrl,"grist_change_structure",revertRequest);
      await callTool(bridgeBaseUrl,"grist_change_structure",{...localStylePatch,patch:{kind:"remove",conditionFormula:"$Rate > 1",confirmRemoveRule:true}});
      const restoredOwner=resultJson(await callTool(bridgeBaseUrl,"grist_change_structure",revertRequest),"native_restore_inherited_styles");
      assert(restoredOwner.changed===true&&restoredOwner.source==="column","native_restore_inherited_styles_failed");
      const restoredStyles=resultJson(await callTool(bridgeBaseUrl,"grist_inspect",fieldStylesRequest),"native_restored_styles");
      const inheritedStyleState=restoredStyles.inherited as {rules:unknown;persistedStyleVerified:boolean};
      assert(restoredStyles.source==="column"&&inheritedStyleState?.persistedStyleVerified===true&&
        isDeepStrictEqual(inheritedStyleState.rules,commonStyles.rules),"native_inherited_style_not_restored");
      const inheritedCalculation=resultJson(await callTool(bridgeBaseUrl,"grist_inspect",{
        ...fieldStylesRequest,recordIds:styleRowIds}),"native_restored_style_calculation").calculation as
        {status:string;source:string;rows:Array<{results:string[]}>};
      assert(inheritedCalculation.status==="observed"&&inheritedCalculation.source==="column"&&
        isDeepStrictEqual(inheritedCalculation.rows.map(row=>row.results),[["true"]]),"native_restored_rule_effect_wrong");
      const restoredAppearance=resultJson(await callTool(bridgeBaseUrl,"grist_inspect",fieldAppearanceRequest),"native_inherited_base_appearance_restored");
      assert(restoredAppearance.source==="column"&&isDeepStrictEqual(restoredAppearance.appearance,commonAppearance.update),
        "native_inherited_base_appearance_wrong");
      const preservedAppearance=resultJson(await callTool(bridgeBaseUrl,"grist_inspect",appearanceRequest),"native_base_appearance_preserved");
      assert(isDeepStrictEqual(preservedAppearance,commonAppearanceState),"native_common_base_appearance_changed");
      const preservedStyles=resultJson(await callTool(bridgeBaseUrl,"grist_inspect",commonStylesRequest),"native_common_style_preserved");
      assert(isDeepStrictEqual(preservedStyles,commonStyles)&&isDeepStrictEqual((await readValues()).records,before.records),
        "native_detach_changed_common_rules_or_values");
    }

    // Native saved relative-date filter oracle on a disposable bounded fixture.
    {
      const filterDoc=createdDocumentId(resultJson(await callTool(bridgeBaseUrl,"grist_add_structure",{
        action:"create_document",workspaceId,name:"Compatibility Relative Dates"}),"native_relative_filter_doc"),"create_document");
      const dateTarget={documentId:filterDoc,tableId:"Dates"};
      await callTool(bridgeBaseUrl,"grist_add_structure",{
        action:"ensure_tables",documentId:filterDoc,tables:[{id:"Dates",columns:[
          {id:"Marker",fields:{type:"Text",isFormula:false}},{id:"Day",fields:{type:"Date",isFormula:false}},
          {id:"Moment",fields:{type:"DateTime:Europe/Paris",isFormula:false}}
        ]}]
      });
      const today=Math.floor(Date.now()/86400000)*86400;
      await callTool(bridgeBaseUrl,"grist_add_records",{...dateTarget,records:[
        {fields:{Marker:"Past",Day:today-10*86400,Moment:today-10*86400+43200}},
        {fields:{Marker:"Near",Day:today,Moment:today+43200}},
        {fields:{Marker:"Future",Day:today+10*86400,Moment:today+10*86400+43200}}
      ]});
      const page=resultJson(await callTool(bridgeBaseUrl,"grist_add_ui",{
        action:"create_page",...dateTarget,name:"Relative dates"}),"native_relative_filter_page") as {page:{id:number}};
      const widget=resultJson(await callTool(bridgeBaseUrl,"grist_add_ui",{
        action:"add_widget",...dateTarget,pageId:page.page.id,type:"record"}),"native_relative_filter_widget") as {widget:{id:number}};
      const pageTarget={documentId:filterDoc,pageId:page.page.id,widgetId:widget.widget.id};
      const patchFilters=(filters:unknown[])=>callTool(bridgeBaseUrl,"grist_change_ui",{
        ...pageTarget,action:"update_widget",update:{filters}});
      const docPath="/api/docs/"+encodeURIComponent(filterDoc);
      const readValues=()=>gristApi(gristBaseUrl,apiKey,docPath+"/tables/Dates/records");
      const before=await readValues();
      const markers=async()=>{
        const response=await fetch(new URL(docPath+"/download/csv?viewSection="+widget.widget.id,gristBaseUrl),{
          headers:{Authorization:"Bearer "+apiKey},signal:AbortSignal.timeout(20_000)});
        assert(response.ok,"native_relative_filter_export_failed_"+response.status);
        return (await response.text()).replace(/^\uFEFF/,"").trim().split(/\r?\n/).slice(1).map(line=>line.split(",")[0]).sort();
      };
      const min=[{quantity:-2,unit:"day"}],max=[{quantity:2,unit:"day"}];
      const request={columnId:"Day",mode:"range",min,max,pinned:false};
      await patchFilters([request]);
      const nativeBefore=await gristApi(gristBaseUrl,apiKey,docPath+"/tables/_grist_Filters/records?hidden=true");
      await patchFilters([request]);
      assert(isDeepStrictEqual(await gristApi(gristBaseUrl,apiKey,docPath+"/tables/_grist_Filters/records?hidden=true"),nativeBefore),
        "native_relative_filter_replay_changed_record");
      assert(isDeepStrictEqual(await markers(),["Near"]),"native_relative_date_selection_wrong");
      await patchFilters([{columnId:"Day",mode:"remove"},{columnId:"Moment",mode:"range",min,max}]);
      assert(isDeepStrictEqual(await markers(),["Near"]),"native_relative_datetime_selection_wrong");
      await patchFilters([{columnId:"Moment",mode:"remove"},{columnId:"Day",mode:"range",
        min:[{quantity:-1,unit:"year"},{quantity:1,unit:"day"}],max}]);
      assert(isDeepStrictEqual(await markers(),["Near","Past"]),"native_relative_two_period_selection_wrong");
      await callToolExpectError(bridgeBaseUrl,"grist_change_ui",{...pageTarget,action:"update_widget",
        update:{filters:[{columnId:"Marker",mode:"range",min}]}});
      await patchFilters([{columnId:"Day",mode:"remove"}]);
      assert(isDeepStrictEqual(await markers(),["Future","Near","Past"])&&isDeepStrictEqual(await readValues(),before),
        "native_relative_filter_removed_or_values_wrong");
      // A valid native relative range outside Gia's finite quantity bound
      // remains protected, not silently deleted or rewritten by other patches.
      await patchFilters([{columnId:"Moment",mode:"range",min,max}]);
      const nativeFilters=async()=>await gristApi(gristBaseUrl,apiKey,docPath+"/tables/_grist_Filters/records?hidden=true") as MetaRecords;
      const momentFilter=(await nativeFilters()).records.find(row=>row.fields.viewSectionRef===widget.widget.id);
      assert(momentFilter,"native_protected_filter_missing");
      await gristApi(gristBaseUrl,apiKey,docPath+"/apply",{method:"POST",body:JSON.stringify([
        ["UpdateRecord","_grist_Filters",momentFilter.id,{filter:JSON.stringify({min:[{quantity:-4000,unit:"day"}],max})}]
      ])});
      const protectedBefore=(await nativeFilters()).records.find(row=>row.id===momentFilter.id);
      assert(protectedBefore&&isDeepStrictEqual(await markers(),["Near","Past"]),"native_protected_filter_fixture_wrong");
      const protectedProjection=resultJson(await callTool(bridgeBaseUrl,"grist_change_ui",{
        ...pageTarget,action:"update_widget",update:{filters:[request]}}),"native_protected_neighbor_update") as
        {widget:{filters:unknown[];protectedFilterColumnIds:string[];filtersNormalizationIncomplete:boolean}};
      assert(protectedProjection.widget.filtersNormalizationIncomplete===true&&
        isDeepStrictEqual(protectedProjection.widget.protectedFilterColumnIds,["Moment"])&&
        !JSON.stringify(protectedProjection).includes("-4000"),"native_protected_filter_projection_wrong");
      const filterGuardBefore=await nativeFilters();
      const guardDesired={...request,min:[{quantity:-20,unit:"day"}]};
      const filterGuard={...pageTarget,action:"update_widget",update:{filters:[guardDesired],expectedFilters:[request]}};
      for(const preview of [true,undefined]){
        await callToolExpectError(bridgeBaseUrl,"grist_change_ui",{...filterGuard,
          ...(preview?{preview}:{}),update:{...filterGuard.update,expectedFilters:[{columnId:"Day",mode:"remove"}]}});
      }
      const filterPreview=resultJson(await callTool(bridgeBaseUrl,"grist_change_ui",{...filterGuard,preview:true}),"native_filter_guard_preview");
      assert(filterPreview.pendingNativeDispatch===true&&isDeepStrictEqual(await nativeFilters(),filterGuardBefore),
        "native_filter_guard_preview_dispatched");
      const appliedFilter=resultJson(await callTool(bridgeBaseUrl,"grist_change_ui",filterGuard),"native_filter_guard_apply");
      const filterGuardAfter=await nativeFilters();
      assert(appliedFilter.changed===true&&appliedFilter.persistedFiltersVerified===true&&appliedFilter.nativeSelectionQualified===false&&
        isDeepStrictEqual(filterGuardAfter.records.find(row=>row.id===momentFilter.id),protectedBefore)&&
        !isDeepStrictEqual(filterGuardAfter,filterGuardBefore)&&isDeepStrictEqual(await markers(),["Near","Past"]),
        "native_filter_guard_effect_or_preservation_wrong");
      const replayFilter=resultJson(await callTool(bridgeBaseUrl,"grist_change_ui",filterGuard),"native_filter_guard_replay");
      assert(replayFilter.changed===false&&replayFilter.persistedFiltersVerified===true&&
        isDeepStrictEqual(await nativeFilters(),filterGuardAfter),"native_filter_guard_replay_dispatched");
      await callTool(bridgeBaseUrl,"grist_change_ui",{...filterGuard,update:{filters:[request],expectedFilters:[guardDesired]}});
      assert(isDeepStrictEqual(await nativeFilters(),filterGuardBefore)&&isDeepStrictEqual(await markers(),["Near"]),
        "native_filter_guard_restore_failed");
      await callTool(bridgeBaseUrl,"grist_add_structure",{
        action:"ensure_tables",documentId:filterDoc,tables:[{id:"OtherDates",columns:[
          {id:"Moment",fields:{type:"DateTime:Europe/Paris",isFormula:false}}
        ]}]
      });
      const otherWidget=resultJson(await callTool(bridgeBaseUrl,"grist_add_ui",{
        action:"add_widget",documentId:filterDoc,pageId:page.page.id,tableId:"OtherDates",type:"record"
      }),"native_incoming_same_name_widget") as {widget:{id:number}};
      for(const widgetId of [widget.widget.id,otherWidget.widget.id]) await callTool(bridgeBaseUrl,"grist_change_ui",{
        action:"update_widget",documentId:filterDoc,pageId:page.page.id,widgetId,
        update:{sort:[{columnId:"Moment",direction:"asc"}]}
      });
      const fieldPrior=["Marker","Day","Moment"],fieldDesired=["Moment","Marker","Day"];
      const fieldOrder=(ids:string[])=>ids.map(columnId=>({columnId}));
      await callTool(bridgeBaseUrl,"grist_change_ui",{...pageTarget,action:"update_widget",update:{visibleFields:fieldOrder(fieldPrior)}});
      const fieldNative=async()=>await gristApi(gristBaseUrl,apiKey,docPath+"/tables/_grist_Views_section_field/records?hidden=true") as MetaRecords;
      const fieldBefore=await fieldNative(),fieldFiltersBefore=await nativeFilters();
      const fieldGuard={...pageTarget,action:"update_widget",update:{visibleFields:fieldOrder(fieldDesired),expectedVisibleFieldOrder:fieldPrior}};
      for(const preview of [true,undefined]){
        await callToolExpectError(bridgeBaseUrl,"grist_change_ui",{...fieldGuard,...(preview?{preview}:{}),
          update:{...fieldGuard.update,expectedVisibleFieldOrder:["Day","Marker","Moment"]}});
      }
      const fieldPreview=resultJson(await callTool(bridgeBaseUrl,"grist_change_ui",{...fieldGuard,preview:true}),"native_field_guard_preview");
      assert(fieldPreview.pendingNativeDispatch===true&&isDeepStrictEqual(await fieldNative(),fieldBefore),"native_field_guard_preview_dispatched");
      const fieldApplied=resultJson(await callTool(bridgeBaseUrl,"grist_change_ui",fieldGuard),"native_field_guard_apply");
      const fieldAfter=await fieldNative();
      const fieldWithoutPosition=(snapshot:MetaRecords)=>snapshot.records.map(row=>row.fields.parentId===widget.widget.id?
        {...row,fields:{...row.fields,parentPos:undefined}}:row);
      assert(fieldApplied.changed===true&&fieldApplied.persistedFieldOrderVerified===true&&
        !isDeepStrictEqual(fieldBefore,fieldAfter)&&isDeepStrictEqual(fieldWithoutPosition(fieldBefore),fieldWithoutPosition(fieldAfter))&&
        isDeepStrictEqual(await nativeFilters(),fieldFiltersBefore),"native_field_guard_preservation_wrong");
      const fieldReplay=resultJson(await callTool(bridgeBaseUrl,"grist_change_ui",fieldGuard),"native_field_guard_replay");
      assert(fieldReplay.changed===false&&fieldReplay.persistedFieldOrderVerified===true&&
        isDeepStrictEqual(await fieldNative(),fieldAfter),"native_field_guard_replay_dispatched");
      // Native positions encode order, not a portable numerical identity. Check
      // the independent ordered native field IDs and retain exact other metadata.
      const orderedFieldIds=(snapshot:MetaRecords)=>{
        const rows=snapshot.records.filter(row=>row.fields.parentId===widget.widget.id);
        const positions=rows.map(row=>row.fields.parentPos);
        assert(rows.length===fieldPrior.length&&positions.every(pos=>typeof pos==="number"&&Number.isFinite(pos))&&
          new Set(positions).size===positions.length,"native_field_guard_positions_ambiguous");
        return rows.sort((a,b)=>Number(a.fields.parentPos)-Number(b.fields.parentPos)).map(row=>row.id);
      };
      const priorFieldIds=orderedFieldIds(fieldBefore);
      assert(isDeepStrictEqual(orderedFieldIds(fieldAfter),[priorFieldIds[2],priorFieldIds[0],priorFieldIds[1]]),
        "native_field_guard_native_order_wrong");
      const fieldRestored=resultJson(await callTool(bridgeBaseUrl,"grist_change_ui",{...fieldGuard,
        update:{visibleFields:fieldOrder(fieldPrior),expectedVisibleFieldOrder:fieldDesired}}),"native_field_guard_restore");
      const fieldRestoredNative=await fieldNative();
      assert(fieldRestored.changed===true&&fieldRestored.persistedFieldOrderVerified===true,"native_field_guard_restore_unverified");
      assert(isDeepStrictEqual(orderedFieldIds(fieldRestoredNative),priorFieldIds),"native_field_guard_restore_order_wrong");
      assert(isDeepStrictEqual(fieldWithoutPosition(fieldRestoredNative),fieldWithoutPosition(fieldBefore)),
        "native_field_guard_restore_metadata_wrong");
      assert(isDeepStrictEqual(await nativeFilters(),fieldFiltersBefore),"native_field_guard_restore_filters_wrong");
      assert(isDeepStrictEqual(await markers(),["Near"]),"native_field_guard_restore_csv_membership_wrong");
      const sortNative=async()=>await gristApi(gristBaseUrl,apiKey,docPath+"/tables/_grist_Views_section/records?hidden=true") as MetaRecords;
      const sortBefore=await sortNative(), filtersBeforeSort=await nativeFilters();
      const priorSort=[{columnId:"Moment",direction:"asc"}], desiredSort=[{columnId:"Moment",direction:"desc"}];
      const guardedSort={...pageTarget,action:"update_widget",update:{sort:desiredSort,expectedSort:priorSort}};
      for(const preview of [true,undefined]){
        await callToolExpectError(bridgeBaseUrl,"grist_change_ui",{...guardedSort,
          ...(preview?{preview}:{}),update:{...guardedSort.update,expectedSort:null}});
      }
      const sortPreview=resultJson(await callTool(bridgeBaseUrl,"grist_change_ui",{...guardedSort,preview:true}),"native_sort_guard_preview");
      assert(sortPreview.pendingNativeDispatch===true&&isDeepStrictEqual(await sortNative(),sortBefore),"native_sort_guard_preview_dispatched");
      const appliedSort=resultJson(await callTool(bridgeBaseUrl,"grist_change_ui",guardedSort),"native_sort_guard_apply");
      const sortAfter=await sortNative();
      const withoutSort=(snapshot:MetaRecords)=>snapshot.records.map(row=>row.id===widget.widget.id?
        {...row,fields:{...row.fields,sortColRefs:undefined}}:row);
      assert(appliedSort.changed===true&&appliedSort.persistedSortVerified===true&&
        !isDeepStrictEqual(sortAfter,sortBefore)&&isDeepStrictEqual(withoutSort(sortAfter),withoutSort(sortBefore))&&
        isDeepStrictEqual(await nativeFilters(),filtersBeforeSort),"native_sort_guard_preservation_wrong");
      const replaySort=resultJson(await callTool(bridgeBaseUrl,"grist_change_ui",guardedSort),"native_sort_guard_replay");
      assert(replaySort.changed===false&&replaySort.persistedSortVerified===true&&
        isDeepStrictEqual(await sortNative(),sortAfter),"native_sort_guard_replay_dispatched");
      await callTool(bridgeBaseUrl,"grist_change_ui",{...guardedSort,update:{sort:priorSort,expectedSort:desiredSort}});
      assert(isDeepStrictEqual(await sortNative(),sortBefore),"native_sort_guard_restore_failed");
      const incoming=resultJson(await callTool(bridgeBaseUrl,"grist_inspect",{
        action:"column_dependencies",documentId:filterDoc,tableId:"Dates",columnId:"Moment"
      }),"native_incoming_ui") as {
        widgetField:{references:Array<{widgetId:number}>};widgetSort:{references:Array<{widgetId:number}>};
        widgetFilter:{references:Array<{widgetId:number}>}
      };
      for(const usage of [incoming.widgetField,incoming.widgetSort,incoming.widgetFilter]) assert(
        usage.references.some(ref=>ref.widgetId===widget.widget.id)&&
        !usage.references.some(ref=>ref.widgetId===otherWidget.widget.id),"native_incoming_ui_identity_wrong");
      assert(!JSON.stringify(incoming).includes("-4000"),"native_incoming_filter_value_leaked");
      assert(isDeepStrictEqual(await markers(),["Near"]),"native_protected_filter_neighbor_effect_wrong");
      await callToolExpectError(bridgeBaseUrl,"grist_change_ui",{...pageTarget,action:"update_widget",
        update:{filters:[{columnId:"Moment",mode:"remove"}]}});
      await patchFilters([{columnId:"Day",mode:"remove"}]);
      assert(isDeepStrictEqual((await nativeFilters()).records.find(row=>row.id===momentFilter.id),protectedBefore)&&
        isDeepStrictEqual(await markers(),["Near","Past"])&&isDeepStrictEqual(await readValues(),before),
        "native_protected_filter_not_preserved");
    }

    // Native chart roles compose existing field ordering and section options.
    {
      const chartDoc=createdDocumentId(resultJson(await callTool(bridgeBaseUrl,"grist_add_structure",{
        action:"create_document",workspaceId,name:"Compatibility Chart Roles"}),"native_chart_doc"),"create_document");
      const chartTarget={documentId:chartDoc,tableId:"ChartData"};
      await callTool(bridgeBaseUrl,"grist_add_structure",{
        action:"ensure_tables",documentId:chartDoc,tables:[{id:"ChartData",columns:[
          {id:"Category",fields:{type:"Text",isFormula:false}},{id:"Group",fields:{type:"Choice",isFormula:false}},
          {id:"Amount",fields:{type:"Numeric",isFormula:false}},{id:"Second",fields:{type:"Int",isFormula:false}}
        ]}]
      });
      await callTool(bridgeBaseUrl,"grist_add_records",{...chartTarget,records:[
        {fields:{Category:"A",Group:"One",Amount:10,Second:100}},
        {fields:{Category:"B",Group:"Two",Amount:20,Second:200}}
      ]});
      const page=resultJson(await callTool(bridgeBaseUrl,"grist_add_ui",{
        action:"create_page",...chartTarget,name:"Chart roles"}),"native_chart_page") as {page:{id:number}};
      const widget=resultJson(await callTool(bridgeBaseUrl,"grist_add_ui",{
        action:"add_widget",...chartTarget,pageId:page.page.id,type:"chart"}),"native_chart_widget") as {widget:{id:number}};
      const target={documentId:chartDoc,pageId:page.page.id,widgetId:widget.widget.id};
      const patch=(update:Record<string,unknown>)=>callTool(bridgeBaseUrl,"grist_change_ui",{...target,action:"update_widget",update});
      await patch({chartType:"bar"});
      const docPath="/api/docs/"+encodeURIComponent(chartDoc);
      const readValues=()=>gristApi(gristBaseUrl,apiKey,docPath+"/tables/ChartData/records");
      const before=await readValues();
      const section=async()=>(await gristApi(gristBaseUrl,apiKey,docPath+"/tables/_grist_Views_section/records?hidden=true") as MetaRecords)
        .records.find(row=>row.id===widget.widget.id);
      const initial=await section();
      assert(initial,"native_chart_section_missing");
      const options=JSON.parse(String(initial.fields.options||"{}"));
      await gristApi(gristBaseUrl,apiKey,docPath+"/apply",{method:"POST",body:JSON.stringify([
        ["UpdateRecord","_grist_Views_section",widget.widget.id,{options:JSON.stringify({...options,stacked:true})}]
      ])});
      const chartConfig={xColumnId:"Category",seriesColumnIds:["Amount","Second"],splitColumnId:"Group"};
      const first=resultJson(await patch({chartConfig}),"native_chart_roles") as {changed:boolean;persistedChartConfigVerified:boolean;widget:{chartConfig:unknown}};
      assert(first.changed&&first.persistedChartConfigVerified&&isDeepStrictEqual(first.widget.chartConfig,chartConfig),"native_chart_roles_wrong");
      const incomingChart=resultJson(await callTool(bridgeBaseUrl,"grist_inspect",{
        action:"column_dependencies",documentId:chartDoc,tableId:"ChartData",columnId:"Group"
      }),"native_incoming_chart_role") as {chartRole:{references:unknown[]};widgetField:{references:unknown[]}};
      const chartIdentity={pageId:page.page.id,widgetId:widget.widget.id,tableId:"ChartData"};
      assert(incomingChart.chartRole.references.some(ref=>isDeepStrictEqual(ref,{...chartIdentity,role:"split"}))&&
        incomingChart.widgetField.references.some(ref=>isDeepStrictEqual(ref,chartIdentity)),"native_incoming_chart_role_wrong");
      const reread=await section();
      assert(reread&&isDeepStrictEqual(JSON.parse(String(reread.fields.options)),{...options,stacked:true,multiseries:true,isXAxisUndefined:false}),
        "native_chart_options_not_preserved");
      const replay=resultJson(await patch({chartConfig}),"native_chart_roles_replay");
      assert(replay.changed===false,"native_chart_roles_replay_not_noop");
      await callToolExpectError(bridgeBaseUrl,"grist_change_ui",{...target,action:"update_widget",
        update:{chartConfig:{xColumnId:"Category",seriesColumnIds:["Group"]}}});
      const roleFields=async()=>await gristApi(gristBaseUrl,apiKey,docPath+"/tables/_grist_Views_section_field/records?hidden=true") as MetaRecords;
      const roleBefore=await roleFields(),roleSectionBefore=await section();
      const reversedRoles={...chartConfig,seriesColumnIds:["Second","Amount"]};
      const roleGuard={...target,action:"update_widget",update:{chartConfig:reversedRoles,expectedChartConfig:chartConfig}};
      for(const preview of [true,undefined]){
        await callToolExpectError(bridgeBaseUrl,"grist_change_ui",{...roleGuard,...(preview?{preview}:{}),
          update:{...roleGuard.update,expectedChartConfig:{xColumnId:"Category",seriesColumnIds:["Amount"]}}});
      }
      const rolePreview=resultJson(await callTool(bridgeBaseUrl,"grist_change_ui",{...roleGuard,preview:true}),"native_chart_role_guard_preview");
      assert(rolePreview.pendingNativeDispatch===true&&isDeepStrictEqual(await roleFields(),roleBefore)&&
        isDeepStrictEqual(await section(),roleSectionBefore),"native_chart_role_guard_preview_changed");
      const roleApplied=resultJson(await callTool(bridgeBaseUrl,"grist_change_ui",roleGuard),"native_chart_role_guard_apply");
      const roleAfter=await roleFields();
      const nativeRoleIds=(snapshot:MetaRecords)=>{
        const rows=snapshot.records.filter(row=>row.fields.parentId===widget.widget.id);
        const positions=rows.map(row=>row.fields.parentPos);
        assert(rows.length===4&&positions.every(pos=>typeof pos==="number"&&Number.isFinite(pos))&&
          new Set(positions).size===positions.length,"native_chart_role_guard_ambiguous");
        return rows.sort((a,b)=>Number(a.fields.parentPos)-Number(b.fields.parentPos)).map(row=>row.id);
      };
      const withoutRolePosition=(snapshot:MetaRecords)=>snapshot.records.map(row=>row.fields.parentId===widget.widget.id?
        {...row,fields:{...row.fields,parentPos:undefined}}:row);
      const roleIds=nativeRoleIds(roleBefore);
      assert(roleApplied.changed===true&&roleApplied.persistedChartConfigVerified===true&&
        isDeepStrictEqual(nativeRoleIds(roleAfter),[roleIds[0],roleIds[1],roleIds[3],roleIds[2]])&&
        isDeepStrictEqual(withoutRolePosition(roleAfter),withoutRolePosition(roleBefore))&&
        isDeepStrictEqual(await section(),roleSectionBefore),"native_chart_role_guard_apply_wrong");
      const roleReplay=resultJson(await callTool(bridgeBaseUrl,"grist_change_ui",roleGuard),"native_chart_role_guard_replay");
      assert(roleReplay.changed===false&&roleReplay.persistedChartConfigVerified===true&&
        isDeepStrictEqual(await roleFields(),roleAfter)&&isDeepStrictEqual(await section(),roleSectionBefore),"native_chart_role_guard_replay_changed");
      const roleRestore=resultJson(await patch({chartConfig,expectedChartConfig:reversedRoles}),"native_chart_role_guard_restore");
      const roleRestored=await roleFields();
      assert(roleRestore.changed===true&&roleRestore.persistedChartConfigVerified===true&&
        isDeepStrictEqual(nativeRoleIds(roleRestored),roleIds)&&
        isDeepStrictEqual(withoutRolePosition(roleRestored),withoutRolePosition(roleBefore))&&
        isDeepStrictEqual(await section(),roleSectionBefore)&&isDeepStrictEqual(await readValues(),before),"native_chart_role_guard_restore_wrong");
      const simple={xColumnId:"Category",seriesColumnIds:["Amount"]};
      const changed=resultJson(await patch({chartConfig:simple}),"native_chart_remove_split") as {widget:{chartConfig:unknown}};
      assert(isDeepStrictEqual(changed.widget.chartConfig,simple),"native_chart_split_not_removed");
      const shapes=[
        {chartType:"area",chartConfig:{xColumnId:"Category",seriesColumnIds:["Amount","Second"]}},
        {chartType:"scatter",chartConfig:{labelColumnId:"Category",xColumnId:"Amount",seriesColumnIds:["Second"]}},
        {chartType:"pie",chartConfig:{xColumnId:"Category",seriesColumnIds:["Amount"]}},
        {chartType:"donut",chartConfig:{xColumnId:"Category",seriesColumnIds:[]}}
      ];
      for(const {chartType,chartConfig} of shapes){
        await patch({chartType});
        const configured=resultJson(await patch({chartConfig}),"native_chart_shape_roles") as {widget:{chartConfig:unknown};persistedChartConfigVerified:boolean};
        assert(configured.persistedChartConfigVerified&&isDeepStrictEqual(configured.widget.chartConfig,chartConfig),"native_chart_shape_roles_wrong_"+chartType);
        const repeat=resultJson(await patch({chartConfig}),"native_chart_shape_replay");
        assert(repeat.changed===false,"native_chart_shape_replay_wrong_"+chartType);
      }
      await callToolExpectError(bridgeBaseUrl,"grist_change_ui",{...target,action:"update_widget",
        update:{chartConfig:{xColumnId:"Category",seriesColumnIds:["Amount","Second"]}}});
      const nativeFields=async()=>(await gristApi(gristBaseUrl,apiKey,docPath+"/tables/_grist_Views_section_field/records?hidden=true") as MetaRecords)
        .records.filter(row=>row.fields.parentId===widget.widget.id);
      const fieldsBefore=await nativeFields();
      const lastSection=await section();
      assert(lastSection,"native_chart_appearance_section_missing");
      const oldOptions=JSON.parse(String(lastSection.fields.options));
      const appearance={donutHoleSize:0.4,showTotal:true,textSize:24};
      const configured=resultJson(await patch({chartAppearance:appearance}),"native_chart_appearance") as
        {changed:boolean;persistedChartAppearanceVerified:boolean;widget:{chartAppearance:unknown}};
      assert(configured.changed&&configured.persistedChartAppearanceVerified&&
        isDeepStrictEqual(configured.widget.chartAppearance,appearance),"native_chart_appearance_wrong");
      const updatedSection=await section();
      assert(updatedSection&&isDeepStrictEqual(JSON.parse(String(updatedSection.fields.options)),{...oldOptions,...appearance}),
        "native_chart_appearance_options_not_preserved");
      assert(resultJson(await patch({chartAppearance:appearance}),"native_chart_appearance_replay").changed===false,
        "native_chart_appearance_replay_not_noop");
      const guard={...target,action:"update_widget",update:{chartAppearance:{showTotal:null},expectedChartAppearance:{showTotal:true}}};
      const guardBefore=await section();
      for(const preview of [true,undefined]){
        await callToolExpectError(bridgeBaseUrl,"grist_change_ui",{...guard,...(preview?{preview}:{}),
          update:{...guard.update,expectedChartAppearance:{showTotal:false}}});
        assert(isDeepStrictEqual(await section(),guardBefore)&&isDeepStrictEqual(await nativeFields(),fieldsBefore),"native_chart_guard_conflict_changed_state");
      }
      const guardPreview=resultJson(await callTool(bridgeBaseUrl,"grist_change_ui",{...guard,preview:true}),"native_chart_guard_preview");
      assert(guardPreview.pendingNativeDispatch===true&&isDeepStrictEqual(await section(),guardBefore)&&
        isDeepStrictEqual(await nativeFields(),fieldsBefore),"native_chart_guard_preview_changed_state");
      const guardApplied=resultJson(await callTool(bridgeBaseUrl,"grist_change_ui",guard),"native_chart_guard_applied");
      const guardAfter=await section();
      const {showTotal:_removed,...clearedOptions}={...oldOptions,...appearance};
      assert(guardApplied.changed===true&&guardApplied.persistedChartAppearanceVerified===true&&guardAfter&&
        isDeepStrictEqual(JSON.parse(String(guardAfter.fields.options)),clearedOptions)&&
        isDeepStrictEqual(await nativeFields(),fieldsBefore),"native_chart_guard_write_wrong");
      const guardReplay=resultJson(await callTool(bridgeBaseUrl,"grist_change_ui",guard),"native_chart_guard_replay");
      assert(guardReplay.changed===false&&isDeepStrictEqual(await section(),guardAfter)&&
        isDeepStrictEqual(await nativeFields(),fieldsBefore),"native_chart_guard_replay_changed_state");
      const restoredAppearance=resultJson(await patch({chartAppearance:{showTotal:true},expectedChartAppearance:{showTotal:null}}),"native_chart_guard_restore");
      const restoredSection=await section();
      assert(restoredAppearance.changed===true&&restoredAppearance.persistedChartAppearanceVerified===true&&restoredSection&&guardBefore&&
        isDeepStrictEqual({...restoredSection,fields:{...restoredSection.fields,options:JSON.parse(String(restoredSection.fields.options))}},
          {...guardBefore,fields:{...guardBefore.fields,options:JSON.parse(String(guardBefore.fields.options))}})&&
        isDeepStrictEqual(await nativeFields(),fieldsBefore),"native_chart_guard_restore_wrong");
      await callToolExpectError(bridgeBaseUrl,"grist_change_ui",{...target,action:"update_widget",update:{chartAppearance:{stacked:true}}});
      // Existing native error bar configuration protects roles, not independent appearance.
      await patch({chartType:"bar"});
      await gristApi(gristBaseUrl,apiKey,docPath+"/apply",{method:"POST",body:JSON.stringify([
        ["UpdateRecord","_grist_Views_section",widget.widget.id,{options:JSON.stringify({...oldOptions,errorBars:"symmetric"})}]
      ])});
      const independent=resultJson(await patch({chartAppearance:{orientation:"h"}}),"native_chart_protected_role_appearance") as
        {widget:{chartConfigNormalizationIncomplete:boolean;chartAppearance:unknown}};
      assert(independent.widget.chartConfigNormalizationIncomplete&&isDeepStrictEqual(independent.widget.chartAppearance,
        {stacked:true,orientation:"h"}),"native_chart_appearance_not_independent");
      const protectedSection=await section();
      assert(protectedSection&&isDeepStrictEqual(JSON.parse(String(protectedSection.fields.options)),{...oldOptions,errorBars:"symmetric",orientation:"h"}),
        "native_chart_protected_options_changed");
      await patch({chartAppearance:{orientation:null}});
      assert(isDeepStrictEqual(await nativeFields(),fieldsBefore)&&isDeepStrictEqual(await readValues(),before),"native_chart_appearance_changed_fields_or_values");
    }

    // Native ChoiceList summary membership is many-to-many; Grist alone groups the rows.
    {
      const doc=createdDocumentId(resultJson(await callTool(bridgeBaseUrl,"grist_add_structure",{
        action:"create_document",workspaceId,name:"Compatibility Summary Membership"}),"native_summary_group_doc"),"create_document");
      await callTool(bridgeBaseUrl,"grist_add_structure",{action:"ensure_tables",documentId:doc,tables:[
        {id:"Orders",columns:[{id:"Name",fields:{type:"Text",isFormula:false}},
          {id:"Tags",fields:{type:"ChoiceList",isFormula:false}},
          {id:"Amount",fields:{type:"Numeric",isFormula:false}}]}
      ]});
      const page=resultJson(await callTool(bridgeBaseUrl,"grist_add_ui",{
        action:"ensure_page",documentId:doc,tableId:"Orders",name:"Summary membership"}),"native_summary_group_page") as {page:{id:number}};
      const summary=resultJson(await callTool(bridgeBaseUrl,"grist_add_ui",{
        action:"ensure_widget",documentId:doc,pageId:page.page.id,tableId:"Orders",type:"record",groupByColumnIds:["Tags"]
      }),"native_summary_group_create") as {summary:{summaryTableId:string}};
      const tableId=summary.summary.summaryTableId;
      await callTool(bridgeBaseUrl,"grist_add_records",{documentId:doc,tableId:"Orders",records:[
        {fields:{Name:"Both",Tags:["L","A","B"],Amount:5}},
        {fields:{Name:"A only",Tags:["L","A"],Amount:1}},
        {fields:{Name:"B only",Tags:["L","B"],Amount:2}}
      ]});
      const root="/api/docs/"+encodeURIComponent(doc)+"/tables/";
      const rows=async(table:string)=>(await gristApi(gristBaseUrl,apiKey,root+encodeURIComponent(table)+"/records") as MetaRecords).records;
      const sourceId=positiveResultId((await rows("Orders")).find(row=>row.fields.Name==="Both")?.id,"native_summary_source_id");
      const summaryRows=await rows(tableId);
      const a=positiveResultId(summaryRows.find(row=>row.fields.Tags==="A")?.id,"native_summary_a_id");
      const b=positiveResultId(summaryRows.find(row=>row.fields.Tags==="B")?.id,"native_summary_b_id");
      const request={action:"summary_group",documentId:doc,tableId,pairs:[
        {sourceRecordId:sourceId,targetRecordId:a},{sourceRecordId:sourceId,targetRecordId:b},
        {sourceRecordId:999,targetRecordId:a}]};
      const qualify=()=>callTool(bridgeBaseUrl,"grist_inspect",request).then(value=>resultJson(value,"native_summary_qualification") as {
        status:string;sourceTableId:string;groupByColumnIds:string[];nativeGroupSupported:boolean;
        qualification:{status:string;pairs:unknown[];atomicSnapshot:boolean;groupingEventQualified:boolean}
      });
      const incomingGroup=resultJson(await callTool(bridgeBaseUrl,"grist_inspect",{
        action:"column_dependencies",documentId:doc,tableId:"Orders",columnId:"Tags"
      }),"native_incoming_summary") as {summaryGrouping:{references:unknown[];incomplete:boolean}};
      assert(!incomingGroup.summaryGrouping.incomplete&&
        isDeepStrictEqual(incomingGroup.summaryGrouping.references,[{tableId}]),"native_incoming_summary_wrong");
      const first=await qualify();
      assert(first.status==="observed"&&first.sourceTableId==="Orders"&&first.nativeGroupSupported&&
        isDeepStrictEqual(first.groupByColumnIds,["Tags"])&&first.qualification.status==="observed"&&
        !first.qualification.atomicSnapshot&&!first.qualification.groupingEventQualified&&
        isDeepStrictEqual(first.qualification.pairs,[
          {sourceRecordId:sourceId,targetRecordId:a,membership:"member"},
          {sourceRecordId:sourceId,targetRecordId:b,membership:"member"},
          {sourceRecordId:999,targetRecordId:a,membership:"not_returned"}
        ]),"native_summary_membership_initial_wrong");
      await callTool(bridgeBaseUrl,"grist_change_records",{action:"update",documentId:doc,tableId:"Orders",
        records:[{id:sourceId,fields:{Tags:["L","B"]}}]});
      const moved=await qualify();
      assert(moved.qualification.status==="observed"&&isDeepStrictEqual(moved.qualification.pairs,[
        {sourceRecordId:sourceId,targetRecordId:a,membership:"not_member"},
        {sourceRecordId:sourceId,targetRecordId:b,membership:"member"},
        {sourceRecordId:999,targetRecordId:a,membership:"not_returned"}
      ]),"native_summary_membership_after_update_wrong");
    }

    // Native reciprocal relation bootstrap and actual propagation in both directions.
    {
      const doc=createdDocumentId(resultJson(await callTool(bridgeBaseUrl,"grist_add_structure",{
        action:"create_document",workspaceId,name:"Compatibility Reciprocal References"}),"native_relation_doc"),"create_document");
      await callTool(bridgeBaseUrl,"grist_add_structure",{action:"ensure_tables",documentId:doc,tables:[
        {id:"Parents",columns:[{id:"Name",fields:{type:"Text",isFormula:false}}]},
        {id:"Children",columns:[{id:"Name",fields:{type:"Text",isFormula:false}},
          {id:"Parent",fields:{type:"Ref:Parents",isFormula:false}},
          {id:"Other",fields:{type:"Ref:Parents",isFormula:false}},
          {id:"Backup",fields:{type:"Ref:Parents",isFormula:false}}]}
      ]});
      const identity={documentId:doc,tableId:"Children",columnId:"Parent"};
      const inspect=()=>callTool(bridgeBaseUrl,"grist_inspect",{action:"reference_relation",...identity});
      assert(resultJson(await inspect(),"native_relation_unbound").status==="unbound","native_relation_initial_wrong");
      const request={action:"ensure_reverse_reference",...identity,targetTableId:"Parents",confirmBidirectional:true};
      const pair=resultJson(await callTool(bridgeBaseUrl,"grist_change_structure",request),"native_relation_created") as
        {status:string;reverseColumnId:string;changed:boolean;persistedRelationVerified:boolean};
      assert(pair.status==="paired"&&pair.changed&&pair.persistedRelationVerified,"native_relation_create_wrong");
      const reverse=pair.reverseColumnId;
      const backupPair=resultJson(await callTool(bridgeBaseUrl,"grist_change_structure",{...request,columnId:"Backup"}),"native_backup_relation_created");
      assert(backupPair.status==="paired"&&backupPair.persistedRelationVerified===true&&backupPair.reverseColumnId!==reverse,
        "native_backup_relation_wrong");
      const incomingPeer=resultJson(await callTool(bridgeBaseUrl,"grist_inspect",{
        action:"column_dependencies",...identity
      }),"native_incoming_reciprocal") as {reciprocalReference:{references:unknown[];incomplete:boolean}};
      assert(!incomingPeer.reciprocalReference.incomplete&&isDeepStrictEqual(incomingPeer.reciprocalReference.references,
        [{tableId:"Parents",columnId:reverse}]),"native_incoming_reciprocal_wrong");
      const add=(tableId:string,fields:Record<string,unknown>)=>callTool(bridgeBaseUrl,"grist_add_records",{documentId:doc,tableId,records:[{fields}]});
      await add("Parents",{Name:"First"});await add("Parents",{Name:"Second"});
      await add("Children",{Name:"Child",Parent:1,Backup:2});
      const path="/api/docs/"+encodeURIComponent(doc)+"/tables/";
      const rows=async(tableId:string)=>(await gristApi(gristBaseUrl,apiKey,path+tableId+"/records?cellFormat=typed") as MetaRecords).records;
      assert(isDeepStrictEqual((await rows("Parents")).find(row=>row.id===1)?.fields[reverse],["r","Children",[1]])&&
        isDeepStrictEqual((await rows("Children"))[0]?.fields.Parent,["R","Parents",1]),"native_relation_forward_wrong");
      const qualify=async()=>{
        const result=resultJson(await callTool(bridgeBaseUrl,"grist_inspect",{action:"reference_relation",...identity,
          pairs:[{sourceRecordId:1,targetRecordId:1},{sourceRecordId:1,targetRecordId:2},{sourceRecordId:999,targetRecordId:1}]}),
          "native_relation_qualification");
        return result.qualification as {status:string;pairs:unknown[];propagationEventQualified:boolean;atomicSnapshot:boolean};
      };
      const first=await qualify();
      assert(first.status==="observed"&&!first.propagationEventQualified&&!first.atomicSnapshot&&
        isDeepStrictEqual(first.pairs,[
          {sourceRecordId:1,targetRecordId:1,forward:"member",reverse:"member"},
          {sourceRecordId:1,targetRecordId:2,forward:"not_member",reverse:"not_member"},
          {sourceRecordId:999,targetRecordId:1,forward:"not_returned",reverse:"not_member"}
        ]),"native_relation_initial_qualification_wrong");
      const selectedPairs=[{sourceRecordId:1,targetRecordId:1},{sourceRecordId:1,targetRecordId:2},{sourceRecordId:999,targetRecordId:1}];
      const relationColumns=["Backup","Other","Parent"];
      const individualRelations=[];
      for(const columnId of relationColumns){
        const {documentId:_doc,tableId:_table,...observation}=resultJson(await callTool(bridgeBaseUrl,"grist_inspect",{
          action:"reference_relation",...identity,columnId,pairs:selectedPairs
        }),"native_relation_set_control");
        individualRelations.push(observation);
      }
      const groupedRelation=resultJson(await callTool(bridgeBaseUrl,"grist_inspect",{
        action:"reference_relation_set",documentId:doc,tableId:"Children",targetTableId:"Parents",
        columnIds:relationColumns,pairs:selectedPairs
      }),"native_relation_set");
      assert(isDeepStrictEqual(groupedRelation,{documentId:doc,tableId:"Children",targetTableId:"Parents",observations:individualRelations}),
        "native_relation_set_differs_from_controls");
      assert(isDeepStrictEqual((individualRelations[0]!.qualification as {pairs:unknown[]}).pairs,[
        {sourceRecordId:1,targetRecordId:1,forward:"not_member",reverse:"not_member"},
        {sourceRecordId:1,targetRecordId:2,forward:"member",reverse:"member"},
        {sourceRecordId:999,targetRecordId:1,forward:"not_returned",reverse:"not_member"}
      ]),"native_backup_relation_membership_wrong");
      // A single-valued Ref prevents contradictory reciprocal assignments.
      const move={action:"update",documentId:doc,tableId:"Parents",records:[{id:2,fields:{[reverse]:["L",1]}}]};
      await callToolExpectError(bridgeBaseUrl,"grist_change_records",move);
      assert(isDeepStrictEqual((await rows("Children"))[0]?.fields.Parent,["R","Parents",1]),"native_relation_conflict_changed_source");
      await callTool(bridgeBaseUrl,"grist_change_records",{action:"update",documentId:doc,tableId:"Children",
        records:[{id:1,fields:{Parent:0}}]});
      assert(isDeepStrictEqual((await rows("Parents")).find(row=>row.id===1)?.fields[reverse],["r","Children",[]]),
        "native_relation_clear_wrong");
      await callTool(bridgeBaseUrl,"grist_change_records",move);
      assert(isDeepStrictEqual((await rows("Children"))[0]?.fields.Parent,["R","Parents",2])&&
        isDeepStrictEqual((await rows("Parents")).find(row=>row.id===2)?.fields[reverse],["r","Children",[1]]),"native_relation_reverse_wrong");
      const moved=await qualify();
      assert(moved.status==="observed"&&isDeepStrictEqual(moved.pairs,[
        {sourceRecordId:1,targetRecordId:1,forward:"not_member",reverse:"not_member"},
        {sourceRecordId:1,targetRecordId:2,forward:"member",reverse:"member"},
        {sourceRecordId:999,targetRecordId:1,forward:"not_returned",reverse:"not_member"}
      ]),"native_relation_moved_qualification_wrong");
      const replay=resultJson(await callTool(bridgeBaseUrl,"grist_change_structure",request),"native_relation_replay");
      assert(replay.changed===false&&replay.reverseColumnId===reverse,"native_relation_replay_wrong");
      const reciprocal=resultJson(await callTool(bridgeBaseUrl,"grist_inspect",{action:"reference_relation",documentId:doc,
        tableId:"Parents",columnId:reverse}),"native_relation_reciprocal");
      assert(reciprocal.status==="paired"&&reciprocal.reverseColumnId==="Parent","native_relation_identity_wrong");
      await callToolExpectError(bridgeBaseUrl,"grist_change_structure",{...request,columnId:"Other"});
      // An independently empty pair must also refuse under custom policy.
      await callTool(bridgeBaseUrl,"grist_add_structure",{action:"ensure_tables",documentId:doc,tables:[
        {id:"EmptyParents",columns:[{id:"Name",fields:{type:"Text",isFormula:false}}]},
        {id:"EmptyChildren",columns:[{id:"Parent",fields:{type:"Ref:EmptyParents",isFormula:false}}]}
      ]});
      await callTool(bridgeBaseUrl,"grist_change_structure",{action:"ensure_owner_schema_guard",documentId:doc,confirmSchemaRestriction:true});
      await callToolExpectError(bridgeBaseUrl,"grist_change_structure",{...request,tableId:"EmptyChildren",columnId:"Parent",targetTableId:"EmptyParents"});
    }

    // An actual anonymous submission through a link assembled only from stable native IDs.
    {
      const publicDoc = createdDocumentId(resultJson(await callTool(bridgeBaseUrl, "grist_add_structure", {
        action: "create_document", workspaceId, name: "Compatibility Public Form Link"
      }), "native_public_form_link_doc"), "create_document");
      await callTool(bridgeBaseUrl, "grist_add_structure", {
        action: "ensure_tables", documentId: publicDoc,
        tables: [{ id: "Responses", columns: [{ id: "Name", fields: { type: "Text", isFormula: false } }] }]
      });
      const makeForm = async (name: string) => {
        const page = resultJson(await callTool(bridgeBaseUrl, "grist_add_ui", {
          action: "ensure_page", documentId: publicDoc, tableId: "Responses", name
        }), "native_public_form_link_page") as { page: { id: number } };
        const widget = resultJson(await callTool(bridgeBaseUrl, "grist_add_ui", {
          action: "ensure_widget", documentId: publicDoc, pageId: page.page.id,
          tableId: "Responses", type: "form"
        }), "native_public_form_link_widget") as { widget: { id: number } };
        const ids = { pageId: page.page.id, widgetId: widget.widget.id };
        await callTool(bridgeBaseUrl, "grist_change_ui", {
          action: "update_widget", documentId: publicDoc, ...ids,
          update: { visibleFields: [{ columnId: "Name" }] }
        });
        await callTool(bridgeBaseUrl, "grist_change_ui", {
          action: "update_form_layout", documentId: publicDoc, ...ids,
          layout: { children: [{ type: "section", children: [{ type: "field", columnId: "Name" }] },
            { type: "submit" }] }
        });
        return ids;
      };
      const source = await makeForm("Source");
      const target = await makeForm("Target");
      const linkedLayout = {
        children: [
          { type: "form_link", label: "Étape suivante", prefix: "Continuez vers cette ", targetPageId: target.pageId, targetWidgetId: target.widgetId },
          { type: "section", children: [{ type: "field", columnId: "Name" }] },
          { type: "submit" }
        ],
        confirmPublicLink: true,
        successRedirect: { targetPageId: target.pageId, targetWidgetId: target.widgetId }
      };
      const linkRequest = {
        action: "update_form_layout", documentId: publicDoc, ...source, layout: linkedLayout
      };
      await callToolExpectError(bridgeBaseUrl, "grist_change_ui", linkRequest);
      await callTool(bridgeBaseUrl, "grist_change_ui", {
        action: "publish_form", documentId: publicDoc, ...target, confirmPublic: true
      });
      await callToolExpectError(bridgeBaseUrl, "grist_change_ui", {
        ...linkRequest, layout: { children: linkedLayout.children, successRedirect: linkedLayout.successRedirect }
      });
      const linkPreviewMetadata=()=>Promise.all(["_grist_Pages","_grist_Shares","_grist_Views_section","_grist_Views_section_field"]
        .map(table=>gristApi(gristBaseUrl,apiKey,"/api/docs/"+encodeURIComponent(publicDoc)+"/tables/"+table+"/records?hidden=true")));
      const linkPreview=async(pendingChange:boolean)=>{
        const before=await linkPreviewMetadata();
        const result=resultJson(await callTool(bridgeBaseUrl,"grist_change_ui",{...linkRequest,preview:true}),
          "native_public_form_link_preview");
        assert(isDeepStrictEqual(result,{documentId:publicDoc,...source,preview:true,pendingChange})&&
          isDeepStrictEqual(await linkPreviewMetadata(),before),"native_public_form_link_preview_changed_state");
      };
      await callToolExpectError(bridgeBaseUrl,"grist_change_ui",{...linkRequest,preview:true,
        layout:{children:linkedLayout.children,successRedirect:linkedLayout.successRedirect}});
      await linkPreview(true);
      const linked = resultJson(await callTool(bridgeBaseUrl, "grist_change_ui", linkRequest),
        "native_public_form_link_write");
      const linkedReplay = resultJson(await callTool(bridgeBaseUrl, "grist_change_ui", linkRequest),
        "native_public_form_link_replay");
      assert(linked.changed === true && linked.persistedLayoutVerified === true &&
        linkedReplay.changed === false && linkedReplay.persistedLayoutVerified === true,
        "native_public_form_link_not_reconciled");
      await linkPreview(false);

      const publicDocPath = "/api/docs/" + encodeURIComponent(publicDoc);
      const publicSections = await gristApi(gristBaseUrl, apiKey,
        publicDocPath + "/tables/_grist_Views_section/records?hidden=true") as MetaRecords;
      const sourceLayout = JSON.parse(String(publicSections.records.find(row => row.id === source.widgetId)
        ?.fields.layoutSpec)) as { children: Array<{ text?: string }>; successURL?: string };
      const nativeLink = /^Continuez vers cette \[Étape suivante\]\(\/forms\/([a-zA-Z0-9_-]{1,100})\/([1-9]\d*)\)$/
        .exec(sourceLayout.children[0]?.text ?? "");
      assert(nativeLink && Number(nativeLink[2]) === target.widgetId, "native_public_form_link_wrong_target");
      const key = nativeLink[1]!;
      assert(sourceLayout.successURL === new URL(gristBaseUrl).origin + "/forms/" + key + "/" + target.widgetId,
        "native_public_form_success_redirect_wrong_target");
      const sourceProjection = resultJson(await callTool(bridgeBaseUrl, "grist_inspect", {
        action: "page_widgets", documentId: publicDoc, pageId: source.pageId
      }), "native_public_form_link_redacted");
      assert(![linked, linkedReplay, sourceProjection].some(item => JSON.stringify(item).includes(key)),
        "native_public_form_link_key_exposed");
      const anon = (path: string, body?: unknown) => fetch(gristBaseUrl + path, {
        credentials: "omit", redirect: "error", signal: AbortSignal.timeout(10_000),
        ...(body === undefined ? {} : {
          method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body)
        })
      }).catch(() => { throw new Error("Native anonymous Form request could not be verified."); });
      const publicPath = "/api/s/" + key;
      const preview = await anon(publicPath + "/forms/" + target.widgetId);
      assert(preview.ok, "native_public_form_real_key_did_not_open");
      const visibleFields = await preview.json() as { formFieldsById?: Record<string, { colId: string }> };
      assert(Object.values(visibleFields.formFieldsById ?? {}).some(field => field.colId === "Name"),
        "native_public_form_real_key_wrong_fields");
      const html = await anon("/forms/" + key + "/" + target.widgetId);
      await html.body?.cancel();
      assert(html.ok && html.headers.get("content-type")?.startsWith("text/html"),
        "native_public_form_real_link_did_not_serve_html");
      const denied = await anon(publicPath + "/forms/" + source.widgetId);
      await denied.body?.cancel();
      assert(denied.status === 403 || denied.status === 404, "native_public_form_wrong_section_exposed");
      const sent = await anon(publicPath + "/tables/Responses/records",
        { records: [{ fields: { Name: "Synthetic anonymous Form response" } }] });
      await sent.body?.cancel();
      assert(sent.ok, "native_public_form_submission_denied_" + sent.status);
      const nativeResponses = await gristApi(gristBaseUrl, apiKey,
        publicDocPath + "/tables/Responses/records") as MetaRecords;
      assert(nativeResponses.records.some(row => row.fields.Name === "Synthetic anonymous Form response"),
        "native_public_form_submission_not_persisted");
      const publicRows = await anon(publicPath + "/tables/Responses/records");
      const publicBody = await publicRows.text();
      assert(!publicBody.includes("Synthetic anonymous Form response"), "native_public_form_responses_exposed");

      // Publish the source only after the cross-share negative check. The
      // browser is anonymous; the owner-only lookup is confined to this fixture.
      await callTool(bridgeBaseUrl, "grist_change_ui", {
        action: "publish_form", documentId: publicDoc, ...source, confirmPublic: true
      });
      const [pageRecords, shareRecords] = await Promise.all([
        gristApi(gristBaseUrl, apiKey, publicDocPath + "/tables/_grist_Pages/records?hidden=true") as Promise<MetaRecords>,
        gristApi(gristBaseUrl, apiKey, publicDocPath + "/tables/_grist_Shares/records?hidden=true") as Promise<MetaRecords>
      ]);
      const sourcePages = pageRecords.records.filter(row => row.fields.viewRef === source.pageId);
      const sourceShare = shareRecords.records.find(row => row.id === sourcePages[0]?.fields.shareRef);
      assert(sourcePages.length === 1 && typeof sourceShare?.fields.linkId === "string",
        "native_public_form_browser_source_share_missing");
      const ownerDoc = await gristApi(gristBaseUrl, apiKey, publicDocPath) as Record<string, unknown>;
      const ownerWorker = await gristApi(gristBaseUrl, apiKey, "/api/worker/" + encodeURIComponent(publicDoc));
      const sourceKey = await readOwnerFormShareKey(gristBaseUrl, ownerDoc, ownerWorker, publicDoc,
        String(sourceShare?.fields.linkId), apiKey);
      assert(sourceKey !== key, "native_public_form_browser_source_share_not_distinct");
      const browserMarker = "Synthetic browser redirect response";
      await qualifyAnonymousFormRedirect(new URL(gristBaseUrl).origin + "/forms/" + sourceKey + "/" + source.widgetId,
        new URL(gristBaseUrl).origin + "/forms/" + key + "/" + target.widgetId, browserMarker);
      const browserRows = await gristApi(gristBaseUrl, apiKey, publicDocPath + "/tables/Responses/records") as MetaRecords;
      assert(browserRows.records.filter(row => row.fields.Name === browserMarker).length === 1,
        "native_public_form_browser_response_not_persisted_once");
      console.log("native anonymous Form success redirect: browser navigation and persisted response PASS");

      // Same public capability and endpoint as the positive test above.
      // The other Form is published on a distinct page share of the same table.
      const targetPreviewPath = publicPath + "/forms/" + target.widgetId;
      const responsesPath = "/tables/Responses/records";
      const unpublishTarget = {
        action: "unpublish_form", documentId: publicDoc, ...target, confirmUnpublish: true
      };
      const disabled = resultJson(await callTool(bridgeBaseUrl, "grist_change_ui", unpublishTarget),
        "native_public_form_disable");
      assert(disabled.changed === true && disabled.persistedUnpublicationIntentVerified === true &&
        disabled.nativePageSharePreserved === true, "native_public_form_disable_not_verified");
      const disabledForm = await anon(targetPreviewPath);
      await disabledForm.body?.cancel();
      assert(disabledForm.status === 404, "native_disabled_form_endpoint_not_refused");
      const disabledWrite = await anon(publicPath + responsesPath,
        { records: [{ fields: { Name: "Synthetic disabled Form response" } }] });
      await disabledWrite.body?.cancel();
      assert(disabledWrite.status === 403 || disabledWrite.status === 404,
        "native_disabled_form_share_create_not_refused");
      const disabledRows = await gristApi(gristBaseUrl, apiKey, publicDocPath + responsesPath);
      assert(isDeepStrictEqual(disabledRows, browserRows), "native_disabled_form_changed_responses");

      const controlForm = await anon("/api/s/" + sourceKey + "/forms/" + source.widgetId);
      await controlForm.body?.cancel();
      assert(controlForm.ok, "native_disabled_form_distinct_share_control_unavailable");
      const restored = resultJson(await callTool(bridgeBaseUrl, "grist_change_ui", {
        action: "publish_form", documentId: publicDoc, ...target, confirmPublic: true
      }), "native_public_form_restore");
      assert(restored.changed === true && restored.persistedPageShareVerified === true,
        "native_public_form_restore_not_verified");
      const restoredForm = await anon(targetPreviewPath);
      assert(restoredForm.ok && isDeepStrictEqual(await restoredForm.json(), visibleFields),
        "native_public_form_same_key_not_restored");
      console.log("native anonymous Form lifecycle: disabled preview/create, preserved responses and control, restored same key PASS");
    }

    console.log(`Grist Community ${version}: PASS`);
    console.log(
      `document=${documentId} workspace=${workspaceId} table=${TABLE_ID} page=${PAGE_NAME} empty=${emptyDocumentId} template=${copiedDocumentId}`
    );
  } finally {
    await stopBridge(bridge);
  }
}

run().catch((error) => {
  console.error(error instanceof Error ? error.stack ?? error.message : error);
  process.exitCode = 1;
});
