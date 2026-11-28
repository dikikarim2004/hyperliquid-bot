// Menyetujui API wallet (agent) dari akun MASTER. Dijalankan LOKAL oleh pemilik akun; private key master
// tidak pernah dikirim ke server platform. Aksi: approveAgent (docs exchange-endpoint "Approve an API wallet").
//
// Pemakaian:
//   MASTER_PRIVATE_KEY=0x... AGENT_ADDRESS=0x... HL_ENV=TESTNET npm run approve-agent
import { ExchangeClient, HttpTransport } from "@nktkas/hyperliquid";
import { privateKeyToAccount } from "viem/accounts";

const masterKey = process.env.MASTER_PRIVATE_KEY as `0x${string}` | undefined;
const agentAddress = process.env.AGENT_ADDRESS;
const hlEnv = (process.env.HL_ENV ?? "TESTNET").toUpperCase();
const agentName = process.env.AGENT_NAME ?? "meridian-hl";

if (!masterKey || !agentAddress) {
  console.error("Wajib: MASTER_PRIVATE_KEY dan AGENT_ADDRESS. Opsional: HL_ENV=TESTNET|MAINNET, AGENT_NAME");
  process.exit(1);
}
if (hlEnv !== "TESTNET" && hlEnv !== "MAINNET") {
  console.error("HL_ENV harus TESTNET atau MAINNET");
  process.exit(1);
}

const exchange = new ExchangeClient({
  transport: new HttpTransport({ isTestnet: hlEnv === "TESTNET" }),
  wallet: privateKeyToAccount(masterKey),
});
const res = await exchange.approveAgent({ agentAddress: agentAddress as `0x${string}`, agentName } as any);
console.log(`approveAgent (${hlEnv}) ->`, JSON.stringify(res));
console.log("Selanjutnya panggil POST /accounts/:id/verify pada API platform.");
