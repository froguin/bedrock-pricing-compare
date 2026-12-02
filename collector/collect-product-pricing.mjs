#!/usr/bin/env node
/** English per-model product pricing pages (source priority #1, with the Bedrock pricing page).
 * See product-pricing.mjs for the page list and table shape. Writes data/product-pricing.json.
 */
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { writeJsonIfChanged } from "./write-stable.mjs";
import { PRODUCT_PAGES, parseProductPricing } from "./product-pricing.mjs";

const ROOT = process.env.BPC_ROOT || join(dirname(fileURLToPath(import.meta.url)), "..");

async function fetchText(url, attempt = 1) {
  const r = await fetch(url);
  if (r.ok) return r.text();
  if (attempt < 3 && (r.status >= 500 || r.status === 429)) {
    await new Promise((res) => setTimeout(res, 1500 * attempt));
    return fetchText(url, attempt + 1);
  }
  throw new Error(`HTTP ${r.status} ${url}`);
}

const pages = [];
for (const page of PRODUCT_PAGES) {
  const rows = parseProductPricing(await fetchText(page.url));
  // A product page that parses to nothing is a layout change: keep the previous dataset.
  if (!rows.length) throw new Error(`${page.url}: no price rows parsed -- refusing to record`);
  pages.push({ ...page, rows });
  console.log(`${page.model_id}: ${rows.length} price rows from ${page.url}`);
}
const out = { generated_at: new Date().toISOString(), source: "aws.amazon.com product pricing pages", pages };
writeJsonIfChanged(join(ROOT, "data/product-pricing.json"), out, 2);
