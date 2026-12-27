import test from "node:test";
import assert from "node:assert/strict";
import { hashPassword, verifyPassword } from "../src/auth.js";

test("password hashes verify only the original password", async () => {
  const hash = await hashPassword("long-enough-example-password");
  assert.notEqual(hash, "long-enough-example-password");
  assert.equal(await verifyPassword("long-enough-example-password", hash), true);
  assert.equal(await verifyPassword("different-password", hash), false);
});
