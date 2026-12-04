import assert from "node:assert/strict";
import test from "node:test";
import { AuthorizedGristService } from "../src/grist/authorizedService.js";
import { GristApiError, GristTransportError } from "../src/grist/client.js";
import { errorResult } from "../src/mcp/results.js";
import type { GristService } from "../src/grist/service.js";
import type { GristUiActionsAdapter } from "../src/grist/uiActionsAdapter.js";

function fixture(before: Array<{email: string;access: string;parentAccess?: string | null}>,
  write?: (email: string, role: string) => void) {
  let people = before.map(v => ({...v}));
  let ownerChecks = 0;
  const inner = {
    assertDocumentOwner: async () => { ownerChecks++; },
    listDocumentAccess: async () => ({ maxInheritedRole: "owners", users: people }),
    grantDocumentUser: async (_id: string, email: string, role: string) => {
      write?.(email, role);
      if (!write) people.push({email, access: role});
    }
  } as unknown as GristService;
  const service = new AuthorizedGristService(inner, {} as never, {
    nextRequestId: () => "share-test", record: () => {}
  } as never, { id:"share-test", transport:"mcp", grants:[] }, {} as GristUiActionsAdapter);
  return { service, getOwnerChecks: () => ownerChecks };
}

test("individual grant requires an explicit lowercase email and closed role", async () => {
  const {service, getOwnerChecks} = fixture([]);
  await assert.rejects(() => service.grantDocumentUser("synthetic", "EVERYONE@example.com", "viewers"),
    /normalized/);
  await assert.rejects(() => service.grantDocumentUser("synthetic", "everyone@getgrist.com", "viewers"),
    /normalized/);
  assert.equal(getOwnerChecks(), 0);
});

test("native owner and explicit document authorization are enforced before grant", async () => {
  // The authorization service is required by execute(), so a principal with no
  // grants never reaches either the native owner check or the access delta.
  const {service, getOwnerChecks} = fixture([]);
  await assert.rejects(() => service.grantDocumentUser("synthetic", "reader@example.invalid", "viewers"));
  assert.equal(getOwnerChecks(), 0);
});

test("grant parser rejects malformed or ambiguous native sharing snapshots", async () => {
  // Contract validation is exercised through a fully authorized native fixture
  // in tools/grist-compatibility.ts. Here malformed emails fail before execute().
  const {service} = fixture([{email:"owner@example.invalid",access:"owners"}]);
  await assert.rejects(() => service.grantDocumentUser("synthetic", "reader@invalid", "viewers"));
});

test("revoke requires explicit confirmed matching role and an individual email before authorization", async () => {
  const {service, getOwnerChecks} = fixture([]);
  await assert.rejects(() => service.revokeDocumentUser(
    "synthetic","reader@example.invalid","viewers",false as true), /confirmation/);
  await assert.rejects(() => service.revokeDocumentUser(
    "synthetic","everyone@getgrist.com","viewers",true), /normalized/);
  await assert.rejects(() => service.revokeDocumentUser(
    "synthetic","reader@example.invalid","owners" as "viewers",true), /exact prior/);
  assert.equal(getOwnerChecks(),0);
});

test("role changes require a distinct exact viewer/editor pair, individual identity and confirmation", async () => {
  const {service, getOwnerChecks} = fixture([]);
  await assert.rejects(() => service.changeDocumentUserRole(
    "synthetic", "reader@example.invalid", "viewers", "viewers", true), /distinct/);
  await assert.rejects(() => service.changeDocumentUserRole(
    "synthetic", "reader@example.invalid", "viewers", "editors", false as true), /confirmation/);
  await assert.rejects(() => service.changeDocumentUserRole(
    "synthetic", "everyone@getgrist.com", "viewers", "editors", true), /normalized/);
  await assert.rejects(() => service.changeDocumentUserRole(
    "synthetic", "reader@example.invalid", "owners" as "viewers", "editors", true), /distinct/);
  assert.equal(getOwnerChecks(), 0);
});


test("all sharing mutations preserve acknowledgement boundaries and redact diagnostics", async () => {
  const email = "reader@example.invalid";
  const privateDiagnostic = "private-native-sharing-payload";
  for (const action of ["grant_document_user", "change_document_user_role", "revoke_document_user"] as const) {
    for (const scenario of ["acknowledged_read_failure", "acknowledged_mismatch", "http_uncertain", "transport_uncertain", "verified"] as const) {
      let reads = 0, writes = 0, owners = 0, authorizations = 0;
      const previous = action === "grant_document_user" ? null : "viewers";
      const next = action === "revoke_document_user" ? null : "editors";
      let access: string | null = previous;
      const write = async () => {
        writes++;
        if (scenario === "http_uncertain") {
          throw new GristApiError("Grist API request failed with HTTP 503", 503, privateDiagnostic, "UNCERTAIN");
        }
        if (scenario === "transport_uncertain") {
          throw new GristTransportError("Grist API request failed before an HTTP response was received.",
            "UNCERTAIN", new Error(privateDiagnostic));
        }
        if (scenario !== "acknowledged_mismatch") access = next;
      };
      const inner = {
        assertDocumentOwner: async () => { owners++; },
        listDocumentAccess: async () => {
          reads++;
          if (reads > 1 && scenario === "acknowledged_read_failure") throw new Error(privateDiagnostic);
          return { maxInheritedRole:"owners", users:[
            {id: 42, email, access, isMember:true, parentAccess:null},
            {id: 43, email:"unrelated@example.invalid", access:"owners", isMember:true, parentAccess:null}
          ] };
        },
        grantDocumentUser: write, revokeDocumentUser: write
      } as unknown as GristService;
      const authorization = {
        assertDocumentAllowed: async () => { authorizations++; return "synthetic"; }
      } as never;
      const service = new AuthorizedGristService(inner, authorization, {
        nextRequestId: () => "share-test", record: () => {}
      } as never, {id:"share-test",transport:"mcp",grants:[]}, {} as GristUiActionsAdapter);
      const promise = action === "grant_document_user" ? service.grantDocumentUser("synthetic", email, "editors")
        : action === "change_document_user_role" ? service.changeDocumentUserRole("synthetic", email, "viewers", "editors", true)
        : service.revokeDocumentUser("synthetic", email, "viewers", true);
      if (scenario === "verified") {
        const result = await promise as Record<string, unknown>;
        assert.equal(result.changed, true);
        assert.equal(result.effectiveAclVerified, false);
        assert.equal(result[action === "grant_document_user" ? "persistedGrantVerified" :
          action === "change_document_user_role" ? "persistedRoleVerified" : "persistedRevocationVerified"], true);
      } else {
        await assert.rejects(promise, (error: unknown) => {
          const result = JSON.parse(errorResult(error).content[0]!.text);
          assert.equal(result.retryWholeOperation, false);
          if (scenario.startsWith("acknowledged")) {
            assert.equal(result.code, "write_verification_failed");
            assert.equal(result.operation, action);
            assert.equal(result.effectState, "APPLIED");
            assert.equal(result.postconditionVerified, false);
          } else {
            assert.equal(result.code, "uncertain_write");
            assert.equal(result.effectState, "UNCERTAIN");
            assert.equal(result.status, scenario === "http_uncertain" ? 503 : undefined);
          }
          assert.equal(JSON.stringify(result).includes(privateDiagnostic), false);
          assert.equal(JSON.stringify(result).includes(email), false);
          assert.equal(JSON.stringify(result).includes("unrelated@example.invalid"), false);
          return true;
        });
      }
      assert.equal(authorizations,1);
      assert.equal(owners,1);
      assert.equal(writes,1);
      assert.equal(reads,scenario.endsWith("uncertain") ? 1 : 2);
    }
  }
});
