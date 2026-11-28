// ReAct loop (padanan agent.js Meridian): LLM -> tool call -> hasil -> ulangi sampai jawaban akhir / maxSteps.
import OpenAI from "openai";
import { jsonrepair } from "jsonrepair";
import { getEnv } from "../env";
import { db } from "../db";
import { getLessonsForPrompt } from "../learning/lessons";
import { buildSystemPrompt } from "./prompt";
import { ONCE_PER_SESSION, ROLE_TOOLS, toolsForRole } from "./tools";
import { executeTool } from "./executor";
import { log, errMsg } from "../logger";
import type { AccountCtx } from "../trading";
import type { AgentRole } from "../types";

let client: OpenAI | null = null;
function llm(): OpenAI {
  if (!client) client = new OpenAI({ apiKey: getEnv().LLM_API_KEY, baseURL: getEnv().LLM_BASE_URL });
  return client;
}

function modelFor(ctx: AccountCtx, role: AgentRole): string {
  const m = ctx.cfg.models;
  return (role === "SCREENER" ? m.screening : role === "MANAGER" ? m.management : m.general) ?? getEnv().LLM_MODEL;
}

async function complete(model: string, messages: any[], tools: any[]): Promise<any> {
  try {
    return await llm().chat.completions.create({ model, messages, tools, tool_choice: "auto", temperature: 0.2 });
  } catch (e: any) {
    const fb = getEnv().LLM_FALLBACK_MODEL;
    if (fb && [502, 503, 529].includes(e?.status)) {
      log.warn("model utama gagal, pakai fallback", { status: e.status });
      return llm().chat.completions.create({ model: fb, messages, tools, tool_choice: "auto", temperature: 0.2 });
    }
    throw e;
  }
}

export interface AgentResult { text: string; steps: number; toolsCalled: string[] }

export async function agentLoop(ctx: AccountCtx, role: AgentRole, goal: string): Promise<AgentResult> {
  const lessons = await getLessonsForPrompt(ctx.account.id, role);
  const recent: any[] = await db().decision.findMany({ where: { accountId: ctx.account.id }, orderBy: { createdAt: "desc" }, take: 8 });
  const system = await buildSystemPrompt(role, ctx, lessons, recent.map((d) => `${d.type} ${d.coin ?? ""} ${d.summary}`));
  const messages: any[] = [{ role: "system", content: system }, { role: "user", content: goal }];
  const tools = toolsForRole(role);
  const allowed = ROLE_TOOLS[role];
  const executed = new Set<string>();
  const called: string[] = [];
  const model = modelFor(ctx, role);
  let nudged = false;

  for (let step = 1; step <= ctx.cfg.agent.maxSteps; step++) {
    const res = await complete(model, messages, tools);
    const msg = res.choices?.[0]?.message;
    if (!msg) throw new Error("respons LLM kosong");
    messages.push(msg);
    const calls = msg.tool_calls ?? [];
    if (calls.length === 0) {
      // SCREENER/MANAGER wajib memakai tool minimal sekali (padanan shouldRequireRealToolUse)
      if (role !== "GENERAL" && called.length === 0 && !nudged) {
        nudged = true;
        messages.push({ role: "user", content: "Gunakan tool untuk mengambil data nyata sebelum menyimpulkan." });
        continue;
      }
      return { text: msg.content ?? "", steps: step, toolsCalled: called };
    }
    const results = await Promise.all(calls.map(async (tc: any) => {
      const name: string = tc.function.name;
      let out: unknown;
      try {
        if (!allowed.has(name)) out = { error: `tool ${name} tidak diizinkan untuk peran ${role}` };
        else {
          const args = tc.function.arguments ? JSON.parse(jsonrepair(tc.function.arguments)) : {};
          const key = name === "close_position" ? `${name}:${args.position_id}` : name;
          if ((ONCE_PER_SESSION.has(name) || name === "close_position") && executed.has(key)) out = { error: "Sudah dijalankan pada sesi ini" };
          else {
            if (ONCE_PER_SESSION.has(name) || name === "close_position") executed.add(key);
            called.push(name);
            out = await executeTool(ctx, role, name, args);
          }
        }
      } catch (e) {
        out = { error: errMsg(e) };
      }
      return { role: "tool", tool_call_id: tc.id, content: JSON.stringify(out).slice(0, 12000) };
    }));
    messages.push(...results);
  }
  return { text: "maxSteps tercapai", steps: ctx.cfg.agent.maxSteps, toolsCalled: called };
}
