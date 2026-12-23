import assert from "node:assert/strict";
import test from "node:test";
import { z } from "zod";
import {
  identifierSchema,
  isRealCalendarDate,
  observationLimitSchema,
  speciesCodeSchema,
  withCalendarDate,
} from "../src/schemas.js";

test("calendar dates validate the month/day combination", () => {
  assert.equal(isRealCalendarDate({ year: 2024, month: 2, day: 29 }), true);
  assert.equal(isRealCalendarDate({ year: 2023, month: 2, day: 29 }), false);
  assert.equal(isRealCalendarDate({ year: 2024, month: 4, day: 31 }), false);
  assert.equal(isRealCalendarDate({ year: 2024, month: 13, day: 1 }), false);

  const schema = withCalendarDate({ regionCode: identifierSchema });
  assert.equal(schema.safeParse({ regionCode: "US-NY", year: 2024, month: 2, day: 29 }).success, true);
  const invalid = schema.safeParse({ regionCode: "US-NY", year: 2023, month: 2, day: 29 });
  assert.equal(invalid.success, false);
  if (!invalid.success) {
    assert.match(invalid.error.issues[0]?.message ?? "", /real calendar date/);
  }
});

test("identifier and species schemas reject path traversal and wrong shapes", () => {
  for (const bad of ["", "../secret", "US/NY", "a b", ".hidden", "-option"]) {
    assert.equal(identifierSchema.safeParse(bad).success, false, `expected identifier rejection: ${bad}`);
  }
  assert.equal(identifierSchema.safeParse("US-NY-053").success, true);
  assert.equal(identifierSchema.safeParse("L99381").success, true);
  assert.equal(speciesCodeSchema.safeParse("barswa").success, true);
  assert.equal(speciesCodeSchema.safeParse("Barn Swallow").success, false);
  assert.equal(speciesCodeSchema.safeParse("BAR SWALLOW").success, false);
});

test("observation result limits carry the MCP-friendly default and enforce bounds", () => {
  const schema = observationLimitSchema(10_000, 100);
  assert.equal(schema.parse(undefined), 100);
  const objectSchema = z.object({ maxResults: schema });
  assert.deepEqual(objectSchema.parse({}), { maxResults: 100 });
  assert.equal(schema.safeParse(0).success, false);
  assert.equal(schema.safeParse(10_001).success, false);
  assert.equal(schema.safeParse(1.5).success, false);
});
