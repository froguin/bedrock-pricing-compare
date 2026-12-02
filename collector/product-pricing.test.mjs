import test from "node:test";
import assert from "node:assert/strict";
import { parseProductPricing } from "./product-pricing.mjs";

// Same shape as https://aws.amazon.com/products/ergo/pricing/ (2026-12-02).
const row = (...c) => `<tr>${c.map((x) => `<td><p>${x}</p></td>`).join("")}</tr>`;
const html = `<table><thead><tr><th>Inference option</th><th>Input (per 1M tokens)</th><th>Output (per 1M tokens)</th>
<th>Cache read (per 1M tokens)</th><th>Cache write 30 minutes (per 1M tokens)</th></tr></thead><tbody>
${row("Standard", "", "", "", "")}
${row("Global Cross-region Inference", "$1.00", "$3.00", "$0.03", "$1.25")}
${row("US Cross-region Inference", "$1.10", "$3.30", "$0.033", "$1.375")}
${row("Flex", "", "", "", "")}
${row("Global Cross-region Inference", "$1.00", "$3.00", "$0.03", "$1.25")}
${row("Batch", "", "", "", "")}
${row("US Cross-region Inference", "$1.10", "$3.30", "$0.033", "$1.375")}
</tbody></table>`;

test("product pricing page: tier headings and routes become priced rows", () => {
  const rows = parseProductPricing(html);
  assert.equal(rows.length, 4);
  assert.deepEqual(rows[0], { endpoint_type: "global-cris", service_tier: "standard", execution_mode: "online",
    route_label: "Global Cross-region Inference", input: 1, output: 3, cache_read: 0.03, cache_write_30m: 1.25 });
  assert.deepEqual(rows[1].geo, "us");
  assert.equal(rows[1].endpoint_type, "regional-cris");
  assert.equal(rows[2].service_tier, "flex");
  assert.deepEqual([rows[3].service_tier, rows[3].execution_mode, rows[3].cache_write_30m], ["standard", "batch", 1.375]);
});

test("product pricing page: an unrelated table parses to nothing", () => {
  assert.deepEqual(parseProductPricing("<table><tr><th>Region</th><th>Price</th></tr><tr><td>x</td><td>$1</td></tr></table>"), []);
});
