// MUSO reward pool, end to end on Solana devnet:
// sponsor funds a USDC pool -> event ends -> MUSO's allocator publishes a Merkle root of
// watch-time shares -> fan creators claim (relayed, so gasless for them) -> sponsor reclaims leftovers.
// Uses a test 6-decimal "USDC" mint so it runs without Circle's devnet faucet.
import {
  Connection, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction,
  sendAndConfirmTransaction,
} from "@solana/web3.js";
import { createMint, getOrCreateAssociatedTokenAccount, mintTo, getAccount, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "fs";
import { createHash } from "crypto";
import os from "os";

const PROGRAM_ID = new PublicKey("FuU8xZTMkDz5goYKP6wBRD31be4ArVPm7xkVnFsSzuJT");
const DEVNET_USDC = new PublicKey("4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU"); // Circle devnet USDC
const conn = new Connection("https://api.devnet.solana.com", "confirmed");
const loadKp = (p) => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(p))));
const sponsor = loadKp(`${os.homedir()}/.config/solana/id.json`); // also the admin + fee payer
mkdirSync(".keys", { recursive: true });
const persisted = (name) => {
  const p = `.keys/${name}.json`;
  if (!existsSync(p)) writeFileSync(p, JSON.stringify([...Keypair.generate().secretKey]));
  return loadKp(p);
};
const allocator = persisted("allocator"); // MUSO backend's allocator key
const fans = [Keypair.generate(), Keypair.generate(), Keypair.generate()];

const USDC = (n) => BigInt(Math.round(n * 1e6));
const fmt = (b) => (Number(b) / 1e6).toFixed(2) + " USDC";
const u8 = (n) => Buffer.from([n]);
const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
const i64 = (n) => { const b = Buffer.alloc(8); b.writeBigInt64LE(BigInt(n)); return b; };
const sha = (...parts) => createHash("sha256").update(Buffer.concat(parts)).digest();
const m = (pubkey, isSigner, isWritable) => ({ pubkey, isSigner, isWritable });
const SYS = m(SystemProgram.programId, false, false);
const TOK = m(TOKEN_PROGRAM_ID, false, false);
const pda = (...seeds) => PublicKey.findProgramAddressSync(seeds, PROGRAM_ID)[0];
const send = async (label, keys, data, signers) => {
  const sig = await sendAndConfirmTransaction(conn,
    new Transaction().add(new TransactionInstruction({ programId: PROGRAM_ID, keys, data })), signers);
  console.log(`${label.padEnd(26)} https://explorer.solana.com/tx/${sig}?cluster=devnet`);
  return sig;
};
const expectFail = async (label, fn) => {
  try { await fn(); console.log(`✗ ${label} SHOULD HAVE FAILED`); process.exitCode = 1; }
  catch (e) { const code = (e.message.match(/custom program error: (0x[0-9a-f]+)/) || [])[1];
    console.log(`✓ rejected: ${label}${code ? ` (error ${parseInt(code)})` : " (account already exists)"}`); }
};
const chainNow = async () => conn.getBlockTime(await conn.getSlot());
const waitUntil = async (t) => { while ((await chainNow()) < t) await new Promise((r) => setTimeout(r, 3000)); };

// Merkle tree (sorted pairs, sha256), leaf = sha256(sha256(campaign_id_le || recipient || amount_le))
const leaf = (id, who, amt) => sha(sha(u64(id), who.toBuffer(), u64(amt)));
const pair = (a, b) => (Buffer.compare(a, b) <= 0 ? sha(a, b) : sha(b, a));
function tree(leaves) {
  const layers = [leaves];
  while (layers.at(-1).length > 1) {
    const l = layers.at(-1), next = [];
    for (let i = 0; i < l.length; i += 2) next.push(i + 1 < l.length ? pair(l[i], l[i + 1]) : l[i]);
    layers.push(next);
  }
  const proof = (idx) => {
    const out = [];
    for (const l of layers.slice(0, -1)) {
      const sib = idx ^ 1;
      if (sib < l.length) out.push(l[sib]);
      idx >>= 1;
    }
    return out;
  };
  return { root: layers.at(-1)[0], proof };
}

// ── 0. one-time setup: test USDC mint + program config ──
const config = pda(Buffer.from("config"));
let mint;
if (existsSync(".keys/mint.json")) mint = new PublicKey(JSON.parse(readFileSync(".keys/mint.json")));
else {
  mint = await createMint(conn, sponsor, sponsor.publicKey, null, 6);
  writeFileSync(".keys/mint.json", JSON.stringify(mint.toBase58()));
}
console.log("test USDC mint:", mint.toBase58());
if (!(await conn.getAccountInfo(config))) {
  await send("init config", [m(sponsor.publicKey, true, true), m(config, false, true), SYS],
    Buffer.concat([u8(0), allocator.publicKey.toBuffer(), u8(2), DEVNET_USDC.toBuffer(), mint.toBuffer()]), [sponsor]);
}

// fund allocator with fees; give the sponsor 100 test USDC
await sendAndConfirmTransaction(conn, new Transaction().add(SystemProgram.transfer({
  fromPubkey: sponsor.publicKey, toPubkey: allocator.publicKey, lamports: 5_000_000 })), [sponsor]);
const sponsorAta = await getOrCreateAssociatedTokenAccount(conn, sponsor, mint, sponsor.publicKey);
await mintTo(conn, sponsor, mint, sponsorAta.address, sponsor, USDC(100));

// ── 1. sponsor funds a reward pool for an event ──
const cfg = (await conn.getAccountInfo(config)).data;
const id = cfg.readBigUInt64LE(65) + 1n;
const campaign = pda(Buffer.from("campaign"), u64(id));
const vault = pda(Buffer.from("vault"), campaign.toBuffer());
const endsAt = (await chainNow()) + 20;
await send(`create campaign #${id}`, [
  m(sponsor.publicKey, true, true), m(config, false, true), m(campaign, false, true), m(vault, false, true),
  m(mint, false, false), m(sponsorAta.address, false, true), TOK, SYS,
], Buffer.concat([u8(2), u64(USDC(100)), i64(endsAt), i64(120), u64(USDC(50)), sha(Buffer.from("muso-pool:sunburn-goa-2026"))]),
[sponsor]);
console.log("  vault holds", fmt((await getAccount(conn, vault)).amount));

await expectFail("publishing before the event ends", () => send("publish (early)",
  [m(allocator.publicKey, true, false), m(config, false, false), m(campaign, false, true)],
  Buffer.concat([u8(3), Buffer.alloc(32, 1), u64(1)]), [allocator]));

// ── 2. event ends; MUSO computes shares from verified watch time ──
console.log("  waiting for the event to end…");
await waitUntil(endsAt);
const shares = [USDC(40), USDC(25), USDC(15)]; // e.g. 50% / 31% / 19% of qualified watch time, 80 of 100 allocated
const t = tree(fans.map((f, i) => leaf(id, f.publicKey, shares[i])));
const publish = [m(allocator.publicKey, true, false), m(config, false, false), m(campaign, false, true)];
await send("publish allocations", publish, Buffer.concat([u8(3), t.root, u64(USDC(80))]), [allocator]);
await expectFail("publishing twice", () => send("publish again", publish, Buffer.concat([u8(3), t.root, u64(USDC(80))]), [allocator]));

// ── 3. fans claim (relayed by MUSO, so fans need no SOL) ──
const claimKeys = async (fan) => {
  const ata = await getOrCreateAssociatedTokenAccount(conn, sponsor, mint, fan.publicKey);
  return [m(sponsor.publicKey, true, true), m(campaign, false, true), m(vault, false, true), m(fan.publicKey, false, false),
    m(ata.address, false, true), m(pda(Buffer.from("claim"), campaign.toBuffer(), fan.publicKey.toBuffer()), false, true), TOK, SYS];
};
const claimData = (amt, proof) => Buffer.concat([u8(4), u64(amt), u8(proof.length), ...proof]);
const k0 = await claimKeys(fans[0]);
await expectFail("claiming more than allocated", () => send("claim (inflated)", k0, claimData(USDC(45), t.proof(0)), [sponsor]));
for (let i = 0; i < fans.length; i++) {
  await send(`fan ${i + 1} claims ${fmt(shares[i])}`, i ? await claimKeys(fans[i]) : k0, claimData(shares[i], t.proof(i)), [sponsor]);
}
await expectFail("claiming twice", () => send("claim again", k0, claimData(shares[0], t.proof(0)), [sponsor]));
for (let i = 0; i < fans.length; i++) {
  const ata = await getOrCreateAssociatedTokenAccount(conn, sponsor, mint, fans[i].publicKey);
  console.log(`  fan ${i + 1} wallet: ${fmt((await getAccount(conn, ata.address)).amount)}`);
}

// ── 4. claim window closes; sponsor gets the unallocated 20 back ──
const reclaim = [m(sponsor.publicKey, true, false), m(campaign, false, true), m(vault, false, true), m(sponsorAta.address, false, true), TOK];
await expectFail("reclaiming during the claim window", () => send("reclaim (early)", reclaim, u8(5), [sponsor]));
const deadline = Number((await conn.getAccountInfo(campaign)).data.readBigInt64LE(91));
console.log("  waiting for the claim window to close…");
await waitUntil(deadline + 2);
await send("sponsor reclaims leftover", reclaim, u8(5), [sponsor]);
console.log("  vault now holds", fmt((await getAccount(conn, vault)).amount));
console.log(`\nCampaign ${campaign.toBase58()}`);
