const { test } = require("node:test");
const assert = require("node:assert/strict");
const { shipping, zones, validateDelivery, changeBook } = require("./delivery");
const entry = { label: "Home", address: "11 Main Street", zone: "North", phone: "+1 (555) 123-4567", instructions: "Side entrance" };

test("address defaults, edits and removal preserve other records and do not persist a delivery time", () => {
  const first = changeBook([], { action: "add", entry: { ...entry, scheduledFor: "ignore" } });
  const both = changeBook(first, { action: "add", entry: { ...entry, label: "Office" } });
  const id = both[1].id;
  const sorted = changeBook(both, { action: "default", id });
  const edited = changeBook(sorted, { action: "edit", id, entry: { ...entry, address: "New place" } });
  assert.equal(edited[0].id, id);
  assert.equal(edited[0].address, "New place");
  assert.equal(edited[0].phone, "+15551234567");
  assert.equal(first[0].scheduledFor, undefined);
  assert.deepEqual(changeBook(edited, { action: "delete", id }), first);
  assert.throws(() => changeBook(first, { action: "edit", id, entry }));
});

test("all meals must accept the same delivery area, including on legacy requests", () => {
  const meals = [{ deliveryZones: zones(["South", "north"]) }, {}, { deliveryZones: ["North"] }];
  const old = shipping({ shippingAddress: "Old address" });
  validateDelivery(old, [{}]);
  assert.throws(() => validateDelivery(old, meals));
  validateDelivery(shipping({ delivery: entry }), meals);
  assert.throws(() => validateDelivery(shipping({ delivery: { ...entry, zone: "South" } }), meals));
  assert.deepEqual(zones(["South", " south ", "City   center"]), ["south", "City center"]);
  assert.throws(() => zones([""]));
});

test("scheduled delivery boundaries and invalid times", () => {
  const now = Date.UTC(2026, 0, 1);
  const run = minutes => validateDelivery(shipping({ delivery: { ...entry,
    scheduledFor: new Date(now + minutes * 60000).toISOString() } }), [], now);
  run(30);
  run(7 * 1440);
  for (const time of [-1, 29, 7 * 1440 + 1]) assert.throws(() => run(time));
  for (const scheduledFor of ["bad", "2026-02-30T12:00:00.000Z", 1]) {
    assert.throws(() => shipping({ delivery: { ...entry, scheduledFor } }));
  }
});

test("checkout rejects malformed destinations and snapshots only allowed fields", () => {
  for (const invalid of [{ address: " " }, { phone: "x1234567" }, { instructions: "x".repeat(401) }]) {
    assert.throws(() => shipping({ delivery: { ...entry, ...invalid } }));
  }
  const { delivery } = shipping({ delivery: { ...entry, uid: "other", fee: 0 } });
  assert.equal(delivery.uid, undefined);
  assert.equal(delivery.fee, undefined);
  assert.equal(delivery.scheduledFor, null);
  assert.equal(delivery.instructions, entry.instructions);
});
