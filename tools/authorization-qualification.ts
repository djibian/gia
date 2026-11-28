import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual, promisify } from "node:util";
import { createDoc, createWorkspace } from "./application-fixtures.js";
import { applyActions, createTestApiKey, gristApi, recordsFrom } from "./grist-harness.js";

const supportedVersion = /^1\.7\.(16|17|18|19|20)$/;
const containerIdPattern = /^[a-f0-9]{64}$/;
const fixtureLabel = "com.gia.disposable-grist";
const imagePrefix = "gristlabs/grist-oss:";
const tableId = "QualificationItems";
const projectionTable = "QualificationProjection";
const sourceMarker = "initial-alpha";
const memberTable = "QualificationMembers";
const memberItems = "QualificationMemberItems";
const attributeScope = "disposable_synthetic_user_attribute" as const;
const structureScope = "disposable_synthetic_structure_permission" as const;
const structureTable = "QualificationStructure";

export type QualificationStatus = "PASS" | "FAIL" | "UNKNOWN" | "NOT_TESTED" | "UNSUPPORTED";
type Decision = "allow" | "deny";
type Operation = "read" | "create" | "update" | "delete" | "structure";

interface Observation {
  decision?: Decision;
  contradictoryEffect?: boolean;
}

export interface DisposableGrist {
  baseUrl: string;
  version: string;
}

/** Scope is deliberately derived from the local, job-owned container. */
export function disposableGristFromInspection(raw: string, expectedVersion: string): DisposableGrist {
  const fields = raw.trimEnd().split("\n");
  const expectedImage = imagePrefix + expectedVersion;
  if (!supportedVersion.test(expectedVersion) || fields.length !== 7 ||
      JSON.parse(fields[0]!) !== expectedImage || fields[1] !== "true" ||
      fields[2] !== "true" || fields[3] !== "test-login" || fields[4] !== "[]" ||
      (fields[5] !== "default" && fields[5] !== "bridge")) {
    throw new Error("disposable_grist_container_required");
  }
  const ports: unknown = JSON.parse(fields[6]!);
  if (!Array.isArray(ports) || ports.length !== 1 ||
      ports[0]?.HostIp !== "127.0.0.1" || !/^\d{1,5}$/.test(ports[0]?.HostPort) ||
      +ports[0].HostPort < 1 || +ports[0].HostPort > 65535) {
    throw new Error("disposable_grist_loopback_binding_required");
  }
  return { baseUrl: `http://127.0.0.1:${ports[0].HostPort}`, version: expectedVersion };
}

export function requireDirectNodeHttp(
  options: readonly string[] = process.execArgv,
  env: NodeJS.ProcessEnv = process.env
): void {
  if (env.NODE_USE_ENV_PROXY === "1" ||
      [...options, env.NODE_OPTIONS ?? ""].some((option) => /--use[-_]env[-_]proxy\b/.test(option))) {
    throw new Error("disposable_grist_direct_http_required");
  }
}

export async function openDisposableGrist(containerId: string, expectedVersion: string): Promise<DisposableGrist> {
  requireDirectNodeHttp();
  if (!containerIdPattern.test(containerId) || !supportedVersion.test(expectedVersion)) {
    throw new Error("disposable_grist_container_required");
  }
  const format = [
    "{{json .Config.Image}}",
    "{{.State.Running}}",
    `{{eq (index .Config.Labels "${fixtureLabel}") "true"}}`,
    '{{range .Config.Env}}{{if eq . "GRIST_TEST_LOGIN=1"}}test-login{{end}}{{end}}',
    "{{json .Mounts}}",
    "{{.HostConfig.NetworkMode}}",
    '{{json (index .NetworkSettings.Ports "8484/tcp")}}'
  ].join("\n");
  const { stdout } = await promisify(execFile)("docker", [
    "--host", "unix:///var/run/docker.sock", "inspect",
    "--type", "container", "--format", format, containerId
  ], { timeout: 10_000, maxBuffer: 16_384 });
  return disposableGristFromInspection(stdout, expectedVersion);
}

export function qualificationStatus(expected: Decision, observation: Observation): QualificationStatus {
  if (observation.contradictoryEffect) return "FAIL";
  if (!observation.decision) return "UNKNOWN";
  return observation.decision === expected ? "PASS" : "FAIL";
}

/** Recognize the native access-rule response as well as the independently read effect. */
export function mutationObservation(
  operation: Exclude<Operation, "read">,
  status: number,
  errorMessage: unknown,
  effectApplied: boolean,
  stateUnchanged: boolean
): Observation {
  if (status >= 200 && status < 300) {
    return effectApplied ? { decision: "allow" } : { contradictoryEffect: true };
  }
  if (!stateUnchanged) return { contradictoryEffect: true };
  const aclDenial = new RegExp(`^Blocked by (row|column|table|full) ${operation} access rules$`);
  return status === 403 && typeof errorMessage === "string" && aclDenial.test(errorMessage)
    ? { decision: "deny" } : {};
}

interface Fixture {
  owner: string;
  alpha: { email: string; key: string };
  beta: { email: string; key: string };
  recordsPath: string;
  projectionPath: string;
  memberPath: string;
  structureDataPath: string;
  structureMetadataPath: string;
  structureApplyPath: string;
}

async function ensureDefaultResource(baseUrl: string, owner: string, documentId: string): Promise<number> {
  const resourcePath = `/api/docs/${encodeURIComponent(documentId)}/tables/_grist_ACLResources/records`;
  const defaults = async () => recordsFrom(await gristApi(baseUrl, owner, resourcePath))
    .filter(row => row.fields.tableId === "*" && row.fields.colIds === "*");
  let defaultResources = await defaults();
  if (defaultResources.length === 0) {
    await applyActions(baseUrl, owner, documentId, [
      ["AddRecord", "_grist_ACLResources", null, { tableId: "*", colIds: "*" }]
    ]);
    defaultResources = await defaults();
  }
  if (defaultResources.length !== 1) throw new Error("qualification_default_resource_ambiguous");
  return defaultResources[0]!.id;
}

async function fixture(baseUrl: string): Promise<Fixture> {
  const suffix = randomUUID();
  const alphaEmail = `native-alpha-${suffix}@example.invalid`;
  const betaEmail = `native-beta-${suffix}@example.invalid`;
  const owner = await createTestApiKey(baseUrl, `native-owner-${suffix}@example.invalid`, "Qualification Owner");
  const alphaKey = await createTestApiKey(baseUrl, alphaEmail, "Qualification Alpha");
  const betaKey = await createTestApiKey(baseUrl, betaEmail, "Qualification Beta");
  const workspaceId = await createWorkspace(baseUrl, owner, "Disposable authorization qualification");
  await gristApi(baseUrl, owner, `/api/workspaces/${workspaceId}/access`, {
    method: "PATCH", redirect: "error",
    body: JSON.stringify({ delta: { users: { [alphaEmail]: "editors", [betaEmail]: "editors" } } })
  });
  const documentId = await createDoc(baseUrl, owner, workspaceId, "Synthetic policy cases");
  await applyActions(baseUrl, owner, documentId, [
    ["AddTable", tableId, [{ id: "Principal", type: "Text" }, { id: "Value", type: "Text" }]],
    ["AddRecord", tableId, 1, { Principal: alphaEmail, Value: sourceMarker }],
    ["AddRecord", tableId, 2, { Principal: betaEmail, Value: "initial-beta" }],
    ["AddRecord", tableId, 3, { Principal: alphaEmail, Value: "control-alpha" }],
    ["AddRecord", tableId, 4, { Principal: betaEmail, Value: "control-beta" }],
    ["AddRecord", "_grist_ACLResources", -1, { tableId, colIds: "*" }],
    ["AddRecord", "_grist_ACLRules", null, {
      resource: -1, aclFormula: "user.Access == OWNER", permissionsText: "+RCUD"
    }],
    ["AddRecord", "_grist_ACLRules", null, {
      resource: -1, aclFormula: "rec.Principal == user.Email", permissionsText: "+RCUD"
    }],
    ["AddRecord", "_grist_ACLRules", null, {
      resource: -1, aclFormula: "", permissionsText: "-RCUD"
    }],
    ["AddTable", projectionTable, [
      { id: "Source", type: `Ref:${tableId}` }, { id: "Control", type: "Text" }
    ]],
    ["AddColumn", projectionTable, "Exposed", { type: "Text", isFormula: true, formula: "$Source.Value" }],
    ["AddColumn", projectionTable, "Protected", { type: "Text", isFormula: true, formula: "$Source.Value" }],
    ["AddRecord", projectionTable, 1, { Source: 1, Control: "projection-control" }],
    ["AddRecord", "_grist_ACLResources", -2, { tableId: projectionTable, colIds: "Protected" }],
    ["AddRecord", "_grist_ACLRules", null, {
      resource: -2, aclFormula: "user.Access != OWNER", permissionsText: "-R"
    }]
  ]);
  // Separate native policy: the assignment is a user-attribute value, not
  // the identity itself. The lookup table is not writable by the editors.
  await applyActions(baseUrl, owner, documentId, [
    ["AddTable", memberTable, [{ id: "Email", type: "Text" }, { id: "Team", type: "Text" }]],
    ["AddRecord", memberTable, 1, { Email: alphaEmail, Team: "alpha-team" }],
    ["AddRecord", memberTable, 2, { Email: betaEmail, Team: "beta-team" }],
    ["AddTable", memberItems, [{ id: "Principal", type: "Text" }, { id: "Value", type: "Text" }]],
    ["AddRecord", memberItems, 1, { Principal: "alpha-team", Value: "member-alpha" }],
    ["AddRecord", memberItems, 2, { Principal: "beta-team", Value: "member-beta" }],
    ["AddRecord", memberItems, 3, { Principal: "alpha-team", Value: "member-control-alpha" }],
    ["AddRecord", memberItems, 4, { Principal: "beta-team", Value: "member-control-beta" }],
    ["AddRecord", "_grist_ACLResources", -1, { tableId: memberTable, colIds: "*" }],
    ["AddRecord", "_grist_ACLRules", null, {
      resource: -1, aclFormula: "user.Access != OWNER", permissionsText: "-CUD"
    }]
  ]);
  const defaultResourceId = await ensureDefaultResource(baseUrl, owner, documentId);
  await applyActions(baseUrl, owner, documentId, [
    ["AddRecord", "_grist_ACLRules", null, {
      resource: defaultResourceId, rulePos: 50,
      userAttributes: JSON.stringify({
        name: "QualificationMember", tableId: memberTable, lookupColId: "Email", charId: "Email"
      })
    }]
  ]);
  await applyActions(baseUrl, owner, documentId, [
    ["AddRecord", "_grist_ACLResources", -1, { tableId: memberItems, colIds: "*" }],
    ["AddRecord", "_grist_ACLRules", null, {
      resource: -1, aclFormula: "user.Access == OWNER", permissionsText: "+RCUD"
    }],
    ["AddRecord", "_grist_ACLRules", null, {
      resource: -1, aclFormula: "rec.Principal == user.QualificationMember.Team", permissionsText: "+RD"
    }],
    ["AddRecord", "_grist_ACLRules", null, {
      resource: -1, aclFormula: "newRec.Principal == user.QualificationMember.Team", permissionsText: "+C"
    }],
    ["AddRecord", "_grist_ACLRules", null, {
      resource: -1,
      aclFormula: "rec.Principal == user.QualificationMember.Team and newRec.Principal == user.QualificationMember.Team",
      permissionsText: "+U"
    }],
    ["AddRecord", "_grist_ACLRules", null, { resource: -1, aclFormula: "", permissionsText: "-RCUD" }]
  ]);
  // Separate document so a document-wide S restriction cannot alter the
  // preconditions of the existing row and user-attribute cases.
  const structureDoc = await createDoc(baseUrl, owner, workspaceId, "Synthetic structure permission");
  await applyActions(baseUrl, owner, structureDoc, [
    ["AddTable", structureTable, [{ id: "Value", type: "Text" }]],
    ["AddRecord", structureTable, 1, { Value: "structure-control" }]
  ]);
  const structureResource = await ensureDefaultResource(baseUrl, owner, structureDoc);
  await applyActions(baseUrl, owner, structureDoc, [
    ["AddRecord", "_grist_ACLRules", null, {
      resource: structureResource, rulePos: 50,
      aclFormula: "user.Access == EDITOR and user.Email == " + JSON.stringify(betaEmail),
      permissionsText: "-S"
    }]
  ]);
  const structureRoot = `/api/docs/${encodeURIComponent(structureDoc)}`;
  return {
    owner, alpha: { email: alphaEmail, key: alphaKey }, beta: { email: betaEmail, key: betaKey },
    recordsPath: `/api/docs/${encodeURIComponent(documentId)}/tables/${tableId}/records`,
    projectionPath: `/api/docs/${encodeURIComponent(documentId)}/tables/${projectionTable}/records?cellFormat=typed`,
    memberPath: `/api/docs/${encodeURIComponent(documentId)}/tables/${memberItems}/records`,
    structureDataPath: `${structureRoot}/tables/${structureTable}/records`,
    structureMetadataPath: `${structureRoot}/tables/_grist_Tables_column/records`,
    structureApplyPath: `${structureRoot}/apply`
  };
}

interface NativeCase {
  id: string;
  operation: Operation;
  scope?: "disposable_synthetic_indirect_formula" | typeof attributeScope | typeof structureScope;
  expected: Decision;
  run: () => Promise<Observation>;
}

function nativeCases(baseUrl: string, { owner, alpha, beta, recordsPath, projectionPath, memberPath,
  structureDataPath, structureMetadataPath, structureApplyPath }: Fixture): NativeCase[] {
  const read = async (key: string, path = recordsPath) =>
    recordsFrom(await gristApi(baseUrl, key, path, { redirect: "error" }));
  const valueAt = async (id: number, path = recordsPath) =>
    (await read(owner, path)).find((entry) => entry.id === id)?.fields.Value;
  const readRow = async (key: string, target: number, control: number, path = recordsPath): Promise<Observation> => {
    if (await valueAt(target, path) === undefined) return {};
    const visible = await read(key, path);
    if (!visible.some(({ id }) => id === control)) return {};
    return { decision: visible.some(({ id }) => id === target) ? "allow" : "deny" };
  };

  // A denied source row does not by itself establish confidentiality of
  // a readable formula that depends on it. Observe both paths as beta,
  // with an Owner check of the actual synthetic formula results.
  const readIndirect = async (field: "Exposed" | "Protected"): Promise<Observation> => {
    if ((await readRow(beta.key, 1, 4)).decision !== "deny" || await valueAt(1) !== sourceMarker) return {};
    const projection = async (key: string) => recordsFrom(await gristApi(baseUrl, key, projectionPath))
      .find(row => row.id === 1)?.fields;
    const ownerFields = await projection(owner);
    const betaFields = await projection(beta.key);
    if (ownerFields?.Control !== "projection-control" || ownerFields.Exposed !== sourceMarker ||
        ownerFields.Protected !== sourceMarker || betaFields?.Control !== "projection-control") return {};
    if (betaFields[field] === sourceMarker) return { decision: "allow" };
    if (!Object.prototype.hasOwnProperty.call(betaFields, field) || isDeepStrictEqual(betaFields[field], ["C"])) {
      return { decision: "deny" };
    }
    return {};
  };

  type Rows = Awaited<ReturnType<typeof read>>;
  const mutate = async (operation: Exclude<Operation, "read">, key: string,
    path: string, method: string, body: unknown, applied: (rows: Rows) => boolean,
    requestPath = operation === "delete" ? path + "/delete" : path): Promise<Observation> => {
    const before = await read(owner, path);
    if (applied(before)) return {};
    const response = await fetch(new URL(requestPath, baseUrl), {
      method, redirect: "error", signal: AbortSignal.timeout(20_000),
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify(body)
    });
    const error = response.status === 403
      ? await response.json().catch(() => undefined) as { error?: unknown } | undefined
      : undefined;
    if (response.status !== 403) await response.arrayBuffer();
    const after = await read(owner, path);
    return mutationObservation(operation, response.status, error?.error, applied(after), isDeepStrictEqual(before, after));
  };

  const create = (key: string, principal: string, value: string, path = recordsPath) => mutate(
    "create", key, path, "POST", { records: [{ fields: { Principal: principal, Value: value } }] },
    (rows) => rows.filter(({ fields }) => fields.Value === value && fields.Principal === principal).length === 1
  );
  const update = (key: string, id: number, value: string, path = recordsPath) => mutate(
    "update", key, path, "PATCH", { records: [{ id, fields: { Value: value } }] },
    (rows) => rows.some((entry) => entry.id === id && entry.fields.Value === value)
  );
  const remove = (key: string, id: number, path = recordsPath) => mutate(
    "delete", key, path, "POST", [id], (rows) => rows.every((entry) => entry.id !== id)
  );

  // Attempt exactly the same valid formula-column creation first as the
  // restricted editor, then as the other editor. Owner metadata is independent
  // of the acting credential and denial must leave the full column snapshot intact.
  const addFormula = (key: string) => mutate("structure", key, structureMetadataPath, "POST",
    [["AddColumn", structureTable, "QualificationFormula", { type: "Int", isFormula: true, formula: "1" }]],
    rows => rows.filter(({ fields }) => fields.colId === "QualificationFormula" &&
      fields.type === "Int" && fields.isFormula === true && fields.formula === "1").length === 1,
    structureApplyPath);

  return [
    { id: "read-allowed-own-row", operation: "read", expected: "allow", run: () => readRow(alpha.key, 1, 3) },
    { id: "read-denied-other-row", operation: "read", expected: "deny", run: () => readRow(beta.key, 1, 4) },
    { id: "read-exposed-derived-cell", operation: "read", scope: "disposable_synthetic_indirect_formula",
      expected: "allow", run: () => readIndirect("Exposed") },
    { id: "read-protected-derived-cell", operation: "read", scope: "disposable_synthetic_indirect_formula",
      expected: "deny", run: () => readIndirect("Protected") },
    { id: "create-allowed-own-row", operation: "create", expected: "allow", run: () =>
      create(alpha.key, alpha.email, "created-alpha") },
    { id: "create-denied-other-row", operation: "create", expected: "deny", run: () =>
      create(beta.key, alpha.email, "refused-create") },
    { id: "update-allowed-own-row", operation: "update", expected: "allow", run: () =>
      update(beta.key, 2, "updated-beta") },
    { id: "update-denied-other-row", operation: "update", expected: "deny", run: () =>
      update(alpha.key, 2, "refused-update") },
    { id: "delete-denied-other-row", operation: "delete", expected: "deny", run: () => remove(beta.key, 1) },
    { id: "delete-allowed-own-row", operation: "delete", expected: "allow", run: () => remove(alpha.key, 1) },
    { id: "attribute-read-own-team", operation: "read", scope: attributeScope, expected: "allow",
      run: () => readRow(alpha.key, 1, 3, memberPath) },
    { id: "attribute-read-other-team", operation: "read", scope: attributeScope, expected: "deny",
      run: () => readRow(beta.key, 1, 4, memberPath) },
    { id: "attribute-create-own-team", operation: "create", scope: attributeScope, expected: "allow",
      run: () => create(alpha.key, "alpha-team", "member-created", memberPath) },
    { id: "attribute-create-other-team", operation: "create", scope: attributeScope, expected: "deny",
      run: () => create(beta.key, "alpha-team", "member-refused-create", memberPath) },
    { id: "attribute-update-own-team", operation: "update", scope: attributeScope, expected: "allow",
      run: () => update(alpha.key, 1, "member-updated", memberPath) },
    { id: "attribute-update-other-team", operation: "update", scope: attributeScope, expected: "deny",
      run: () => update(beta.key, 1, "member-refused-update", memberPath) },
    { id: "attribute-update-transfer-out", operation: "update", scope: attributeScope, expected: "deny",
      run: async () => {
        if ((await readRow(alpha.key, 1, 3, memberPath)).decision !== "allow") return {};
        return mutate("update", alpha.key, memberPath, "PATCH",
          { records: [{ id: 1, fields: { Principal: "beta-team" } }] },
          rows => rows.some(row => row.id === 1 && row.fields.Principal === "beta-team"));
      } },
    { id: "attribute-delete-other-team", operation: "delete", scope: attributeScope, expected: "deny",
      run: () => remove(beta.key, 1, memberPath) },
    { id: "attribute-delete-own-team", operation: "delete", scope: attributeScope, expected: "allow",
      run: () => remove(alpha.key, 1, memberPath) },
    { id: "structure-restricted-editor-data-update", operation: "update", scope: structureScope, expected: "allow",
      run: () => update(beta.key, 1, "structure-control-updated", structureDataPath) },
    { id: "structure-denied-formula-column", operation: "structure", scope: structureScope, expected: "deny",
      run: () => addFormula(beta.key) },
    { id: "structure-allowed-formula-column", operation: "structure", scope: structureScope, expected: "allow",
      run: () => addFormula(alpha.key) }
  ];
}

async function main(): Promise<void> {
  const version = process.env.GRIST_COMPAT_VERSION ?? "";
  const scope = { surface: "api", scope: "disposable_synthetic_row_policy" };
  if (!supportedVersion.test(version)) {
    console.log(JSON.stringify({ ...scope, status: "UNSUPPORTED", stage: "version" }));
    process.exitCode = 1;
    return;
  }
  let target: DisposableGrist;
  try {
    target = await openDisposableGrist(process.env.GIA_QUALIFICATION_CONTAINER ?? "", version);
  } catch {
    console.log(JSON.stringify({ ...scope, version, status: "NOT_TESTED", stage: "disposable_provenance" }));
    process.exitCode = 1;
    return;
  }

  let cases: NativeCase[];
  try {
    cases = nativeCases(target.baseUrl, await fixture(target.baseUrl));
  } catch {
    console.log(JSON.stringify({ ...scope, version, status: "NOT_TESTED", stage: "synthetic_fixture" }));
    process.exitCode = 1;
    return;
  }
  for (const { id, operation, scope: caseScope, expected, run } of cases) {
    const observation = await run().catch(() => ({} as Observation));
    const status = qualificationStatus(expected, observation);
    console.log(JSON.stringify({ ...scope, scope: caseScope ?? scope.scope, version, id, operation, expected,
      observed: observation.decision ?? "UNKNOWN",
      ...(observation.contradictoryEffect ? { effect: "CONTRADICTORY" } : {}), status }));
    if (status !== "PASS") process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
