// Product price compaction: prices must stay exact, and per-country lists must shrink to fit the tool output.
import assert from "node:assert/strict";
import { test } from "node:test";
import { compactRegions, formatMoney } from "../dist/tools/monetization.js";

test("prices are exact decimals", () => {
  assert.equal(formatMoney({ currencyCode: "AED", units: "31", nanos: 990000000 }), "31.99 AED");
  assert.equal(formatMoney({ currencyCode: "EUR", units: "42", nanos: 330000000 }), "42.33 EUR");
  assert.equal(formatMoney({ currencyCode: "USD", units: "0", nanos: 50000000 }), "0.05 USD");
  assert.equal(formatMoney({ currencyCode: "JOD", units: "33", nanos: 600000000 }), "33.6 JOD");
  assert.equal(formatMoney({ currencyCode: "INR", units: "4500" }), "4500 INR");
  assert.equal(formatMoney(undefined), undefined);
});

const plan = {
  basePlanId: "yearly",
  regionalConfigs: [
    { regionCode: "US", newSubscriberAvailability: true, price: { currencyCode: "USD", units: "8", nanos: 990000000 } },
    { regionCode: "IN", newSubscriberAvailability: true, price: { currencyCode: "INR", units: "800" } },
    { regionCode: "RU", newSubscriberAvailability: false, price: { currencyCode: "RUB", units: "799" } },
  ],
};

test("only requested regions are priced; the rest are counted and unavailable ones flagged", () => {
  assert.deepEqual(compactRegions({ basePlans: [plan] }, new Set(["IN"])), {
    basePlans: [{ basePlanId: "yearly", regionalConfigs: { regionCount: 3, prices: { IN: "800 INR" }, notAvailable: ["RU"] } }],
  });
});

test("all regions keeps every price", () => {
  const out = compactRegions(plan, null);
  assert.deepEqual(out.regionalConfigs.prices, { US: "8.99 USD", IN: "800 INR", RU: "799 RUB" });
});

test("one-time product availability is flagged", () => {
  const opt = { regionalPricingAndAvailabilityConfigs: [{ regionCode: "DE", availability: "NO_LONGER_AVAILABLE", price: { currencyCode: "EUR", units: "1" } }] };
  assert.deepEqual(compactRegions(opt, null), { regionalPricingAndAvailabilityConfigs: { regionCount: 1, prices: { DE: "1 EUR" }, notAvailable: ["DE"] } });
});
