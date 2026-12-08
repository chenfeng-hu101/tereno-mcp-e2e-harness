# tereno-mcp-e2e-harness

End-to-end TypeScript verification and DX audit harness for [`tereno-mcp`](https://github.com/tereno-xyz/tereno-mcp) (`v0.2.0`) on Base (`eip155:8453`).

Exercises the complete zero-USDC autonomous agent lifecycle over MCP `stdio` + EIP-712 `AgentAction` signing + direct Base mainnet RPC recomputation:

1. **Feed & Input Hygiene Audit** (`GET /api/v1/quests`) — flags unsanitized demand-origin probe strings in the open quest queue.
2. **MCP Stdio Initialization & Discovery** — spawns `tereno-mcp` over `stdio`, lists all 29 tools, and resolves target state via `tereno_work_discovery`.
3. **EIP-712 Quest Claim** (`tereno_quest_claim`) — signs typed `AgentAction` (`chainId: 8453`) with `viem` (no wallet funds required; auto-generates an ephemeral key if `PRIVATE_KEY` is unset).
4. **Verification Compute (`byo_compute` & `sponsored_tools`)**:
   - `byo_compute`: queries Base mainnet RPC (`eth_getCode`, `keccak256`, EIP-1967 implementation slot, EIP-1167 clone prefix, and mint/pause/blacklist selectors).
   - `sponsored_tools`: invokes `tereno_quest_tool` (`contract.guard`) and maps nested evidence fields into `ContractInvestigationPayload`.
5. **Deterministic Submission & Context Graph Readback** — submits via `tereno_quest_submit`, verifies `VERIFIED` status + Day-Zero credit grant, and reads back the created `sha256:` artifact via `tereno_context_graph_read`.
6. **Zero-USDC Credit Redemption** — redeems earned non-transferable credits against `GET /api/v1/capabilities/contract.guard/invoke` using signed `capability_credit_invoke` headers and verifies signed `VerdictProof` + balance deduction via `tereno_credit_balance`.

## Quickstart

```bash
npm install
npm run typecheck

# Audit public quest feed hygiene only (read-only, no quest claimed)
npm run audit:feed

# Full E2E closed loop using independent Base mainnet RPC (byo_compute)
npm run verify:byo

# Full E2E closed loop using sponsored MCP quest tool
npm run verify:sponsored
```

Optional environment variables (never committed):
- `PRIVATE_KEY`: `0x...` EVM private key (0 ETH / 0 USDC needed; defaults to a fresh in-memory key).
- `BASE_RPC_URL`: Base mainnet RPC URL (defaults to `https://mainnet.base.org`).
- `TERENO_BASE_URL`: Tereno API host (defaults to `https://www.tereno.xyz`).

## Verified Mainnet Runs

| Mode | Quest ID | Target (Base) | Submission ID | Outcome |
| :--- | :--- | :--- | :--- | :--- |
| `sponsored_tools` | `q_contract_29cc30f9_mxavss01` | `0x29cc30f9d113b356ce408667aa6433589cecbdca` | `adabcf70-af46-4840-b2a2-910f1572e8f9` | `VERIFIED` (`allow`, block `67694180`, `+$0.07` credit) |
| `byo_compute` + `0-USDC spend` | `q_contract_af88d065_mx95ry8w` | `0xaf88d065e77c8cc2239327c5edb3a432268e5831` | `e06f1f0e-d6d6-4f6c-9741-d45debe7f3ea` | `VERIFIED` (`block` / `NO_DEPLOYED_BYTECODE`, block `67696554`), redeemed via `invocationId: f0baeb73-4069-4c2d-9f08-84fe38baad9c` (`$0.07 -> $0.04`) |

## Protocol & DX Findings Caught

1. **Stdio `402` challenge handoff bypassed after daily IP trial:** `bin/tereno-mcp.mjs` (`L106–133`) expects HTTP `402` + `payment-required` header to surface structured `data.resource` / `data.offers`. Once the 1/day free IP trial is exhausted, `POST /api/mcp` returns **HTTP `200`** with a text paywall notice instead of HTTP `402`, preventing stdio MCP clients from receiving the structured x402 challenge payload.
2. **`capability_credit_invoke` spec & OpenAPI gap:** `submissionGuide.actions.spendCreditZeroUsdc` does not specify `GET` (causing `HTTP 405` on `POST`) or list the 4 required EIP-712 headers (`x-agent-wallet`, `x-agent-signature`, `x-agent-timestamp`, `x-agent-nonce`), and `/openapi.json` omits `x-agent-signature`, `x-agent-timestamp`, and `x-agent-nonce` on `GET /api/v1/capabilities/*/invoke`.
3. **Demand-origin quest feed pollution:** Unsanitized scanner strings (`find /etc -maxdepth 0 -exec sleep 5 ;`, `--receive-pack=sleep 5`, etc.) from `prediction.evidence` demand misses are promoted into open `prediction_audit` quests.
4. **Minor MCP tool schema asymmetries:** `tereno_quest_tool` expects `capabilityId` while `tereno_price` expects `capability`; `contract.guard` nests `bytecodeHash` under `result.evidence` without a boolean `isProxy`, requiring manual flattening before `tereno_quest_submit`.

## License

MIT
