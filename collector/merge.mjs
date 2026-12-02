#!/usr/bin/env node
/**
 * Merge sources in strict priority order:
 *   1. English AWS Pricing page literal prices
 *   2. English AWS Documentation availability/release status
 *   3. Price List offer files for SKU-level dimensions and every gap
 *
 * The page wins an exact price-key collision. Documentation decides where a
 * page-only route is available. The APIs fill keys the page does not publish.
 */
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { writeJsonIfChanged } from "./write-stable.mjs";

const ROOT = process.env.BPC_ROOT || join(dirname(fileURLToPath(import.meta.url)), "..");
const dir = join(ROOT, "data/snapshots");
const files = readdirSync(dir);
const pick = (re) => files.filter((f) => re.test(f)).sort().pop();
const read = (path, fallback) => existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : fallback;
const bed = JSON.parse(readFileSync(join(dir, pick(/^\d+\.json$/))));
const abfm = JSON.parse(readFileSync(join(dir, pick(/^abfm-/))));
const english = read(join(ROOT, "data/english-pricing.json"), { models: [], prices: [] });
const docs = read(join(ROOT, "data/english-docs.json"), { models: [] });
const apiPoints = [...bed.price_points, ...abfm.price_points];
const cards = read(join(ROOT, "data/model-card-pricing.json"), { models: [] });
const product = read(join(ROOT, "data/product-pricing.json"), { pages: [] });
const specialPrices = [...(bed.special_prices || []), ...(abfm.special_prices || [])];

const norm = (s) => String(s || "").toLowerCase()
  .replace(/\b(amazon|anthropic|meta|openai|xai|z ai|mistral ai|moonshot ai|nvidia)\b/g, "")
  .replace(/\b(instruct|preview)\b/g, "")
  .replace(/\.0\b/g, "")
  .replace(/[^a-z0-9]+/g, "")
  .replace(/^kimik(?=\d)/, "kimi");
const id = (provider, model) => `${provider}|${norm(model)}`;
const cardsById = new Map((cards.models || []).map((m) => [id(m.provider, m.model_id), m]));
const cardFor = (provider, model) => cardsById.get(id(provider, model));
const docsById = new Map(docs.models.map((m) => [id(m.provider, m.model_id), m]));
const apiNames = new Map();
for (const p of apiPoints) apiNames.set(id(p.provider, p.model_id), p.model_id);
const canonicalName = (provider, model) => apiNames.get(id(provider, model)) || docsById.get(id(provider, model))?.model_id || model;
const docsFor = (provider, model) => docsById.get(id(provider, model));
const apiRegions = (provider, model, endpoint) => [...new Set(apiPoints
  .filter((p) => p.provider === provider && norm(p.model_id) === norm(model) && p.endpoint_type === endpoint)
  .map((p) => p.source_region))].sort();

// Source-region prefixes of each Geo CRIS geography named on the pricing page and model cards.
const GEO_SOURCE_PREFIX = { us: ["us-"], in: ["ap-south-"] };
const docRegionsForEndpoint = (availability, endpoint) => endpoint === "in-region"
  ? [...new Set([...(availability?.["in-region"] || []), ...(availability?.["in-region-mantle"] || [])])]
  : (availability?.[endpoint] || []);
const pagePoints = [];
for (const p of english.prices || []) {
  const model = canonicalName(p.provider, p.model_id);
  const doc = docsFor(p.provider, model);
  let regions = p.regions || [];
  let availabilitySource = "english-pricing-page";
  if (!regions.length && doc) {
    regions = doc.availability?.[p.endpoint_type] || [];
    if (p.endpoint_type === "in-region") regions = [...new Set([...(doc.availability?.["in-region"] || []), ...(doc.availability?.["in-region-mantle"] || [])])];
    availabilitySource = "english-documentation";
  }
  if (!regions.length) {
    regions = apiRegions(p.provider, model, p.endpoint_type);
    availabilitySource = "price-list-api";
  }
  // A Geo route prices one geography: "US CRIS" (the default) -> us-*, "IN CRIS" -> India regions.
  if (p.endpoint_type === "regional-cris") {
    const prefixes = GEO_SOURCE_PREFIX[p.geo || "us"] || [];
    regions = regions.filter((r) => prefixes.some((pre) => r.startsWith(pre)));
  }
  for (const region of regions) for (const [dimension, price] of [["input", p.input], ["output", p.output]]) {
    pagePoints.push({
      provider: p.provider, model_id: model, status: doc?.status || p.status || "ga",
      endpoint_type: p.endpoint_type, source_region: region,
      service_tier: p.service_tier, execution_mode: p.execution_mode,
      dimension, context_band: p.context_band || "standard", price_per_1m: price,
      raw_unit: "USD per 1M tokens", source: "english-pricing-page",
      availability_source: availabilitySource, source_url: p.source_url,
      effective_date: english.generated_at, offer_version: `english-page:${english.generated_at}`,
    });
  }
}

// Per-model product pricing pages (Amazon Ergo today) are English pricing pages too, so they share
// priority #1 with the Bedrock pricing page. They carry cache prices and the Flex/Batch tiers that
// the model card does not. Regions come from Documentation, then the model card, then the API.
const PRODUCT_DIMENSIONS = ["input", "output", "cache_read", "cache_write_30m"];
// The Bedrock pricing page wins if it ever publishes the same key.
const productPageKeys = new Set(pagePoints.map((p) => [p.provider, norm(p.model_id), p.endpoint_type, p.source_region,
  p.service_tier, p.execution_mode, p.dimension, p.context_band || "standard"].join("|")));
for (const page of product.pages || []) {
  const model = canonicalName(page.provider, page.model_id);
  const doc = docsFor(page.provider, model);
  const card = cardFor(page.provider, model);
  for (const r of page.rows || []) {
    let regions = doc ? docRegionsForEndpoint(doc.availability, r.endpoint_type) : [];
    let availabilitySource = "english-documentation";
    if (!regions.length && card) { regions = docRegionsForEndpoint(card.availability, r.endpoint_type); availabilitySource = "english-model-card"; }
    if (!regions.length) { regions = apiRegions(page.provider, model, r.endpoint_type); availabilitySource = "price-list-api"; }
    regions = regions.filter((x) => !x.startsWith("us-gov-"));
    if (r.endpoint_type === "regional-cris") {
      const prefixes = GEO_SOURCE_PREFIX[r.geo || "us"] || [];
      regions = regions.filter((x) => prefixes.some((pre) => x.startsWith(pre)));
    }
    for (const region of regions) for (const dimension of PRODUCT_DIMENSIONS) {
      if (r[dimension] == null) continue;
      const p = {
        provider: page.provider, model_id: model, status: doc?.status || "ga",
        endpoint_type: r.endpoint_type, source_region: region,
        service_tier: r.service_tier, execution_mode: r.execution_mode,
        dimension, context_band: "standard", price_per_1m: r[dimension],
        raw_unit: "USD per 1M tokens", source: "english-product-pricing-page",
        availability_source: availabilitySource, source_url: page.url,
        effective_date: product.generated_at, offer_version: `product-page:${product.generated_at}`,
      };
      const k = [p.provider, norm(p.model_id), p.endpoint_type, p.source_region, p.service_tier, p.execution_mode, p.dimension, "standard"].join("|");
      if (productPageKeys.has(k)) continue;
      productPageKeys.add(k);
      pagePoints.push(p);
    }
  }
}

const key = (p) => [p.provider, norm(p.model_id), p.endpoint_type, p.source_region,
  p.service_tier, p.execution_mode, p.dimension, p.context_band || "standard"].join("|");
const pageKeys = new Set(pagePoints.map(key));
const availabilityRegionsFor = (availability, endpoint) => endpoint === "in-region"
  ? [...new Set([...(availability?.["in-region"] || []), ...(availability?.["in-region-mantle"] || [])])]
  : (availability?.[endpoint] || []);
const docRegionsFor = (doc, endpoint) => availabilityRegionsFor(doc?.availability, endpoint);
// Documentation is source #2: for documented models it determines release
// status and filters API-priced routes that the compatibility table does not
// advertise. Models not yet in that doc remain available via API fallback.
const documentedApi = apiPoints.flatMap((p) => {
  const doc = docsFor(p.provider, p.model_id);
  if (!doc) return [p];
  const current = docRegionsFor(doc, p.endpoint_type);
  if (current.includes(p.source_region)) return [{ ...p, status: doc.status, availability_source: "english-documentation" }];
  // The offer's UsageType does not always distinguish Geo from in-region
  // (for example Llama 3.2 and Claude Opus 4.1). Only remap an invalid
  // in-region classification to Geo when Documentation explicitly supports
  // Geo in that source region. Never remap a generic/Geo SKU to Global: doing
  // so merged Grok's $2/$6 Global rate with its $2.2/$6.6 standard rate and
  // produced a fake "two prices" range.
  if (p.endpoint_type === "in-region" && docRegionsFor(doc, "regional-cris").includes(p.source_region)) {
    return [{ ...p, endpoint_type: "regional-cris", status: doc.status,
      availability_source: "english-documentation", api_endpoint_type: p.endpoint_type }];
  }
  return [];
});
const apiByKey = new Map();
for (const p of documentedApi) {
  const k = key(p); const values = apiByKey.get(k) || new Set(); values.add(p.price_per_1m); apiByKey.set(k, values);
}
const conflicts = [];
// Model-card pricing (the "Pricing" section of each model-card page in the Bedrock user guide).
// Some models -- today the OpenAI GPT-5.x/6.x family -- publish prices only there: not on the
// pricing page and not (yet) in the offer files. A card price is a literal USD figure per
// inference option; the regions it applies to come from the compatibility table (Documentation),
// exactly like page prices without an explicit region list. Rules:
//   * fill-only: a key already published by the English pricing page or the Price List API is
//     left alone; a differing card price is reported in `model_card_conflicts`, never applied.
//   * only the Standard tier is ingested (Ultrafast rows are collected but not shown).
//   * Commercial regions come from the compatibility table when it already lists the model.
//     For a newly launched model that has not reached that catalog yet, the model card's own
//     bedrock-mantle / bedrock-runtime availability matrices are the fallback. No region is inferred.
//   * cache writes are stored as cache_write_30m and skipped for routes where the API already
//     has a cache_write_* price.
const routeKey = (p) => [p.provider, norm(p.model_id), p.endpoint_type, p.source_region,
  p.service_tier, p.execution_mode, p.context_band || "standard"].join("|");
const apiCacheWriteRoutes = new Set(documentedApi.filter((p) => /^cache_write/.test(p.dimension)).map(routeKey));
const CARD_DIMENSIONS = [["input", "input"], ["output", "output"], ["cache_read", "cache_read"], ["cache_write", "cache_write_30m"]];
const cardPoints = [], cardConflicts = [], cardKeys = new Set();
for (const m of cards.models || []) {
  const model = canonicalName(m.provider, m.model_id);
  const doc = docsFor(m.provider, model);
  const availability = doc?.availability || m.availability;
  const availabilitySource = doc ? "english-documentation" : "english-model-card";
  for (const r of m.rows || []) {
    if (r.tier !== "standard") continue;
    let regions;
    if (r.scope === "govcloud") regions = r.endpoint === "in-region" ? r.regions : [];
    else {
      if (!availability) continue;
      regions = availabilityRegionsFor(availability, r.endpoint).filter((x) => !x.startsWith("us-gov-"));
      // A Geo row prices one geography: "US CRIS" -> us-* sources, "IN CRIS" -> the India regions.
      // Rows collected before `geo` existed are US rows. Other source regions are left unpriced.
      if (r.endpoint === "regional-cris") {
        const geo = r.geo || "us";
        regions = regions.filter((x) => (GEO_SOURCE_PREFIX[geo] || []).some((pre) => x.startsWith(pre)));
      }
    }
    for (const region of regions) for (const [field, dimension] of CARD_DIMENSIONS) {
      const price = r[field];
      if (price == null) continue;
      const p = {
        provider: m.provider, model_id: model, status: doc?.status || "ga",
        endpoint_type: r.endpoint, source_region: region, service_tier: "standard", execution_mode: "online",
        dimension, context_band: r.band || "standard", context_threshold: r.context_threshold || null,
        price_per_1m: price,
        raw_unit: "USD per 1M tokens", source: "english-model-card",
        availability_source: r.scope === "govcloud" ? "english-model-card" : availabilitySource,
        source_url: m.doc_url, effective_date: cards.generated_at, offer_version: `model-card:${cards.generated_at}`,
      };
      const k = key(p);
      if (pageKeys.has(k) || cardKeys.has(k)) continue;
      if (dimension === "cache_write_30m" && apiCacheWriteRoutes.has(routeKey(p))) continue;
      const apiValues = apiByKey.get(k);
      if (apiValues) {
        if (!apiValues.has(price)) cardConflicts.push({ key: k, model_card_price: price, api_prices: [...apiValues].sort((a, b) => a - b), source_url: m.doc_url });
        continue;
      }
      cardKeys.add(k);
      cardPoints.push(p);
    }
  }
}
for (const p of pagePoints) {
  const values = apiByKey.get(key(p));
  if (values && !values.has(p.price_per_1m)) {
    const api_prices = [...values].sort((a,b)=>a-b);
    p.source_conflict = true;
    p.api_price_per_1m = api_prices;
    conflicts.push({ key: key(p), english_price: p.price_per_1m, api_prices });
  }
}
// A product page names its cache-write window ("Cache write 30 minutes"). The offer file books the
// same SKU as a generic cache write that parses as cache_write_5m, which would show a second,
// mislabeled cache-write price for the route. Where the product page prices cache writes, it wins.
const productCacheWriteRoutes = new Set(pagePoints
  .filter((p) => p.source === "english-product-pricing-page" && /^cache_write/.test(p.dimension)).map(routeKey));
// Page first: remove exact API keys the page publishes, then append page points.
const apiFallback = documentedApi.filter((p) => !pageKeys.has(key(p))
  && !(/^cache_write/.test(p.dimension) && productCacheWriteRoutes.has(routeKey(p))));
const pricePoints = [...pagePoints, ...cardPoints, ...apiFallback];

const priced = new Set(pricePoints.filter((p) => /^(input|output)$/.test(p.dimension)).map((p) => id(p.provider, p.model_id)));
const allNamed = new Map();
// Only models explicitly present on the English pricing page are candidates for
// "price pending". Documentation contains image/embedding/non-token models that
// do not belong in this token-cost view; it validates launch/availability only.
for (const m of english.models || []) allNamed.set(id(m.provider, m.name), m);
const announcedModels = [...allNamed.values()].map((m) => {
  const d = docsById.get(id(m.provider, m.name));
  const card = cardFor(m.provider, m.name);
  // Pricing tabs often name a just-launched model without linking its card. Prefer the concrete
  // compatibility-table card, then the provider index card, over an index or pricing-page URL.
  const url = d?.doc_url || card?.doc_url || m.url;
  return { ...m, url, pricing_available: priced.has(id(m.provider, m.name)),
    validation_source: d ? "english-documentation" : card ? "english-model-card" : "english-pricing-page" };
}).sort((a,b)=>a.provider.localeCompare(b.provider)||a.name.localeCompare(b.name));

const merged = {
  generated_at: new Date().toISOString(),
  source_priority: ["english-pricing-page", "english-product-pricing-page", "english-documentation", "price-list-api"],
  english_pricing_checked_at: english.generated_at || null,
  english_documentation_checked_at: docs.generated_at || null,
  product_pricing_checked_at: product.generated_at || null,
  model_card_checked_at: cards.generated_at || null,
  offer_version: `${bed.offer_version} + ${abfm.offer_version}`,
  as_of: { AmazonBedrock: bed.offer_version, AmazonBedrockFoundationModels: abfm.offer_version },
  sources: [
    { code: "EnglishPricingPage", url: english.source, price_pairs: english.prices?.length || 0 },
    { code: "EnglishProductPricingPages", urls: (product.pages || []).map((x) => x.url), price_rows: (product.pages || []).reduce((n, x) => n + (x.rows?.length || 0), 0) },
    { code: "EnglishDocumentation", url: docs.source, models: docs.models?.length || 0 },
    { code: "EnglishModelCards", url: cards.source || null, models: (cards.models || []).filter((m) => m.rows?.length).length, price_points: cardPoints.length },
    { code: "AmazonBedrock", version: bed.offer_version, count: bed.count },
    { code: "AmazonBedrockFoundationModels", version: abfm.offer_version, count: abfm.count },
  ],
  regions: [...new Set(pricePoints.map((p) => p.source_region))].sort(),
  count: pricePoints.length,
  english_page_points: pagePoints.length,
  model_card_points: cardPoints.length,
  model_card_conflicts: cardConflicts,
  api_fallback_points: apiFallback.length,
  source_conflicts: conflicts,
  special_count: specialPrices.length,
  special_prices: specialPrices,
  announced_models: announcedModels,
  price_points: pricePoints,
};
const wrote = writeJsonIfChanged(join(ROOT, "web/pricing.json"), merged);
if (!wrote) console.log("web/pricing.json unchanged apart from generated_at -- kept");
console.log(`merged ${merged.count} points: English page ${pagePoints.length} first, API fallback ${apiFallback.length}; ${conflicts.length} source conflicts`);
