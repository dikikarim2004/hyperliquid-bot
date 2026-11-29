import { getEnv } from "../env";
import { computeLive } from "../rules/liveness";

export function liveNow(acc: any, user: any): boolean {
  return computeLive({
    dryRun: acc.dryRun, agentVerified: acc.agentVerified, env: acc.env,
    allowMainnetLive: getEnv().ALLOW_MAINNET_LIVE, userMainnetAllowed: user.mainnetAllowed === true,
  });
}

export function modeText(acc: any, user: any): string {
  if (liveNow(acc, user)) return "LIVE";
  if (!acc.dryRun) return "dry-run (live diminta tetapi belum memenuhi syarat)";
  return "dry-run";
}
