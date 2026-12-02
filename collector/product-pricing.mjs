/** Per-model product pricing pages on aws.amazon.com (English).
 *
 * Some first-party models publish their price on their own product page instead of the
 * Bedrock pricing page: Amazon Ergo is priced only on /products/ergo/pricing/ (and on its
 * model card). The table there is literal USD, grouped by tier:
 *
 *   Inference option | Input | Output | Cache read | Cache write 30 minutes
 *   Standard                                                  <- tier row, empty cells
 *   Global Cross-region Inference | $1.00 | $3.00 | ...       <- route rows
 *   US Cross-region Inference     | $1.10 | ...
 *   Flex / Batch ...
 *
 * Each page is tied to the model id the English documentation uses for it, because the page
 * names the product ("Ergo"), not a version. A page whose table no longer has this shape is a
 * parse failure, never "no prices".
 */
export const PRODUCT_PAGES = [
  { provider: "Amazon", model_id: "Amazon Ergo-1.0", url: "https://aws.amazon.com/products/ergo/pricing/" },
];

const text = (s) => s.replace(/<[^>]+>/g, " ")
  .replace(/&amp;/g, "&").replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&nbsp;/g, " ")
  .replace(/\s+/g, " ").trim();
const money = (s) => { const m = String(s).replace(/,/g, "").match(/^\$\s*(\d+(?:\.\d+)?)$/); return m ? +m[1] : null; };

/** Table text only, for change detection (the page HTML carries per-request nonces). */
export function productTablesText(html) {
  return (html.match(/<table\b[\s\S]*?<\/table>/gi) || []).map(text);
}

const TIERS = {
  standard: { service_tier: "standard", execution_mode: "online" },
  "on-demand": { service_tier: "standard", execution_mode: "online" },
  flex: { service_tier: "flex", execution_mode: "online" },
  priority: { service_tier: "priority", execution_mode: "online" },
  batch: { service_tier: "standard", execution_mode: "batch" },
};
const COLUMNS = [
  ["input", /^input\b/i], ["output", /^output\b/i],
  ["cache_read", /^cache read\b/i], ["cache_write_30m", /^cache write 30 minutes?\b/i],
];

/** Returns [{ endpoint_type, geo?, service_tier, execution_mode, input, output, cache_read?, cache_write_30m? }]. */
export function parseProductPricing(html) {
  const rowsOut = [];
  for (const table of html.match(/<table\b[\s\S]*?<\/table>/gi) || []) {
    const rows = [...table.matchAll(/<tr\b[\s\S]*?<\/tr>/gi)].map((tr) =>
      [...tr[0].matchAll(/<t[hd]\b[^>]*>([\s\S]*?)<\/t[hd]>/gi)].map((c) => text(c[1])));
    if (rows.length < 2 || !/^inference option$/i.test(rows[0][0] || "")) continue;
    const col = Object.fromEntries(COLUMNS.map(([k, re]) => [k, rows[0].findIndex((h) => re.test(h))]));
    if (col.input < 0 || col.output < 0) continue;
    let tier = null;
    for (const row of rows.slice(1)) {
      const label = (row[0] || "").toLowerCase();
      if (row.slice(1).every((c) => !c)) { tier = TIERS[label] || null; continue; }
      if (!tier) continue; // a route row before any known tier heading
      const route = /global/.test(label) ? { endpoint_type: "global-cris" }
        : /^us\b/.test(label) ? { endpoint_type: "regional-cris", geo: "us" }
        : /^in\b/.test(label) ? { endpoint_type: "regional-cris", geo: "in" }
        : /in-region|on-demand|standard/.test(label) ? { endpoint_type: "in-region" } : null;
      if (!route) continue;
      const out = { ...route, ...tier, route_label: row[0] };
      for (const [k] of COLUMNS) if (col[k] >= 0) { const v = money(row[col[k]]); if (v != null) out[k] = v; }
      if (out.input == null || out.output == null) continue;
      rowsOut.push(out);
    }
  }
  return rowsOut;
}
