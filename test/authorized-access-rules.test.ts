import assert from "node:assert/strict";
import test from "node:test";
import { nativeAclFixture } from "./fixtures/native-acl.js";

import type { AuditLogger } from "../src/audit/auditLogger.js";
import type { AuthorizationService } from "../src/auth/authorizationService.js";
import type { GristCapability, Principal } from "../src/auth/principal.js";
import {
  type AccessRuleMutationPlan,
  type AccessRulePatchPlan,
  type AccessRuleColumnRetargetPlan
} from "../src/grist/accessRules.js";
import { AuthorizedGristService } from "../src/grist/authorizedService.js";
import { SchemaWriteVerificationError, type GristService } from "../src/grist/service.js";
import { GristApiError, GristTransportError } from "../src/grist/client.js";
import { errorResult } from "../src/mcp/results.js";
import type { GristUiActionsAdapter } from "../src/grist/uiActionsAdapter.js";

const principal: Principal = {
  id: "authorized-acl-test",
  transport: "mcp",
  grants: [
    {
      documentIds: ["doc-1"],
      workspaceIds: [],
      capabilities: ["doc:read", "doc.schema:write"]
    }
  ]
};

function harness(options: { applyWrite?: boolean; persistedPredicate?: string;
  aclChangesBeforeWrite?: boolean; existingGroup?: boolean; columnGroup?: boolean; ambiguousScope?: boolean; existingAttribute?: boolean; mixedGroup?: boolean; shareResponse?: unknown;
  writeError?: Error; postReadError?: Error; guardFixture?: boolean; denyGrant?: boolean; denyOwner?: boolean } = {}) {
  const resources: Array<{ id: number; fields: Record<string, unknown> }> = [
    { id: 1, fields: { tableId: "*", colIds: "*" } }
  ];
  const rules: Array<{ id: number; fields: Record<string, unknown> }> = [
    {
      id: 10,
      fields: {
        resource: 1,
        aclFormula: "user.LinkKey.token == 'do-not-expose'",
        aclFormulaParsed: nativeAclFixture("user.LinkKey.token == 'do-not-expose'"),
        permissionsText: "-R",
        rulePos: 1,
        memo: "sensitive memo"
      }
    }
  ];
  if (options.guardFixture) rules.length = 0; // The native guard protects arbitrary existing default policy.
  if (options.existingGroup || options.mixedGroup || options.columnGroup) {
    resources.push({ id: 3, fields: { tableId: "Projects", colIds: options.columnGroup ? "Title" : "*" } });
    rules.push({ id: 12, fields: { resource: 3, aclFormula: "",
      aclFormulaParsed: "", permissionsText: "+R", rulePos: 3 } });
  }
  if (options.ambiguousScope) {
    resources.push({id: 4, fields: {tableId: "Projects", colIds: "Title,ShareToken"}});
    resources.push({id: 5, fields: {tableId: "Projects", colIds: "OwnerEmail"}});
    rules.push({id: 15, fields: {resource: 4, aclFormula: "", aclFormulaParsed: "",
      permissionsText: "-R", rulePos: 4}});
    rules.push({id: 16, fields: {resource: 5, aclFormula: "", aclFormulaParsed: "",
      permissionsText: "+R", rulePos: 5}});
  }
  if (options.mixedGroup) {
    rules.push({id: 14, fields: {resource: 3, aclFormula: "user.Access == VIEWER",
      aclFormulaParsed: nativeAclFixture("user.Access == VIEWER"), permissionsText: "-R", rulePos: 2}});
  }
  if (options.existingAttribute) {
    rules.push({ id: 13, fields: { resource: 1, aclFormula: "",
      aclFormulaParsed: "", permissionsText: "", rulePos: 4,
      userAttributes: JSON.stringify({
        name: "Mentor", tableId: "Projects", lookupColId: "OwnerEmail", charId: "Email"
      }) } });
  }
  let nextResourceId = 2;
  let nextRuleId = 20;
  let ruleReads = 0;
  const inspectionReads:string[]=[];
  let mutationCalls = 0;
  const beginWrite = () => { mutationCalls++; if (options.writeError) throw options.writeError; };
  const capabilities: Array<GristCapability | null> = [];
  const ownerChecks: string[] = [];
  const writes: AccessRuleMutationPlan[] = [];
  const patches: AccessRulePatchPlan[] = [];
  const retargets: AccessRuleColumnRetargetPlan[] = [];

  const inner = {
    maxReadRecords: 5000,
    maxWriteRecords: 500,
    writeBatchRecords: 200,
    maxSchemaItems: 100,
    assertDocumentOwner: async (documentId: string) => {
      ownerChecks.push(documentId);
      if(options.denyOwner)throw new Error("Owner required.");
    },
    queryRecords: async (_documentId: string, tableId: string, queryOptions?: unknown) => {
      inspectionReads.push(tableId);
      if (tableId === "_grist_Shares") {
        assert.deepEqual(queryOptions, { limit: 1, hidden: true });
        assert.equal(ownerChecks.at(-1), _documentId);
        if (options.shareResponse instanceof Error) throw options.shareResponse;
        return options.shareResponse ?? { records: [] };
      }
      if (tableId === "_grist_ACLResources") return { records: resources };
      if (tableId === "_grist_ACLRules") {
        ruleReads++;
        if (mutationCalls && options.postReadError) throw options.postReadError;
        if (options.aclChangesBeforeWrite && ruleReads === 2) {
          rules.push({ id: 11, fields: { resource: 1, aclFormula: "",
            aclFormulaParsed: "", permissionsText: "-U", rulePos: 2 } });
        }
        return { records: rules };
      }
      if (tableId === "_grist_Tables") {
        return { records: [{ id: 100, fields: { tableId: "Projects" } }] };
      }
      if (tableId === "_grist_Tables_column") {
        return {
          records: [
            {
              id: 101,
              fields: { parentId: 100, colId: "OwnerEmail", type: "Text" }
            },
            {
              id: 102,
              fields: { parentId: 100, colId: "Title", type: "Text" }
            },
            {
              id: 103,
              fields: { parentId: 100, colId: "ShareToken", type: "Text" }
            }
          ]
        };
      }
      return { records: [] };
    }
  } as unknown as GristService;

  const authorization = {
    assertDocumentAllowed: async (
      _principal: Principal,
      documentId: string,
      capability: GristCapability | null
    ) => {
      capabilities.push(capability);
      if(options.denyGrant)throw new Error("Missing grant.");
      return documentId;
    }
  } as unknown as AuthorizationService;

  const audit = {
    nextRequestId: () => "request-acl",
    record: () => undefined
  } as unknown as AuditLogger;

  const uiActions = {
    retargetAccessRuleColumns: async (_id: string, plan: AccessRuleColumnRetargetPlan) => {
      retargets.push(plan);
      beginWrite();
      if (options.applyWrite === false) return;
      const index = resources.findIndex(r => r.id === plan.resourceRecordId);
      const resource = resources[index]!;
      resources[index] = {...resource, fields: {...resource.fields, colIds: plan.colIds}};
    },
    patchAccessRule: async (_id: string, plan: AccessRulePatchPlan) => {
      patches.push(plan);
      beginWrite();
      if (options.applyWrite === false) return;
      const index = rules.findIndex(r => r.id === plan.ruleId);
      if ("remove" in plan) {
        rules.splice(index, 1);
        return;
      }
      const rule = rules[index]!;
      rules[index] = {...rule, fields: {...rule.fields, ...plan.fields}};
    },
    ensureOwnerSchemaGuard: async () => { beginWrite(); },
    mutateUserAttribute: async () => {
      beginWrite();
      if (options.applyWrite === false) return;
      throw new Error("Unexpected user-attribute write");
    },
    mutateAccessRuleGroup: async (_documentId: string, plan: AccessRuleMutationPlan) => {
      writes.push(plan);
      beginWrite();
      if (options.applyWrite === false || plan.mode === "noop") return;

      if (plan.mode === "create") {
        const resourceId = nextResourceId++;
        resources.push({
          id: resourceId,
          fields: {
            tableId: plan.target.tableId,
            colIds:
              plan.target.columnIds.length === 0
                ? "*"
                : plan.target.columnIds.join(",")
          }
        });
        for (const write of plan.rules) {
          rules.push({
            id: nextRuleId++,
            fields: {
              resource: resourceId,
              aclFormula: write.aclFormula,
              aclFormulaParsed: options.persistedPredicate ?? nativeAclFixture(write.aclFormula),
              permissionsText: write.permissionsText,
              rulePos: write.rulePos
            }
          });
        }
      }
    }
  } as unknown as GristUiActionsAdapter;

  return {
    service: new AuthorizedGristService(
      inner,
      authorization,
      audit,
      principal,
      uiActions
    ),
    capabilities,
    ownerChecks,
    writes,
    patches,
    retargets,
    getMutationCalls: () => mutationCalls,
    inspectionReads, getRuleReads: () => ruleReads
  };
}

test("ACL inspection uses doc:read and redacts protected persisted content", async () => {
  const { service, capabilities, ownerChecks } = harness();
  const result = await service.inspectAccessRules("doc-1") as any;

  assert.equal(capabilities.at(-1), "doc:read");
  assert.deepEqual(ownerChecks, ["doc-1"]);
  assert.equal(result.documentId, "doc-1");
  assert.equal(result.protectedPersistedGroupCount, 1);
  assert.deepEqual(result.groups, []);
  assert.equal(result.effectiveEnforcementVerified, false);
  assert.doesNotMatch(JSON.stringify(result), /do-not-expose|sensitive memo|LinkKey/);
});

test("ACL share context is a bounded, secret-safe metadata observation", async () => {
  for (const [shareResponse, metadataObservation] of [
    [{ records: [] }, "empty_result"],
    [{ records: [{ id: 1, fields: { linkId: "private-link-id", options: "private-options" } }] }, "row_observed"],
    [{ records: [{ id: 0 }] }, "unknown"],
    [{ records: [{ id: 1 }, { id: 2 }] }, "unknown"],
    [{ missing: true }, "unknown"],
    [new Error("private-native-error"), "unknown"]
  ] as const) {
    const { service, writes, capabilities } = harness({ shareResponse });
    const result = await service.inspectAccessRules("doc-1") as any;
    assert.deepEqual(result.sharePolicyContext, { metadataObservation, effectiveRulesObserved: false });
    assert.deepEqual(result.groups, []);
    assert.equal(result.effectiveEnforcementVerified, false);
    assert.deepEqual(capabilities, ["doc:read"]);
    assert.deepEqual(writes, []);
    assert.doesNotMatch(JSON.stringify(result), /private-link-id|private-options|private-native-error/);
  }
});

test("ACL policy coverage uses the same read and Owner boundary without writing", async () => {
  const { service, capabilities, ownerChecks, writes } = harness();
  const result = await service.inspectAccessRules("doc-1", undefined, {
    target: { kind: "table", tableId: "Projects" }, operation: "read"
  }) as any;
  assert.deepEqual(capabilities, ["doc:read"]);
  assert.deepEqual(ownerChecks, ["doc-1"]);
  assert.deepEqual(writes, []);
  assert.equal(result.policyCoverage.persistedStatus, "UNKNOWN");
  assert.equal(result.policyCoverage.defaultPolicy.persisted, "PROTECTED");
  assert.doesNotMatch(JSON.stringify(result), /do-not-expose|sensitive memo|LinkKey/);
});

test("Every ordinary ACL mutation detects changed native policy before writing", async () => {
  for (const mode of ["create", "ensure", "replace", "delete"] as const) {
    const { service, capabilities, ownerChecks, writes } = harness({
      aclChangesBeforeWrite: true, existingGroup: mode === "replace" || mode === "delete"
    });
    await assert.rejects(() => service.changeAccessRuleGroup("doc-1", { tableId: "Projects" }, mode,
      mode === "delete" ? undefined : [
        { condition: { kind: "everyone" }, permissions: { read: "deny", update: "unspecified" } }
      ]), /state changed before mutation/, mode);
    assert.deepEqual(capabilities, ["doc.schema:write"]);
    assert.deepEqual(ownerChecks, ["doc-1"]);
    assert.deepEqual(writes, []);
  }
});

test("Every user-attribute mutation detects changed native policy before writing", async () => {
  for (const mode of ["create", "ensure", "replace", "delete"] as const) {
    const { service, capabilities, ownerChecks } = harness({
      aclChangesBeforeWrite: true, existingAttribute: mode === "replace" || mode === "delete"
    });
    await assert.rejects(() => service.changeAccessRuleGroup("doc-1", { userAttributeName: "Mentor" },
      mode, undefined, mode === "delete" ? undefined : {
        tableId: "Projects", lookupColId: "ShareToken",
        source: { kind: "user_property", property: "Email" }
      }), /state changed before mutation/, mode);
    assert.deepEqual(capabilities, ["doc.schema:write"]);
    assert.deepEqual(ownerChecks, ["doc-1"]);
  }
});

test("Identical ACL ensure and replace remain read-only no-ops", async () => {
  for (const mode of ["ensure", "replace"] as const) {
    const { service, writes } = harness({ existingGroup: true, aclChangesBeforeWrite: true });
    const result = await service.changeAccessRuleGroup("doc-1", { tableId: "Projects" }, mode, [
      { condition: { kind: "everyone" }, permissions: { read: "allow", update: "unspecified" } }
    ]) as { changed: boolean };
    assert.equal(result.changed, false);
    assert.deepEqual(writes, []);
  }
});

test("ACL mutation requires doc.schema:write and verifies exact persisted target state", async () => {
  const { service, capabilities, ownerChecks, writes } = harness();
  const result = await service.changeAccessRuleGroup(
    "doc-1",
    { tableId: "Projects", columnIds: ["OwnerEmail"] },
    "create",
    [
      {
        condition: {
          kind: "match_user",
          operator: "equals",
          columnId: "OwnerEmail",
          userProperty: "Email"
        },
        permissions: { read: "allow", update: "allow" }
      },
      {
        condition: { kind: "everyone" },
        permissions: { read: "deny", update: "deny" }
      }
    ]
  ) as any;

  assert.equal(capabilities.at(-1), "doc.schema:write");
  assert.deepEqual(ownerChecks, ["doc-1"]);
  assert.equal(writes.length, 1);
  assert.deepEqual(result, {
    documentId: "doc-1",
    target: { tableId: "Projects", columnIds: ["OwnerEmail"] },
    mode: "create",
    changed: true,
    ruleCount: 2,
    persistedDefinitionVerified: true,
    effectiveEnforcementVerified: false
  });
});

test("ACL acknowledged write divergence forbids replay without claiming verified persistence", async () => {
  const { service, writes } = harness({ applyWrite: false });

  await assert.rejects(
    () =>
      service.changeAccessRuleGroup(
        "doc-1",
        { tableId: "Projects" },
        "create",
        [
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
      ),
    (error: unknown) => {
      assert.ok(error instanceof SchemaWriteVerificationError);
      assert.equal(error.effectState, "APPLIED");
      assert.match(error.message, /could not be verified/i);
      assert.match(error.message, /do not retry the whole operation blindly/i);
      return true;
    }
  );
  assert.equal(writes.length, 1);
});


test("ACL metadata disagreement makes the first acknowledged write unverified and refuses replacement before writing", async () => {
  const { service, writes } = harness({ persistedPredicate: '["Const",true]' });
  const rules = [{
    condition: { kind: "match_user", operator: "equals", columnId: "OwnerEmail", userProperty: "Email" },
    permissions: { read: "allow", update: "unspecified" }
  }] as const;
  const target = { tableId: "Projects" };
  await assert.rejects(() => service.changeAccessRuleGroup("doc-1", target, "create", [...rules]),
    SchemaWriteVerificationError);
  assert.equal(writes.length, 1);
  await assert.rejects(() => service.changeAccessRuleGroup("doc-1", target, "replace", [...rules]),
    /cannot be modified/);
  assert.equal(writes.length, 1);
});

test("ACL inspection fails before metadata reads when native owner proof is absent", async () => {
  let metadataReads = 0;
  const inner = {
    maxReadRecords: 5000,
    maxWriteRecords: 500,
    writeBatchRecords: 200,
    maxSchemaItems: 100,
    assertDocumentOwner: async () => {
      throw new Error("Grist document owner access is required");
    },
    queryRecords: async () => {
      metadataReads += 1;
      return { records: [] };
    }
  } as unknown as GristService;
  const authorization = {
    assertDocumentAllowed: async (_principal: Principal, documentId: string) => documentId
  } as unknown as AuthorizationService;
  const audit = {
    nextRequestId: () => "request-acl-owner-denied",
    record: () => undefined
  } as unknown as AuditLogger;
  const service = new AuthorizedGristService(
    inner,
    authorization,
    audit,
    principal,
    {} as GristUiActionsAdapter
  );

  await assert.rejects(
    () => service.inspectAccessRules("doc-1"),
    /owner access is required/i
  );
  assert.equal(metadataReads, 0);
});


test("ACL mutation accepts a typed LinkKey name without accepting a secret value", async () => {
  const { service, writes } = harness();
  const result = await service.changeAccessRuleGroup(
    "doc-1",
    { tableId: "Projects", columnIds: ["ShareToken"] },
    "create",
    [
      {
        condition: {
          kind: "match_link_key",
          operator: "equals",
          columnId: "ShareToken",
          linkKeyName: "StageToken"
        },
        permissions: { read: "allow", update: "unspecified" }
      },
      {
        condition: { kind: "everyone" },
        permissions: { read: "deny", update: "unspecified" }
      }
    ]
  ) as any;

  assert.equal(writes.length, 1);
  assert.equal(writes[0]?.rules[0]?.aclFormula, "rec.ShareToken == user.LinkKey.StageToken");
  assert.deepEqual(result, {
    documentId: "doc-1",
    target: { tableId: "Projects", columnIds: ["ShareToken"] },
    mode: "create",
    changed: true,
    ruleCount: 2,
    persistedDefinitionVerified: true,
    effectiveEnforcementVerified: false
  });
});

test("local ACL permission patch uses Owner/schema authorization and shared stale-state guard", async () => {
  const target = {tableId: "Projects"};
  const expected = {condition: {kind: "everyone"},
    permissions: {read: "allow", update: "unspecified"}} as const;
  const replacement = {read: "deny", update: "unspecified"} as const;
  const stale = harness({existingGroup: true, aclChangesBeforeWrite: true});
  await assert.rejects(() => stale.service.patchAccessRule("doc-1", target, expected, {permissions: replacement}),
    /state changed before mutation/);
  assert.deepEqual(stale.capabilities, ["doc.schema:write"]);
  assert.deepEqual(stale.ownerChecks, ["doc-1"]);
  assert.deepEqual(stale.patches, []);
  const noOp = await stale.service.patchAccessRule("doc-1", target, expected, {permissions: expected.permissions}) as any;
  assert.equal(noOp.changed, false);
  assert.deepEqual(stale.patches, []);

  const good = harness({existingGroup: true});
  const result = await good.service.patchAccessRule("doc-1", target, expected, {permissions: replacement}) as any;
  assert.equal(result.changed, true);
  assert.equal(result.persistedDefinitionVerified, true);
  assert.equal(result.effectiveEnforcementVerified, false);
  assert.equal(good.patches.length, 1);
  const lost = harness({existingGroup: true, applyWrite: false});
  await assert.rejects(() => lost.service.patchAccessRule("doc-1", target, expected, {permissions: replacement}),
    SchemaWriteVerificationError);
  assert.equal(lost.patches.length, 1);
});

test("local ACL removal shares authorization, stale-state guard and acknowledged effect reporting", async () => {
  const target = {tableId: "Projects"};
  const expected = {condition: {kind: "user_access", operator: "equals", role: "viewer"},
    permissions: {read: "deny", update: "unspecified"}} as const;
  const stale = harness({mixedGroup: true, aclChangesBeforeWrite: true});
  await assert.rejects(() => stale.service.patchAccessRule("doc-1", target, expected, {remove: true}),
    /state changed before mutation/);
  assert.deepEqual(stale.patches, []);
  const good = harness({mixedGroup: true});
  const result = await good.service.patchAccessRule("doc-1", target, expected, {remove: true}) as any;
  assert.equal(result.changed, true);
  assert.equal(result.persistedDefinitionVerified, true);
  assert.equal(result.effectiveEnforcementVerified, false);
  assert.deepEqual(good.capabilities, ["doc.schema:write"]);
  assert.deepEqual(good.ownerChecks, ["doc-1"]);
  assert.deepEqual(good.patches, [{ruleId: 14, changed: true, remove: true}]);
  await assert.rejects(() => good.service.patchAccessRule("doc-1", target, expected, {remove: true}),
    /absent or ambiguous/);
  assert.equal(good.patches.length, 1);
  const lost = harness({mixedGroup: true, applyWrite: false});
  await assert.rejects(() => lost.service.patchAccessRule("doc-1", target, expected, {remove: true}),
    SchemaWriteVerificationError);
  assert.equal(lost.patches.length, 1);
});

test("ACL column retarget is Owner/schema-gated, detects staleness and verifies persisted effects", async () => {
  const target = {tableId: "Projects", columnIds: ["Title"]};
  const expected = [{condition: {kind: "everyone"},
    permissions: {read: "allow", update: "unspecified"}}] as const;
  const stale = harness({columnGroup: true, aclChangesBeforeWrite: true});
  await assert.rejects(() => stale.service.retargetAccessRuleColumns("doc-1", target, expected, ["OwnerEmail"]),
    /state changed before mutation/);
  assert.equal(stale.retargets.length, 0);
  const good = harness({columnGroup: true});
  const result = await good.service.retargetAccessRuleColumns("doc-1", target, expected, ["OwnerEmail"]) as any;
  assert.equal(good.capabilities.at(-1), "doc.schema:write");
  assert.equal(good.ownerChecks[0], "doc-1");
  assert.equal(good.retargets.length, 1);
  assert.equal(result.persistedDefinitionVerified, true);
  assert.equal(result.effectiveEnforcementVerified, false);
  const noop = await good.service.retargetAccessRuleColumns("doc-1", result.target, expected, ["OwnerEmail"]) as any;
  assert.equal(noop.changed, false);
  assert.equal(good.retargets.length, 1);
  const lost = harness({columnGroup: true, applyWrite: false});
  await assert.rejects(() => lost.service.retargetAccessRuleColumns("doc-1", target, expected, ["OwnerEmail"]),
    SchemaWriteVerificationError);
});

test("Owner inspection can observe ambiguous scopes but even unrelated ACL writes fail closed", async () => {
  const h = harness({columnGroup: true, ambiguousScope: true});
  const view = await h.service.inspectAccessRules("doc-1") as any;
  assert.equal(h.ownerChecks[0], "doc-1");
  assert.equal(view.mutationBlockedByAmbiguousScope, true);
  assert.equal(view.groups.filter((group: any) => group.scopeAmbiguous).length, 2);
  const target = {tableId: "Projects", columnIds: ["OwnerEmail"]};
  assert.equal(view.groups.find((group: any) => group.target.columnIds[0] === "OwnerEmail").editable, true);
  const expected = {condition: {kind: "everyone"}, permissions: {read: "allow", update: "unspecified"}} as const;
  await assert.rejects(() => h.service.changeAccessRuleGroup("doc-1", target, "replace", [expected]), /Overlapping ACL column resources/);
  await assert.rejects(() => h.service.patchAccessRule("doc-1", target, expected, {permissions: {read: "deny", update: "unspecified"}}), /Overlapping ACL column resources/);
  await assert.rejects(() => h.service.retargetAccessRuleColumns("doc-1", target, [expected], ["OwnerEmail"]), /Overlapping ACL column resources/);
  assert.equal(h.writes.length + h.patches.length + h.retargets.length, 0);
});


test("ACL writes share the acknowledgement boundary without leaking private policy diagnostics", async () => {
  const privateDiagnostic = "secret-native-acl-diagnostic";
  const expected = {condition: {kind:"everyone"},permissions:{read:"allow",update:"unspecified"}} as const;
  const replacement = {permissions:{read:"deny",update:"unspecified"}} as const;
  const operations = ["group","patch","retarget","attribute","guard"] as const;
  for (const operation of operations) {
    for (const scenario of ["acknowledged_mismatch","acknowledged_read_failure","http_uncertain","transport_uncertain"] as const) {
      const writeError = scenario==="http_uncertain" ? new GristApiError("Grist API request failed with HTTP 503",503,privateDiagnostic,"UNCERTAIN")
        : scenario==="transport_uncertain" ? new GristTransportError("Grist API request failed before an HTTP response was received.","UNCERTAIN",new Error(privateDiagnostic)) : undefined;
      const h=harness({
        existingGroup:operation==="patch",columnGroup:operation==="retarget",guardFixture:operation==="guard",applyWrite:false,
        ...(writeError ? {writeError} : {}),
        ...(scenario==="acknowledged_read_failure" ? {postReadError:new Error(privateDiagnostic)} : {})
      });
      const target={tableId:"Projects"};
      const request=operation==="group" ? h.service.changeAccessRuleGroup("doc-1",target,"create",[expected])
        : operation==="patch" ? h.service.patchAccessRule("doc-1",target,expected,replacement)
        : operation==="retarget" ? h.service.retargetAccessRuleColumns("doc-1",{...target,columnIds:["Title"]},[expected],["OwnerEmail"])
        : operation==="attribute" ? h.service.changeAccessRuleGroup("doc-1",{userAttributeName:"Mentor"},"create",undefined,
          {tableId:"Projects",lookupColId:"OwnerEmail",source:{kind:"user_property",property:"Email"}})
        : h.service.ensureOwnerSchemaGuard("doc-1",true);
      await assert.rejects(request,(error:unknown)=>{
        const result=JSON.parse(errorResult(error).content[0]!.text);
        assert.equal(result.retryWholeOperation,false);
        if (scenario.startsWith("acknowledged")) {
          assert.equal(result.code,"write_verification_failed");
          assert.equal(result.operation,"access_rule_group");
          assert.equal(result.effectState,"APPLIED");
          assert.equal(result.postconditionVerified,false);
        } else {
          assert.equal(result.code,"uncertain_write");
          assert.equal(result.effectState,"UNCERTAIN");
          assert.equal(result.status,scenario==="http_uncertain" ? 503 : undefined);
        }
        assert.doesNotMatch(JSON.stringify(result),/secret-native-acl-diagnostic|do-not-expose|sensitive memo|LinkKey/);
        return true;
      },operation+":"+scenario);
      assert.equal(h.getMutationCalls(),1);
      assert.deepEqual(h.capabilities,["doc.schema:write"]);
      assert.deepEqual(h.ownerChecks,["doc-1"]);
      assert.equal(h.getRuleReads(),(operation==="guard" ? 1 : 2)+(scenario.startsWith("acknowledged") ? 1 : 0));
    }
  }
});

test("ACL previews share all four planning branches, redact policy and never mutate",async()=>{
  const target={tableId:"Projects"}, columnTarget={...target,columnIds:["Title"]};
  const allow={condition:{kind:"everyone"},permissions:{read:"allow",update:"unspecified"}} as const;
  const deny={...allow,permissions:{read:"deny",update:"unspecified"}} as const;
  const attr={tableId:"Projects",lookupColId:"OwnerEmail",source:{kind:"user_property",property:"Email"}} as const;
  const attrTarget={userAttributeName:"Mentor"};
  const preview={preview:true};
  const result=(pendingChange:boolean)=>({documentId:"doc-1",preview:true,pendingChange});
  const group=harness();
  assert.deepEqual(await group.service.changeAccessRuleGroup("doc-1",target,"ensure",[deny],undefined,preview),result(true));
  const existing=harness({existingGroup:true});
  assert.deepEqual(await existing.service.changeAccessRuleGroup("doc-1",target,"ensure",[allow],undefined,preview),result(false));
  assert.deepEqual(await existing.service.patchAccessRule("doc-1",target,allow,{permissions:deny.permissions},preview),result(true));
  assert.deepEqual(await existing.service.patchAccessRule("doc-1",target,allow,{permissions:allow.permissions},preview),result(false));
  const column=harness({columnGroup:true});
  assert.deepEqual(await column.service.retargetAccessRuleColumns("doc-1",columnTarget,[allow],["OwnerEmail"],preview),result(true));
  assert.deepEqual(await column.service.retargetAccessRuleColumns("doc-1",columnTarget,[allow],["Title"],preview),result(false));
  const attribute=harness({existingAttribute:true});
  assert.deepEqual(await attribute.service.changeAccessRuleGroup("doc-1",attrTarget,"ensure",undefined,attr,preview),result(false));
  assert.deepEqual(await attribute.service.changeAccessRuleGroup("doc-1",attrTarget,"replace",undefined,{...attr,lookupColId:"ShareToken"},preview),result(true));
  for(const h of [group,existing,column,attribute]){
    assert.equal(h.getMutationCalls(),0);
    assert.ok(h.capabilities.every(c=>c==="doc.schema:write"));
    assert.equal(h.capabilities.length,h.ownerChecks.length);
  }
  assert.equal(group.getRuleReads(),2);
  assert.equal(existing.getRuleReads(),4);
  assert.equal(column.getRuleReads(),3);
  assert.equal(attribute.getRuleReads(),3);
});

test("ACL previews refuse missing authority, stale policy and ambiguous expected rules",async()=>{
  const target={tableId:"Projects"};
  const allow={condition:{kind:"everyone"},permissions:{read:"allow",update:"unspecified"}} as const;
  const deny={...allow,permissions:{read:"deny",update:"unspecified"}} as const;
  const preview={preview:true};
  for(const options of [{denyGrant:true},{denyOwner:true}]){
    const h=harness(options);
    await assert.rejects(h.service.changeAccessRuleGroup("doc-1",target,"ensure",[deny],undefined,preview),/grant|Owner/);
    assert.equal(h.getRuleReads(),0);
    assert.equal(h.getMutationCalls(),0);
  }
  const staleGroup=harness({aclChangesBeforeWrite:true});
  await assert.rejects(staleGroup.service.changeAccessRuleGroup("doc-1",target,"ensure",[deny],undefined,preview),/state changed before mutation/);
  const stalePatch=harness({existingGroup:true,aclChangesBeforeWrite:true});
  await assert.rejects(stalePatch.service.patchAccessRule("doc-1",target,allow,{permissions:deny.permissions},preview),/state changed before mutation/);
  const staleRetarget=harness({columnGroup:true,aclChangesBeforeWrite:true});
  await assert.rejects(staleRetarget.service.retargetAccessRuleColumns("doc-1",{...target,columnIds:["Title"]},[allow],["OwnerEmail"],preview),/state changed before mutation/);
  const staleAttr=harness({existingAttribute:true,aclChangesBeforeWrite:true});
  await assert.rejects(staleAttr.service.changeAccessRuleGroup("doc-1",{userAttributeName:"Mentor"},"replace",undefined,
    {tableId:"Projects",lookupColId:"ShareToken",source:{kind:"user_property",property:"Email"}},preview),/state changed before mutation/);
  const staleExpected=harness({existingGroup:true});
  await assert.rejects(staleExpected.service.patchAccessRule("doc-1",target,deny,{permissions:allow.permissions},preview),/absent or ambiguous/);
  for(const h of [staleGroup,stalePatch,staleRetarget,staleAttr,staleExpected])assert.equal(h.getMutationCalls(),0);
});

test("focused ACL checks share native policy acquisition without returning the policy inventory",async()=>{
  const checks=[
    {kind:"schema_impact",target:{kind:"column",tableId:"Projects",columnId:"Title"}},
    {kind:"policy_coverage",target:{kind:"table",tableId:"Projects"},operation:"read"},
    {kind:"policy_coverage",target:{kind:"table",tableId:"Projects"},operation:"update"},
    {kind:"policy_coverage",target:{kind:"column",tableId:"Projects",columnId:"Title"},operation:"delete"}
  ] as const;
  const options={mixedGroup:true,existingAttribute:true,shareResponse:{records:[{id:7,fields:{linkId:"private-link"}}]}};
  const h=harness(options);
  const observed=await h.service.inspectAccessRuleChecks("doc-1",checks);
  const controls=harness(options);
  const observations=await Promise.all(checks.map(async check=>{
    const result=await controls.service.inspectAccessRules("doc-1",check.kind==="schema_impact"?check.target:undefined,
      check.kind==="policy_coverage"?check:undefined) as Record<string,unknown>;
    return {kind:check.kind,observation:check.kind==="schema_impact"?result.schemaChangeImpact:result.policyCoverage};
  }));
  assert.deepEqual(observed,{documentId:"doc-1",sharePolicyContext:{metadataObservation:"row_observed",effectiveRulesObserved:false},observations});
  assert.deepEqual(h.inspectionReads,["_grist_ACLResources","_grist_ACLRules","_grist_Tables","_grist_Tables_column","_grist_Shares"]);
  assert.deepEqual(h.capabilities,["doc:read"]);
  assert.deepEqual(h.ownerChecks,["doc-1"]);
  assert.equal(h.getMutationCalls(),0);
  assert.equal(controls.inspectionReads.length,20);
  assert.doesNotMatch(JSON.stringify(observed),/do-not-expose|sensitive memo|private-link/);
  const unknown=harness({...options,shareResponse:new Error("private-error")});
  assert.deepEqual(await unknown.service.inspectAccessRuleChecks("doc-1",[checks[0]]),
    {documentId:"doc-1",sharePolicyContext:{metadataObservation:"unknown",effectiveRulesObserved:false},observations:[observations[0]]});
  for(const opts of [{denyGrant:true},{denyOwner:true}]){
    const denied=harness(opts);
    await assert.rejects(denied.service.inspectAccessRuleChecks("doc-1",checks),/grant|Owner/);
    assert.deepEqual(denied.inspectionReads,[]);
  }
  for(const invalid of [[],[checks[0],checks[0]],Array(9).fill(checks[0]),
    [{...checks[0],target:{kind:"column",tableId:"Projects",columnId:"gristHelper_Private"}}],
    [{...checks[1],operation:"schema"}],[{...checks[0],operation:"read"}]]){
    const bad=harness();
    await assert.rejects(bad.service.inspectAccessRuleChecks("doc-1",invalid as never),/distinct public/);
    assert.deepEqual(bad.inspectionReads,[]);
  }
  const absent=harness();
  await assert.rejects(absent.service.inspectAccessRuleChecks("doc-1",[checks[0],
    {kind:"schema_impact",target:{kind:"column",tableId:"Projects",columnId:"Missing"}}]),/does not exist/);
  assert.equal(absent.getMutationCalls(),0);
});
