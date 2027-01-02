import test from "node:test";
import assert from "node:assert/strict";
import { describeError } from "./errors.mjs";

const sdk = {
  AuthenticationError: class extends Error {},
  RateLimitError: class extends Error {},
  NetworkError: class extends Error {},
  ConfigurationError: class extends Error {},
};

test("SDK errors preserve categories without exposing request data", () => {
  const secret = "Bearer PRIVATE_TOKEN\nPRIVATE_PROMPT";
  for (const [kind, Type] of [
    ["auth", sdk.AuthenticationError],
    ["limit", sdk.RateLimitError],
    ["network", sdk.NetworkError],
    ["config", sdk.ConfigurationError],
    ["unknown", Error],
  ]) {
    const result = describeError(sdk, new Type(secret));
    assert.equal(result.kind, kind);
    assert.ok(result.message);
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE/);
  }
  assert.equal(describeError(sdk, { toString() { throw Error(secret); } }).kind, "unknown");
});
