import assert from "node:assert/strict";
import test from "node:test";
import { linkKeyVisibilityStatus, linkKeyAttributeStatus } from "../tools/grist-linkkey-web-acceptance.js";

test("missing or wrong LinkKey requires confirmed visibility of neither restricted row", () => {
  assert.equal(linkKeyVisibilityStatus("none"), "UNKNOWN");
  assert.equal(linkKeyVisibilityStatus("none", "none"), "PASS");
  assert.equal(linkKeyVisibilityStatus("none", "alpha"), "FAIL");
  assert.equal(linkKeyVisibilityStatus("none", "both"), "FAIL");
});

test("each matching LinkKey requires exactly its own visible restricted row", () => {
  assert.equal(linkKeyVisibilityStatus("alpha", "alpha"), "PASS");
  assert.equal(linkKeyVisibilityStatus("beta", "beta"), "PASS");
  assert.equal(linkKeyVisibilityStatus("alpha", "none"), "FAIL");
  assert.equal(linkKeyVisibilityStatus("beta", "alpha"), "FAIL");
  assert.equal(linkKeyVisibilityStatus("beta", "both"), "FAIL");
});

test("LinkKey user-attribute qualification requires row visibility and token confidentiality in the confirmed context", () => {
  assert.equal(linkKeyAttributeStatus("alpha"), "UNKNOWN");
  assert.equal(linkKeyAttributeStatus("alpha", {rows: "alpha", noVisibleToken: true}), "PASS");
  assert.equal(linkKeyAttributeStatus("alpha", {rows: "alpha", noVisibleToken: false}), "FAIL");
  assert.equal(linkKeyAttributeStatus("none", {rows: "none", noVisibleToken: false}), "FAIL");
  assert.equal(linkKeyAttributeStatus("none", {rows: "beta", noVisibleToken: true}), "FAIL");
  assert.equal(linkKeyAttributeStatus("none", {rows: "none", noVisibleToken: true}), "PASS");
});
