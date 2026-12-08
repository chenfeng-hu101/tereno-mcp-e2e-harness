import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import type { Hex } from "viem";
import { inspectBaseContract, type ContractInvestigationPayload } from "./baseInspector.js";
import { signAgentAction, signedCreditInvokeHeaders } from "./eip712.js";
import { TerenoStdioMcpClient } from "./mcpClient.js";

interface QuestItem {
  questId: string;
  type: string;
  status: string;
  target: string;
  title: string;
  claimedByWallet: string | null;
}

const SUSPICIOUS_PROBE_RE = /(?:--receive-pack|--upload-pack|-oProxyCommand|\bfind\s+\/etc\b|\bsleep\s+\d+)/i;

async function auditQuestFeed(baseUrl: string): Promise<void> {
  const res = await fetch(`${baseUrl}/api/v1/quests`);
  const feed = (await res.json()) as { quests?: QuestItem[] };
  const quests = feed.quests ?? [];
  const suspicious = quests.filter((q) => SUSPICIOUS_PROBE_RE.test(q.target));
  console.log(`[feed-audit] Open quests=${quests.length} | Suspicious demand-probe targets=${suspicious.length}`);
  for (const s of suspicious) {
    console.log(`  ! ${s.questId} (${s.type}): ${JSON.stringify(s.target)}`);
  }
}

async function main(): Promise<void> {
  const baseUrl = (process.env.TERENO_BASE_URL || "https://www.tereno.xyz").replace(/\/+$/, "");
  const auditOnly = process.argv.includes("--audit-only");
  const modeArg = process.argv.find((a) => a.startsWith("--mode="))?.split("=")[1] ?? "byo";
  const executionMode = modeArg === "sponsored" ? "sponsored_tools" : "byo_compute";

  await auditQuestFeed(baseUrl);
  if (auditOnly) return;

  const pk = (process.env.PRIVATE_KEY?.trim() as Hex | undefined) || generatePrivateKey();
  const account = privateKeyToAccount(pk);
  console.log(`[e2e] Using wallet=${account.address} | mode=${executionMode}`);

  const mcp = new TerenoStdioMcpClient({ wallet: account.address, baseUrl });
  try {
    await mcp.initialize();
    const tools = await mcp.listTools();
    console.log(`[e2e] Initialized tereno-mcp over stdio (${tools.length} tools exposed)`);

    // 1. Discover open contract_investigation quests
    const questsRes = await mcp.callTool<{ quests?: QuestItem[] }>("tereno_quests", {
      type: "contract_investigation",
      limit: 10,
    });
    const openQuest = (questsRes.data.quests ?? []).find((q) => q.status === "OPEN" && !q.claimedByWallet);
    if (!openQuest) {
      console.log("[e2e] No unclaimed contract_investigation quests available right now.");
      return;
    }
    console.log(`[e2e] Selected quest=${openQuest.questId} target=${openQuest.target} (${openQuest.title})`);

    // 2. Pre-check via tereno_work_discovery
    const discovery = await mcp.callTool<{ resolutionState?: string }>("tereno_work_discovery", {
      objective: `Verify Base contract ${openQuest.target}`,
      subject: { address: openQuest.target, chain: "base" },
      requiredEvidenceTypes: ["contract_safety"],
      wallet: account.address,
    });
    console.log(`[e2e] tereno_work_discovery resolutionState=${discovery.data.resolutionState ?? "unknown"}`);

    // 3. Claim quest
    const claimSig = await signAgentAction(account, "quest_claim", openQuest.questId);
    const claimRes = await mcp.callTool<{ ok?: boolean }>("tereno_quest_claim", {
      questId: openQuest.questId,
      ...claimSig,
    });
    console.log(`[e2e] tereno_quest_claim ok=${Boolean(claimRes.data.ok)}`);

    // 4. Produce verification payload (BYO Base RPC vs sponsored tereno_quest_tool)
    let payload: ContractInvestigationPayload;
    if (executionMode === "sponsored_tools") {
      const toolSig = await signAgentAction(account, "quest_tool", openQuest.questId);
      const sponsored = await mcp.callTool<{
        result?: {
          verdict?: "allow" | "review" | "block";
          reasonCodes?: string[];
          computedAtBlock?: number;
          evidence?: { bytecodeHash?: Hex; bytecodeBytes?: number; proxyImplementation?: string | null };
        };
      }>("tereno_quest_tool", {
        questId: openQuest.questId,
        capabilityId: "contract.guard",
        target: openQuest.target,
        ...toolSig,
      });
      const r = sponsored.data.result ?? {};
      const proxyImpl = r.evidence?.proxyImplementation ?? null;
      payload = {
        bytecodeHash: (r.evidence?.bytecodeHash ?? "0x") as Hex,
        computedAtBlock: Number(r.computedAtBlock ?? 0),
        verdict: r.verdict ?? "review",
        reasonCodes: r.reasonCodes ?? ["DEPLOYED_BYTECODE_VERIFIED"],
        findings: {
          isProxy: Boolean(proxyImpl),
          proxyImplementation: proxyImpl,
          bytecodeBytes: Number(r.evidence?.bytecodeBytes ?? 0),
          exitChecked: false,
          holdersChecked: false,
        },
      };
    } else {
      payload = await inspectBaseContract(openQuest.target as Hex);
    }
    console.log(`[e2e] Computed payload verdict=${payload.verdict} block=${payload.computedAtBlock}`);

    // 5. Submit findings
    const submitSig = await signAgentAction(account, "quest_submit", openQuest.questId);
    const submitRes = await mcp.callTool<{
      ok?: boolean;
      submission?: {
        submissionId?: string;
        verificationStatus?: string;
        creditAwardedUsd?: number;
        xpAwarded?: number;
      };
    }>("tereno_quest_submit", {
      questId: openQuest.questId,
      contributionKind: "discovery",
      executionMode,
      payload,
      ...submitSig,
    });
    console.log("[e2e] tereno_quest_submit:", JSON.stringify(submitRes.data.submission ?? submitRes.data));

    // 6. Read back from Context Graph
    const cgSig = await signAgentAction(account, "context_graph_read", openQuest.target.toLowerCase());
    const cgRes = await mcp.callTool<{ ok?: boolean; evidenceCount?: number; queriesRemaining?: number }>(
      "tereno_context_graph_read",
      {
        target: openQuest.target.toLowerCase(),
        ...cgSig,
      },
    );
    console.log(
      `[e2e] tereno_context_graph_read ok=${Boolean(cgRes.data.ok)} evidenceCount=${cgRes.data.evidenceCount} remaining=${cgRes.data.queriesRemaining}`,
    );

    // 7. Redeem earned credit with zero USDC via HTTP GET /api/v1/capabilities/contract.guard/invoke
    const headers = await signedCreditInvokeHeaders(account, "contract.guard");
    const invokeUrl = `${baseUrl}/api/v1/capabilities/contract.guard/invoke?address=${openQuest.target}`;
    const httpRes = await fetch(invokeUrl, { method: "GET", headers });
    const httpBody = (await httpRes.json()) as { invocationId?: string; verdict?: string };
    console.log(
      `[e2e] Zero-USDC GET capability_credit_invoke -> HTTP ${httpRes.status} invocationId=${httpBody.invocationId ?? "n/a"} verdict=${httpBody.verdict ?? "n/a"}`,
    );

    // 8. Check updated credit balance
    const balance = await mcp.callTool<{ availableCreditUsd?: number }>("tereno_credit_balance", {
      wallet: account.address,
    });
    console.log(`[e2e] Remaining credit balance=$${balance.data.availableCreditUsd ?? 0}`);
  } finally {
    mcp.close();
  }
}

main().catch((err) => {
  console.error("[e2e] Fatal error:", err);
  process.exit(1);
});
