import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import { openDisposableGrist, type DisposableGrist, type QualificationStatus } from "./authorization-qualification.js";
import {
  applyActions,
  assertThat,
  callTool,
  createTestApiKey,
  gristApi,
  startBridge,
  stopBridge,
  driverRequest,
  startBrowser,
  navigate,
  inspectPage,
  delay
} from "./grist-harness.js";

// Independent browser acceptance of native web-only user.LinkKey context.
// Disposable GRIST_TEST_LOGIN instance only. No real URL, token or record data.
const ownerEmail = "linkkey-acceptance-owner@getgrist.com";
const viewerEmail = "linkkey-acceptance-viewer@getgrist.com";
const visibleA = "LINKKEY_VISIBLE_ALPHA_ONLY";
const visibleB = "LINKKEY_VISIBLE_BETA_ONLY";
const visibleControl = "LINKKEY_CONTROL_ROW";
const tableId = "LinkKeyRows";

interface OrgInfo { id: number | string; domain?: string }

function docIdFrom(value: unknown): string {
  const candidate = (value && typeof value === "object")
    ? (value as { id?: unknown; urlId?: unknown }).id ??
      (value as { urlId?: unknown }).urlId
    : value;
  assertThat((typeof candidate === "string" || typeof candidate === "number") &&
    String(candidate).length > 0, "web_acceptance_doc_id_missing");
  return String(candidate);
}

function webUrl(baseUrl: string, orgDomain: string, documentId: string, token?: string): string {
  const url = new URL("/o/" + encodeURIComponent(orgDomain) +
    "/doc/" + encodeURIComponent(documentId), baseUrl);
  if (token !== undefined) url.searchParams.set("Gate_", token);
  return url.toString();
}

/** Select the actual native table page; a newly created doc starts on Table1. */
async function selectTablePage(driverBase: string, sessionId: string, baseUrl: string): Promise<string> {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const selected = await driverRequest(driverBase, "POST",
      "/session/" + sessionId + "/execute/sync", {
        script: `const labels = [...document.querySelectorAll('*')]
          .filter(el => el.childElementCount === 0 &&
            el.textContent?.trim() === arguments[0]);
          const label = labels[0];
          if (!label) return false;
          label.dispatchEvent(new MouseEvent('click', {bubbles:true, cancelable:true}));
          return true;`,
        args: [tableId]
      }) as boolean;
    if (selected) {
      await delay(900);
      const page = await inspectPage(driverBase, sessionId);
      assertThat(new URL(page.url).origin === new URL(baseUrl).origin, "linkkey_page_navigation_invalid");
      return page.url;
    }
    await delay(500);
  }
  throw new Error("linkkey_table_page_not_found");
}

type VisibleRows = "alpha" | "beta" | "both" | "none";
interface PageObservation { rows: VisibleRows; noVisibleToken: boolean }
const surface = "web";
const scope = "authenticated_viewer_link_key_row_visibility";

export function linkKeyVisibilityStatus(
  expected: Exclude<VisibleRows, "both">,
  observed?: VisibleRows
): QualificationStatus {
  if (observed === undefined) return "UNKNOWN";
  return observed === expected ? "PASS" : "FAIL";
}

export function linkKeyAttributeStatus(
  expected: Exclude<VisibleRows, "both">,
  observed?: PageObservation
): QualificationStatus {
  if (!observed) return "UNKNOWN";
  return observed.noVisibleToken ? linkKeyVisibilityStatus(expected, observed.rows) : "FAIL";
}

async function observePage(driverBase: string, sessionId: string, url: string,
  forbiddenMarkers: readonly string[] = []): Promise<PageObservation | undefined> {
  await navigate(driverBase, sessionId, url);
  const intended = new URL(url);
  let previous: VisibleRows | undefined;
  let noVisibleToken = true;
  for (let attempt = 0; attempt < 45; attempt += 1) {
    const page = await inspectPage(driverBase, sessionId);
    const current = new URL(page.url);
    const confirmedTarget = current.origin === intended.origin &&
      current.pathname === intended.pathname &&
      current.searchParams.get("Gate_") === intended.searchParams.get("Gate_") &&
      page.text.includes(tableId) && page.text.includes(visibleControl);
    if (confirmedTarget) {
      const alpha = page.text.includes(visibleA);
      const beta = page.text.includes(visibleB);
      const observed = alpha ? (beta ? "both" : "alpha") : (beta ? "beta" : "none");
      // Bind confidentiality to the same confirmed route and rendered sample.
      // A disclosure in any confirmed sample cannot be erased by a later one.
      if (forbiddenMarkers.some(marker => page.text.includes(marker))) noVisibleToken = false;
      if (previous === observed) return { rows: observed, noVisibleToken };
      previous = observed;
    } else {
      previous = undefined;
    }
    await delay(750);
  }
}

async function run({ baseUrl, version }: DisposableGrist): Promise<void> {
  const tokenA = randomUUID();
  const tokenB = randomUUID();
  const ownerKey = await createTestApiKey(baseUrl, ownerEmail, "LinkKey Owner");
  await createTestApiKey(baseUrl, viewerEmail, "LinkKey Viewer");
  const orgs = await gristApi(baseUrl, ownerKey, "/api/orgs") as OrgInfo[];
  assertThat(Array.isArray(orgs) && orgs.length > 0, "linkkey_org_missing");
  const org = orgs[0]!;
  assertThat(org.id !== undefined, "linkkey_org_id_missing");
  const orgDomain = org.domain || "docs";

  const workspace = await gristApi(baseUrl, ownerKey,
    "/api/orgs/" + encodeURIComponent(String(org.id)) + "/workspaces", {
      method: "POST",
      body: JSON.stringify({ name: "Disposable LinkKey Web Acceptance" })
    });
  assertThat(typeof workspace === "number", "linkkey_workspace_create_failed");
  const created = await gristApi(baseUrl, ownerKey,
    "/api/workspaces/" + workspace + "/docs", {
      method: "POST",
      body: JSON.stringify({ name: "LinkKey Browser Acceptance" })
    });
  const documentId = docIdFrom(created);

  await applyActions(baseUrl, ownerKey, documentId, [
    ["AddTable", tableId, [
      { id: "Gate", type: "Text" },
      { id: "Label", type: "Text" },
      { id: "PublicControl", type: "Bool" }
    ]],
    ["AddRecord", tableId, 1, { Gate: tokenA, Label: visibleA }],
    ["AddRecord", tableId, 2, { Gate: tokenB, Label: visibleB }],
    ["AddRecord", tableId, 3, { Label: visibleControl, PublicControl: true }]
  ]);

  const bridge = await startBridge({
    baseUrl, apiKey: ownerKey, documentIds: [documentId]
  });
  try {
    const createdPolicy = await callTool(bridge.baseUrl, "grist_change_structure", {
      action: "access_rule_group",
      documentId,
      mode: "create",
      target: { tableId },
      rules: [
        {
          condition: { kind: "user_access", operator: "equals", role: "owner" },
          permissions: { read: "allow", update: "allow", create: "allow", delete: "allow" }
        },
        {
          condition: { kind: "all", conditions: [
            { kind: "match_boolean", columnId: "PublicControl", operator: "equals", value: true },
            { kind: "user_access", operator: "equals", role: "viewer" },
            { kind: "user_login_status", operator: "equals", value: true }
          ] },
          permissions: { read: "allow", update: "unspecified", create: "unspecified", delete: "unspecified" }
        },
        {
          condition: {
            kind: "match_link_key", operator: "equals",
            columnId: "Gate", linkKeyName: "Gate"
          },
          permissions: { read: "allow", update: "unspecified",
            create: "unspecified", delete: "unspecified" }
        },
        {
          condition: { kind: "everyone" },
          permissions: { read: "deny", update: "deny", create: "deny", delete: "deny" }
        }
      ]
    }) as { persistedDefinitionVerified?: unknown };
    assertThat(createdPolicy?.persistedDefinitionVerified === true,
      "linkkey_native_policy_not_persisted");

    await gristApi(baseUrl, ownerKey,
      "/api/docs/" + encodeURIComponent(documentId) + "/access", {
        method: "PATCH",
        body: JSON.stringify({ delta: { users: { [viewerEmail]: "viewers" } } })
      });

    const { driver, driverBase, sessionId } = await startBrowser();
    try {
      const login = new URL("/test/login", baseUrl);
      login.searchParams.set("username", viewerEmail);
      login.searchParams.set("name", "LinkKey Viewer");
      await navigate(driverBase, sessionId, login.toString());
      await navigate(driverBase, sessionId, webUrl(baseUrl, orgDomain, documentId, tokenA));
      const pageUrl = new URL(await selectTablePage(driverBase, sessionId, baseUrl));
      const urlFor = (token?: string): string => {
        const url = new URL(pageUrl);
        url.searchParams.delete("Gate_");
        if (token !== undefined) url.searchParams.set("Gate_", token);
        return url.toString();
      };
      const cases = [
        { id: "correct-key-first-row", expected: "alpha", token: tokenA },
        { id: "correct-key-second-row", expected: "beta", token: tokenB },
        { id: "missing-key", expected: "none", token: undefined },
        { id: "wrong-key", expected: "none", token: randomUUID() },
        { id: "empty-key", expected: "none", token: "" }
      ] as const;
      for (const { id, expected, token } of cases) {
        const observed = await observePage(driverBase, sessionId, urlFor(token)).catch(() => undefined);
        const status = linkKeyVisibilityStatus(expected, observed?.rows);
        console.log(JSON.stringify({ version, surface, scope, id, expected,
          observed: observed?.rows ?? "UNKNOWN", status }));
        if (status !== "PASS") process.exitCode = 1;
      }

      // Qualify the source application's stronger indirection: a bounded
      // LinkKey user-attribute lookup followed by typed row/flag predicates.
      // Build the additional schema and policy with Gia. Synthetic secret
      // values stay solely in the native disposable seed harness.
      const personnelTable = "LinkKeyPersonnel";
      await callTool(bridge.baseUrl, "grist_add_structure", {
        action: "ensure_tables", documentId, tables: [{id: personnelTable, columns: [
          {id: "Lookup", fields: {type: "Text", isFormula: false}},
          {id: "Active", fields: {type: "Bool", isFormula: false}}
        ]}]
      });
      await callTool(bridge.baseUrl, "grist_add_structure", {
        action: "ensure_columns", documentId, tableId, columns: [
          {id: "AssignedTo", fields: {type: "Ref:" + personnelTable, isFormula: false}}
        ]
      });
      await applyActions(baseUrl, ownerKey, documentId, [
        ["AddRecord", personnelTable, 1, {Lookup: tokenA, Active: true}],
        ["AddRecord", personnelTable, 2, {Lookup: tokenB, Active: true}],
        ["UpdateRecord", tableId, 1, {AssignedTo: 1}],
        ["UpdateRecord", tableId, 2, {AssignedTo: 2}]
      ]);
      const ensureAttribute = () => callTool(bridge.baseUrl, "grist_change_structure", {
        action: "access_rule_group", documentId, mode: "ensure",
        target: {userAttributeName: "Personnel"},
        definition: {tableId: personnelTable, lookupColId: "Lookup",
          source: {kind: "link_key", name: "Gate"}}
      }) as Promise<{changed: boolean; persistedDefinitionVerified: boolean}>;
      const attribute = await ensureAttribute(), attributeReplay = await ensureAttribute();
      assertThat(attribute.changed && attribute.persistedDefinitionVerified &&
        !attributeReplay.changed && attributeReplay.persistedDefinitionVerified,
        "linkkey_attribute_not_reconciled");
      const ownerCondition = {kind: "user_access", operator: "equals", role: "owner"};
      const everyone = {kind: "everyone"};
      const full = {read: "allow", update: "allow", create: "allow", delete: "allow"};
      const deny = {read: "deny", update: "deny", create: "deny", delete: "deny"};
      const read = {read: "allow", update: "unspecified", create: "unspecified", delete: "unspecified"};
      const controlCondition = {kind: "all", conditions: [
        {kind: "match_boolean", columnId: "PublicControl", operator: "equals", value: true},
        {kind: "user_access", operator: "equals", role: "viewer"},
        {kind: "user_login_status", operator: "equals", value: true}
      ]};
      const ensurePolicy = (target: Record<string, unknown>, rules: unknown[]) =>
        callTool(bridge.baseUrl, "grist_change_structure", {
          action: "access_rule_group", documentId, mode: "ensure", target, rules
        }) as Promise<{changed: boolean; persistedDefinitionVerified: boolean}>;
      for (const [target, rules] of [
        [{tableId: personnelTable}, [
          {condition: ownerCondition, permissions: full}, {condition: everyone, permissions: deny}
        ]],
        [{tableId, columnIds: ["Gate"]}, [
          {condition: {kind: "user_access", operator: "not_equals", role: "owner"},
            permissions: {read: "deny", update: "unspecified"}}
        ]]
      ] as const) {
        const applied = await ensurePolicy(target, [...rules]);
        const replay = await ensurePolicy(target, [...rules]);
        assertThat(applied.changed && applied.persistedDefinitionVerified &&
          !replay.changed && replay.persistedDefinitionVerified, "linkkey_attribute_protection_not_reconciled");
      }
      const attributeRules = [
        {condition: ownerCondition, permissions: full},
        {condition: controlCondition, permissions: read},
        {condition: {kind: "all", conditions: [
          {kind: "user_attribute_flag", attributeName: "Personnel", attributeColumnId: "Active"},
          {kind: "match_user_attribute", operator: "equals", columnId: "AssignedTo",
            attributeName: "Personnel", attributeColumnId: "id"}
        ]}, permissions: read},
        {condition: everyone, permissions: deny}
      ];
      const replaced = await callTool(bridge.baseUrl, "grist_change_structure", {
        action: "access_rule_group", documentId, mode: "replace",
        target: {tableId}, rules: attributeRules
      }) as {changed: boolean; persistedDefinitionVerified: boolean};
      const reconciled = await ensurePolicy({tableId}, attributeRules);
      assertThat(replaced.changed && replaced.persistedDefinitionVerified &&
        !reconciled.changed && reconciled.persistedDefinitionVerified, "linkkey_attribute_policy_not_reconciled");
      const attributeScope = "authenticated_viewer_link_key_user_attribute_visibility";
      const qualifyAttribute = async (id: string, expected: Exclude<VisibleRows, "both">, token?: string) => {
        const observed = await observePage(driverBase, sessionId, urlFor(token), [tokenA, tokenB])
          .catch(() => undefined);
        const status = linkKeyAttributeStatus(expected, observed);
        console.log(JSON.stringify({version, surface, scope: attributeScope, id, expected,
          observed: observed?.rows ?? "UNKNOWN", status, noVisibleToken: observed?.noVisibleToken ?? null}));
        if (status !== "PASS") process.exitCode = 1;
      };
      for (const {id, expected, token} of cases) await qualifyAttribute(id, expected, token);
      const setActive = (active: boolean) => callTool(bridge.baseUrl, "grist_change_records", {
        action: "update", documentId, tableId: personnelTable,
        records: [{id: 2, fields: {Active: active}}]
      });
      await setActive(false);
      await qualifyAttribute("disabled-lookup-row", "none", tokenB);
      await setActive(true);
      await qualifyAttribute("reactivated-lookup-row", "beta", tokenB);
    } finally {
      await driverRequest(driverBase, "DELETE", "/session/" + sessionId).catch(() => {});
      driver.kill("SIGTERM");
    }
  } finally {
    await stopBridge(bridge.child);
  }
}

async function main(): Promise<void> {
  let target: DisposableGrist;
  try {
    target = await openDisposableGrist(
      process.env.GIA_QUALIFICATION_CONTAINER ?? "", process.env.GRIST_COMPAT_VERSION ?? ""
    );
  } catch {
    console.log(JSON.stringify({ surface, scope, stage: "disposable_provenance", status: "NOT_TESTED" }));
    process.exitCode = 1;
    return;
  }
  await run(target).catch(() => {
    console.log(JSON.stringify({ version: target.version, surface, scope,
      stage: "synthetic_browser_setup", status: "NOT_TESTED" }));
    process.exitCode = 1;
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
