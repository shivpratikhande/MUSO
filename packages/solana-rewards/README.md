# @muso/solana-rewards: MUSO reward pools on Solana

A native Solana program that pays **fans who film live events** in **USDC**, based on the real attention their clips earn. It is a port of [`packages/contracts/src/RewardCampaigns.sol`](../contracts/src/RewardCampaigns.sol) to Solana.

**Devnet program ID:** [`FuU8xZTMkDz5goYKP6wBRD31be4ArVPm7xkVnFsSzuJT`](https://explorer.solana.com/address/FuU8xZTMkDz5goYKP6wBRD31be4ArVPm7xkVnFsSzuJT?cluster=devnet)

## How it fits MUSO

1. A **sponsor** (a brand, venue or artist) funds a reward pool for an event. `CreateCampaign` moves the USDC into a vault token account that the program controls.
2. Fans publish clips. MUSO's backend measures **qualified watch time on the server**. It caps views per viewer, ignores paused and background playback, and flags bots (see the Milestone 5 tests).
3. When the event ends, MUSO's **allocator key** calls `PublishAllocations` with a Merkle root of `(campaign_id, creator, amount)`.
4. Each creator **claims** with their proof. Anyone can relay the claim, so MUSO pays the fees and the fan needs no SOL. The USDC always lands in the creator's own token account.
5. After the claim window closes, the sponsor calls `Reclaim` to get back anything that was not allocated or claimed.

| Instruction | Who | Enforced on-chain |
|---|---|---|
| `InitConfig` / `SetTokenAllowed` | Admin | Allowed mints (USDC / EURC) and the allocator key |
| `CreateCampaign` | Sponsor | Allowed mint, classic SPL Token program only, cap ≤ deposit, deposit pulled into the vault |
| `PublishAllocations` | Allocator | Only after the event ends, only once, total ≤ deposit |
| `Claim` | Anyone, for a creator | Valid Merkle proof, amount ≤ per-creator cap, inside the claim window, one claim receipt PDA per creator, destination must be that creator's own token account |
| `Reclaim` | Sponsor | Only after the claim window, or 30 days after the end if nothing was ever published |

Each leaf is `sha256(sha256(campaign_id_le || recipient || amount_le))`, and tree nodes hash sorted pairs with sha256.

## Build, deploy, demo

```sh
cd program && cargo build-sbf
solana program deploy target/deploy/muso_rewards.so
cd ../client && npm i && npm run demo   # full pool lifecycle on devnet, using a test 6-decimal USDC mint
```

The demo funds a 100 USDC pool and publishes allocations of 40, 25 and 15. Three fans claim through MUSO as relayer, and the sponsor reclaims the remaining 20. It also checks that the program rejects publishing early, publishing twice, inflated claims, double claims and reclaiming early.

The devnet build allows a claim window as short as 60 seconds so the demo finishes in a few minutes. `RewardCampaigns.sol` requires at least 1 day.
