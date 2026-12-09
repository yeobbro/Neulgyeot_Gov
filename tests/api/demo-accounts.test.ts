import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { Db } from "../../lib/server/db/client";
import { demoLogin, listDemoAccounts } from "../../lib/server/services/auth";
import { freshDb, DEMO_USERS, OTHER_TENANT } from "../helpers";

let db: Db;
before(async () => { db = await freshDb(); });
after(async () => { await db.close(); });

test("/login lists only active accounts of the demo municipality", async () => {
  const ids = (await listDemoAccounts(db)).map((a) => a.id);
  assert.ok(ids.includes(DEMO_USERS.admin));
  assert.ok(!ids.includes(DEMO_USERS.inactive), "inactive test account is hidden");
  assert.ok(!ids.includes(DEMO_USERS.otherAdmin), "isolation-test tenant account is hidden");
  const tenants = await db.query<{ tenant_id: string }>(`SELECT DISTINCT tenant_id FROM users WHERE id = ANY($1)`, [ids]);
  assert.ok(tenants.every((t) => t.tenant_id !== OTHER_TENANT));
});

test("hidden test accounts keep their behaviour through demo login", async () => {
  const other = await demoLogin(db, { userId: DEMO_USERS.otherAdmin });
  assert.equal(other.actor.tenantId, OTHER_TENANT);
  await assert.rejects(demoLogin(db, { userId: DEMO_USERS.inactive }), /비활성화된 계정/);
});
