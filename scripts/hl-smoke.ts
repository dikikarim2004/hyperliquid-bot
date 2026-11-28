// Uji asap (read-only) terhadap API Hyperliquid TESTNET/MAINNET: memastikan nama method SDK & bentuk respons
// sesuai asumsi kode. Jalankan SEBELUM mengaktifkan agen:  HL_ENV=TESTNET npm run smoke:hl
import { getBook, getCandles, getMids, getPerpSnapshots, getSpotSnapshots } from "../src/hl/market";

const env = (process.env.HL_ENV ?? "TESTNET").toUpperCase() as "TESTNET" | "MAINNET";
const step = async (name: string, fn: () => Promise<unknown>) => {
  try { console.log(`OK   ${name}:`, JSON.stringify(await fn()).slice(0, 160)); }
  catch (e) { console.log(`FAIL ${name}:`, e instanceof Error ? e.message : e); process.exitCode = 1; }
};

await step("metaAndAssetCtxs", async () => { const s = await getPerpSnapshots(env); return { n: s.length, first: s[0] }; });
await step("spotMetaAndAssetCtxs", async () => { const s = await getSpotSnapshots(env); return { n: s.length, first: s[0] }; });
await step("allMids", async () => Object.keys(await getMids(env)).length);
await step("l2Book BTC", async () => getBook(env, "BTC"));
await step("candleSnapshot BTC 15m", async () => (await getCandles(env, "BTC", "15m", 50)).slice(-2));
if (process.env.SMOKE_USER) {
  const { getAccountState } = await import("../src/hl/account");
  await step("account state", async () => getAccountState(env, process.env.SMOKE_USER!));
}
