import assert from "node:assert/strict";
import test from "node:test";

import { DocumentBootstrapVerificationError } from "../src/grist/authorizedService.js";
import { GristApiError } from "../src/grist/client.js";
import {
  PartialBatchError,
  SchemaWriteVerificationError,
  UncertainWriteError
} from "../src/grist/service.js";
import { UiWriteVerificationError } from "../src/grist/uiActionsAdapter.js";
import { errorResult } from "../src/mcp/results.js";

function body(result: ReturnType<typeof errorResult>): Record<string, unknown> {
  const content = result.content[0];
  assert.equal(content?.type, "text");
  return JSON.parse(content.text) as Record<string, unknown>;
}

function assertNoStructuredErrorContent(result: ReturnType<typeof errorResult>): void {
  assert.equal("structuredContent" in result, false);
}

test("partial writes preserve completed work and forbid whole-operation retry", () => {
  const result = errorResult(
    new PartialBatchError("deleteColumns", 2, 4, 3, new Error("upstream failure"))
  );
  const parsed = body(result);

  assert.equal(parsed.code, "partial_write");
  assert.equal(parsed.operation, "deleteColumns");
  assert.equal(parsed.completedBatches, 2);
  assert.equal(parsed.completedItems, 4);
  assert.equal(parsed.failedBatch, 3);
  assert.equal(parsed.retryWholeOperation, false);
  assertNoStructuredErrorContent(result);
});

test("ambiguous UI writes preserve retryWholeOperation false and a created ID when known", () => {
  const result = errorResult(
    new UiWriteVerificationError("create_page", "verification failed", 17)
  );
  const parsed = body(result);

  assert.equal(parsed.code, "write_verification_failed");
  assert.equal(parsed.operation, "create_page");
  assert.equal(parsed.createdId, 17);
  assert.equal(parsed.retryWholeOperation, false);
  assertNoStructuredErrorContent(result);
});

test("projects schema result-normalization failure as an applied no-retry verification error", () => {
  const result = errorResult(
    new SchemaWriteVerificationError("rename_column", "APPLIED", "Native result missing")
  );
  const parsed = body(result);

  assert.equal(parsed.code, "write_verification_failed");
  assert.equal(parsed.operation, "rename_column");
  assert.equal(parsed.effectState, "APPLIED");
  assert.equal(parsed.postconditionVerified, false);
  assert.equal(parsed.retryWholeOperation, false);
  assert.equal(JSON.stringify(parsed).includes("Native result missing"), false);
});

test("projects acknowledged ACL verification failure without exposing policy internals", () => {
  const result = errorResult(
    new SchemaWriteVerificationError("access_rule_group", "APPLIED", "Persisted ACL postcondition differs")
  );
  const parsed = body(result);

  assert.equal(parsed.code, "write_verification_failed");
  assert.equal(parsed.operation, "access_rule_group");
  assert.equal(parsed.effectState, "APPLIED");
  assert.equal(parsed.postconditionVerified, false);
  assert.equal(parsed.retryWholeOperation, false);
  assert.equal(JSON.stringify(parsed).includes("Persisted ACL postcondition differs"), false);
  assertNoStructuredErrorContent(result);
});

test("projects a known created document ID as an applied effect with unverified postcondition", () => {
  const result = errorResult(
    new DocumentBootstrapVerificationError("doc-created-123", "membership re-read failed")
  );
  const parsed = body(result);

  assert.equal(parsed.code, "write_verification_failed");
  assert.equal(parsed.operation, "document_bootstrap");
  assert.equal(parsed.effectState, "APPLIED");
  assert.equal(parsed.postconditionVerified, false);
  assert.equal(parsed.createdDocumentId, "doc-created-123");
  assert.equal(parsed.retryWholeOperation, false);
  assert.equal(JSON.stringify(parsed).includes("membership re-read failed"), false);
  assertNoStructuredErrorContent(result);
});


test("upstream errors expose a stable category and status without leaking response bodies", () => {
  const secretBody = "upstream body that must stay server-side";
  const result = errorResult(
    new GristApiError("Grist API request failed with HTTP 500", 500, secretBody)
  );
  const parsed = body(result);

  assert.equal(parsed.code, "grist_upstream");
  assert.equal(parsed.status, 500);
  assert.equal(JSON.stringify(result).includes(secretBody), false);
  assertNoStructuredErrorContent(result);
});

test("uncertain batches expose native HTTP error status without changing effect knowledge", () => {
  const secretBody = "private native ACL details";
  const causes = [
    new GristApiError("HTTP 403", 403, secretBody, "UNCERTAIN"),
    new GristApiError("HTTP 503", 503, secretBody, "UNCERTAIN"),
    new GristApiError("Invalid JSON", 200, secretBody, "UNCERTAIN"),
    new Error("transport failure")
  ];
  for (const [index, cause] of causes.entries()) {
    const result = errorResult(new UncertainWriteError("updateRecords", 0, 0, 1, 1, 0, 0, [], cause));
    const parsed = body(result);
    assert.equal(parsed.code, "uncertain_write");
    assert.equal(parsed.effectState, "UNCERTAIN");
    assert.equal(parsed.retryWholeOperation, false);
    assert.equal(parsed.status, [403, 503, undefined, undefined][index]);
    assert.equal(JSON.stringify(result).includes(secretBody), false);
    assertNoStructuredErrorContent(result);
  }
});

test("uncertain single writes expose only native HTTP failure status", () => {
  for (const status of [403, 503, 200]) {
    const result = errorResult(new GristApiError("private message", status, "private response", "UNCERTAIN"));
    const parsed = body(result);
    assert.deepEqual(parsed, {
      code: "uncertain_write", error: "Uncertain Grist write outcome",
      effectState: "UNCERTAIN", retryWholeOperation: false,
      ...(status >= 400 ? {status} : {})
    });
    assertNoStructuredErrorContent(result);
  }
});

test("other failures use the generic typed category", () => {
  const result = errorResult(new Error("invalid request"));
  const parsed = body(result);
  assert.equal(parsed.code, "operation_failed");
  assert.equal(parsed.error, "invalid request");
  assertNoStructuredErrorContent(result);
});


test("projects an unacknowledged schema mutation as uncertain without retry or private details", () => {
  const parsed = body(errorResult(new SchemaWriteVerificationError("ensure_columns", "UNCERTAIN", "private native diagnostic")));
  assert.deepEqual(parsed, {code:"write_verification_failed", error:"Grist schema write verification failed", operation:"ensure_columns", effectState:"UNCERTAIN", postconditionVerified:false, retryWholeOperation:false});
});

test("UI creation evidence projects only valid bounded identifiers", () => {
  const valid = body(errorResult(new UiWriteVerificationError("add_page_widgets", "private diagnostic", [31, 32])));
  assert.deepEqual(valid, {code:"write_verification_failed", error:"Grist UI write verification failed",
    operation:"add_page_widgets", createdIds:[31,32], effectState:"APPLIED",
    postconditionVerified:false, retryWholeOperation:false});
  for (const ids of [[], [31,31], [0], [1.5], Array.from({length:9}, (_,i)=>i+1)]) {
    const invalid = body(errorResult(new UiWriteVerificationError("add_page_widgets", "private diagnostic", ids)));
    assert.equal(invalid.effectState, "UNCERTAIN");
    assert.equal(Object.hasOwn(invalid,"createdIds"), false);
    assert.equal(Object.hasOwn(invalid,"createdId"), false);
  }
});


test("acknowledged existing-target UI verification failure never claims creation",()=>{
  assert.deepEqual(body(errorResult(new UiWriteVerificationError("publish_form","private native diagnostic","acknowledged"))),
    {code:"write_verification_failed",error:"Grist UI write verification failed",operation:"publish_form",
      effectState:"APPLIED",postconditionVerified:false,retryWholeOperation:false});
});
