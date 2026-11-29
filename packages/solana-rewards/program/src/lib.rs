//! MUSO Reward Campaigns — Solana port of `packages/contracts/src/RewardCampaigns.sol`.
//!
//! A sponsor (a brand, a venue, an artist) deposits USDC into a campaign vault for an event.
//! Fans film the event and publish clips in MUSO; viewers watch them; MUSO's backend measures
//! qualified watch time server-side, removes bots, and computes each creator's share. After the
//! campaign ends the allocator (MUSO's backend key) publishes a Merkle root of
//! (campaign_id, recipient, amount) allocations. Each creator then claims their USDC — or anyone
//! relays the claim for them (gasless for the fan) — and the funds always land in the creator's
//! own token account. After the claim window the sponsor reclaims whatever was not claimed.
//!
//! Enforced on-chain:
//! - only admin-allowed mints (USDC / EURC) and the classic SPL Token program
//! - allocations only after the campaign ends, only once, total <= deposit
//! - no recipient above the campaign's per-recipient cap
//! - one claim per recipient (a claim receipt PDA), only inside the claim window
//! - funds leave the vault only to allocated recipients or back to the sponsor
//!
//! Leaf encoding: sha256(sha256(campaign_id_le || recipient || amount_le)), sorted-pair sha256 nodes.

use solana_program::{
    account_info::{next_account_info, AccountInfo},
    clock::Clock,
    entrypoint::ProgramResult,
    hash::hashv,
    instruction::{AccountMeta, Instruction},
    msg,
    program::{invoke, invoke_signed},
    program_error::ProgramError,
    pubkey::Pubkey,
    rent::Rent,
    system_instruction, system_program,
    sysvar::Sysvar,
};

#[cfg(not(feature = "no-entrypoint"))]
solana_program::entrypoint!(process_instruction);

pub const TOKEN_PROGRAM_ID: Pubkey = solana_program::pubkey!("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const TOKEN_ACCOUNT_LEN: usize = 165;

const MIN_CLAIM_WINDOW: i64 = 60; // devnet demo; RewardCampaigns.sol uses 1 day
const MAX_CLAIM_WINDOW: i64 = 365 * 86_400;
const ALLOCATION_GRACE: i64 = 30 * 86_400;
const MAX_MINTS: usize = 4;
const MAX_PROOF: usize = 32;

#[repr(u32)]
pub enum RewardsError {
    InvalidInstruction = 7000,
    Unauthorized,
    TokenNotAllowed,
    InvalidParams,
    BadAccount,
    CampaignNotEnded,
    AlreadyPublished,
    NotPublished,
    ExceedsDeposit,
    ExceedsRecipientCap,
    ClaimWindowClosed,
    ClaimWindowOpen,
    InvalidProof,
    NothingToReclaim,
}
impl From<RewardsError> for ProgramError {
    fn from(e: RewardsError) -> Self {
        ProgramError::Custom(e as u32)
    }
}
macro_rules! bail {
    ($e:ident) => {
        return Err(RewardsError::$e.into())
    };
}
macro_rules! ensure {
    ($c:expr, $e:ident) => {
        if !($c) {
            bail!($e);
        }
    };
}

// ─────────────────────────── byte helpers ───────────────────────────

struct Reader<'a>(&'a [u8]);
impl<'a> Reader<'a> {
    fn take(&mut self, n: usize) -> Result<&'a [u8], ProgramError> {
        ensure!(self.0.len() >= n, InvalidInstruction);
        let (a, b) = self.0.split_at(n);
        self.0 = b;
        Ok(a)
    }
    fn u8(&mut self) -> Result<u8, ProgramError> {
        Ok(self.take(1)?[0])
    }
    fn u64(&mut self) -> Result<u64, ProgramError> {
        Ok(u64::from_le_bytes(self.take(8)?.try_into().unwrap()))
    }
    fn i64(&mut self) -> Result<i64, ProgramError> {
        Ok(i64::from_le_bytes(self.take(8)?.try_into().unwrap()))
    }
    fn key(&mut self) -> Result<Pubkey, ProgramError> {
        Ok(Pubkey::new_from_array(self.take(32)?.try_into().unwrap()))
    }
    fn b32(&mut self) -> Result<[u8; 32], ProgramError> {
        Ok(self.take(32)?.try_into().unwrap())
    }
}
struct Writer(Vec<u8>);
impl Writer {
    fn put(&mut self, b: &[u8]) -> &mut Self {
        self.0.extend_from_slice(b);
        self
    }
}

// ───────────────────────────── state ─────────────────────────────

const CONFIG_TAG: u8 = 1;
const CAMPAIGN_TAG: u8 = 2;
const RECEIPT_TAG: u8 = 3;

struct Config {
    admin: Pubkey,
    allocator: Pubkey,
    campaign_count: u64,
    mints: [Pubkey; MAX_MINTS], // Pubkey::default() = empty slot
}
const CONFIG_LEN: usize = 1 + 32 + 32 + 8 + 32 * MAX_MINTS;
impl Config {
    fn load(program_id: &Pubkey, acc: &AccountInfo) -> Result<Self, ProgramError> {
        let (pda, _) = Pubkey::find_program_address(&[b"config"], program_id);
        ensure!(acc.key == &pda && acc.owner == program_id, BadAccount);
        let d = acc.data.borrow();
        ensure!(d.len() == CONFIG_LEN && d[0] == CONFIG_TAG, BadAccount);
        let mut r = Reader(&d[1..]);
        let (admin, allocator, campaign_count) = (r.key()?, r.key()?, r.u64()?);
        let mut mints = [Pubkey::default(); MAX_MINTS];
        for m in mints.iter_mut() {
            *m = r.key()?;
        }
        Ok(Self { admin, allocator, campaign_count, mints })
    }
    fn save(&self, acc: &AccountInfo) {
        let mut w = Writer(Vec::with_capacity(CONFIG_LEN));
        w.put(&[CONFIG_TAG]).put(self.admin.as_ref()).put(self.allocator.as_ref()).put(&self.campaign_count.to_le_bytes());
        for m in &self.mints {
            w.put(m.as_ref());
        }
        acc.data.borrow_mut().copy_from_slice(&w.0);
    }
    fn allowed(&self, mint: &Pubkey) -> bool {
        *mint != Pubkey::default() && self.mints.contains(mint)
    }
}

struct Campaign {
    id: u64,
    sponsor: Pubkey,
    mint: Pubkey,
    bump: u8,
    reclaimed: bool,
    ends_at: i64,
    claim_window: i64,
    claim_deadline: i64, // 0 until allocations are published
    deposit: u64,
    max_per_recipient: u64,
    allocated_total: u64,
    claimed_total: u64,
    merkle_root: [u8; 32],
    external_ref: [u8; 32], // MUSO's off-chain reward pool id
}
const CAMPAIGN_LEN: usize = 1 + 8 + 32 + 32 + 1 + 1 + 8 * 7 + 32 + 32;
impl Campaign {
    fn load(program_id: &Pubkey, acc: &AccountInfo) -> Result<Self, ProgramError> {
        ensure!(acc.owner == program_id, BadAccount);
        let d = acc.data.borrow();
        ensure!(d.len() == CAMPAIGN_LEN && d[0] == CAMPAIGN_TAG, BadAccount);
        let mut r = Reader(&d[1..]);
        Ok(Self {
            id: r.u64()?,
            sponsor: r.key()?,
            mint: r.key()?,
            bump: r.u8()?,
            reclaimed: r.u8()? != 0,
            ends_at: r.i64()?,
            claim_window: r.i64()?,
            claim_deadline: r.i64()?,
            deposit: r.u64()?,
            max_per_recipient: r.u64()?,
            allocated_total: r.u64()?,
            claimed_total: r.u64()?,
            merkle_root: r.b32()?,
            external_ref: r.b32()?,
        })
    }
    fn save(&self, acc: &AccountInfo) {
        let mut w = Writer(Vec::with_capacity(CAMPAIGN_LEN));
        w.put(&[CAMPAIGN_TAG])
            .put(&self.id.to_le_bytes())
            .put(self.sponsor.as_ref())
            .put(self.mint.as_ref())
            .put(&[self.bump, self.reclaimed as u8])
            .put(&self.ends_at.to_le_bytes())
            .put(&self.claim_window.to_le_bytes())
            .put(&self.claim_deadline.to_le_bytes())
            .put(&self.deposit.to_le_bytes())
            .put(&self.max_per_recipient.to_le_bytes())
            .put(&self.allocated_total.to_le_bytes())
            .put(&self.claimed_total.to_le_bytes())
            .put(&self.merkle_root)
            .put(&self.external_ref);
        acc.data.borrow_mut().copy_from_slice(&w.0);
    }
}

// ──────────────────────────── helpers ────────────────────────────

fn create_pda<'a>(
    payer: &AccountInfo<'a>,
    target: &AccountInfo<'a>,
    system: &AccountInfo<'a>,
    owner: &Pubkey,
    space: usize,
    seeds: &[&[u8]],
) -> ProgramResult {
    ensure!(*system.key == system_program::id(), BadAccount);
    let lamports = Rent::get()?.minimum_balance(space);
    invoke_signed(
        &system_instruction::create_account(payer.key, target.key, lamports, space as u64, owner),
        &[payer.clone(), target.clone(), system.clone()],
        &[seeds],
    )
}

/// A classic SPL token account holding `mint` and owned by `owner`.
fn check_token_account(acc: &AccountInfo, mint: &Pubkey, owner: &Pubkey) -> ProgramResult {
    ensure!(acc.owner == &TOKEN_PROGRAM_ID, BadAccount);
    let d = acc.data.borrow();
    ensure!(d.len() == TOKEN_ACCOUNT_LEN && &d[0..32] == mint.as_ref() && &d[32..64] == owner.as_ref(), BadAccount);
    Ok(())
}

fn token_transfer<'a>(
    token_program: &AccountInfo<'a>,
    from: &AccountInfo<'a>,
    to: &AccountInfo<'a>,
    authority: &AccountInfo<'a>,
    amount: u64,
    signer_seeds: &[&[u8]],
) -> ProgramResult {
    let mut data = vec![3u8]; // spl_token::Transfer
    data.extend_from_slice(&amount.to_le_bytes());
    let ix = Instruction {
        program_id: TOKEN_PROGRAM_ID,
        accounts: vec![
            AccountMeta::new(*from.key, false),
            AccountMeta::new(*to.key, false),
            AccountMeta::new_readonly(*authority.key, true),
        ],
        data,
    };
    let infos = [from.clone(), to.clone(), authority.clone(), token_program.clone()];
    if signer_seeds.is_empty() {
        invoke(&ix, &infos)
    } else {
        invoke_signed(&ix, &infos, &[signer_seeds])
    }
}

pub fn leaf(campaign_id: u64, recipient: &Pubkey, amount: u64) -> [u8; 32] {
    let inner = hashv(&[&campaign_id.to_le_bytes(), recipient.as_ref(), &amount.to_le_bytes()]);
    hashv(&[inner.as_ref()]).to_bytes()
}

fn verify(proof: &[[u8; 32]], root: &[u8; 32], mut node: [u8; 32]) -> bool {
    for p in proof {
        node = if node <= *p { hashv(&[&node, p]) } else { hashv(&[p, &node]) }.to_bytes();
    }
    node == *root
}

fn now() -> Result<i64, ProgramError> {
    Ok(Clock::get()?.unix_timestamp)
}

// ─────────────────────────── instructions ───────────────────────────

pub fn process_instruction(program_id: &Pubkey, accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    let mut r = Reader(data);
    let it = &mut accounts.iter();
    match r.u8()? {
        // 0 InitConfig { allocator, n: u8, mints: [Pubkey; n] }
        //   [admin (s,w), config (w), system]
        0 => {
            let allocator = r.key()?;
            let n = r.u8()? as usize;
            ensure!(n <= MAX_MINTS, InvalidParams);
            let mut mints = [Pubkey::default(); MAX_MINTS];
            for m in mints.iter_mut().take(n) {
                *m = r.key()?;
            }
            let admin = next_account_info(it)?;
            let config = next_account_info(it)?;
            let system = next_account_info(it)?;
            ensure!(admin.is_signer, Unauthorized);
            let (pda, bump) = Pubkey::find_program_address(&[b"config"], program_id);
            ensure!(config.key == &pda, BadAccount);
            create_pda(admin, config, system, program_id, CONFIG_LEN, &[b"config", &[bump]])?;
            Config { admin: *admin.key, allocator, campaign_count: 0, mints }.save(config);
            msg!("MUSO rewards: config initialised");
            Ok(())
        }
        // 1 SetTokenAllowed { mint, allowed: u8 }   [admin (s), config (w)]
        1 => {
            let (mint, allowed) = (r.key()?, r.u8()? != 0);
            let admin = next_account_info(it)?;
            let config_acc = next_account_info(it)?;
            let mut c = Config::load(program_id, config_acc)?;
            ensure!(admin.is_signer && admin.key == &c.admin, Unauthorized);
            if allowed {
                if !c.mints.contains(&mint) {
                    let slot = c.mints.iter_mut().find(|m| **m == Pubkey::default()).ok_or(ProgramError::from(RewardsError::InvalidParams))?;
                    *slot = mint;
                }
            } else {
                for m in c.mints.iter_mut().filter(|m| **m == mint) {
                    *m = Pubkey::default();
                }
            }
            c.save(config_acc);
            Ok(())
        }
        // 2 CreateCampaign { deposit, ends_at, claim_window, max_per_recipient, external_ref }
        //   [sponsor (s,w), config (w), campaign (w), vault (w), mint, sponsor_token (w), token_program, system]
        2 => {
            let (deposit, ends_at, claim_window, max_per_recipient, external_ref) =
                (r.u64()?, r.i64()?, r.i64()?, r.u64()?, r.b32()?);
            let sponsor = next_account_info(it)?;
            let config_acc = next_account_info(it)?;
            let campaign_acc = next_account_info(it)?;
            let vault = next_account_info(it)?;
            let mint = next_account_info(it)?;
            let sponsor_token = next_account_info(it)?;
            let token_program = next_account_info(it)?;
            let system = next_account_info(it)?;
            ensure!(sponsor.is_signer, Unauthorized);
            ensure!(token_program.key == &TOKEN_PROGRAM_ID && mint.owner == &TOKEN_PROGRAM_ID, BadAccount);
            let mut config = Config::load(program_id, config_acc)?;
            ensure!(config.allowed(mint.key), TokenNotAllowed);
            ensure!(deposit > 0 && ends_at > now()?, InvalidParams);
            ensure!((MIN_CLAIM_WINDOW..=MAX_CLAIM_WINDOW).contains(&claim_window), InvalidParams);
            ensure!(max_per_recipient > 0 && max_per_recipient <= deposit, InvalidParams);
            check_token_account(sponsor_token, mint.key, sponsor.key)?;

            let id = config.campaign_count + 1;
            let id_le = id.to_le_bytes();
            let (pda, bump) = Pubkey::find_program_address(&[b"campaign", &id_le], program_id);
            ensure!(campaign_acc.key == &pda, BadAccount);
            let (vault_pda, vault_bump) = Pubkey::find_program_address(&[b"vault", pda.as_ref()], program_id);
            ensure!(vault.key == &vault_pda, BadAccount);

            create_pda(sponsor, campaign_acc, system, program_id, CAMPAIGN_LEN, &[b"campaign", &id_le, &[bump]])?;
            create_pda(sponsor, vault, system, &TOKEN_PROGRAM_ID, TOKEN_ACCOUNT_LEN, &[b"vault", pda.as_ref(), &[vault_bump]])?;
            // spl_token::InitializeAccount3 { owner: campaign PDA }
            let mut init = vec![18u8];
            init.extend_from_slice(pda.as_ref());
            invoke(
                &Instruction {
                    program_id: TOKEN_PROGRAM_ID,
                    accounts: vec![AccountMeta::new(*vault.key, false), AccountMeta::new_readonly(*mint.key, false)],
                    data: init,
                },
                &[vault.clone(), mint.clone(), token_program.clone()],
            )?;
            token_transfer(token_program, sponsor_token, vault, sponsor, deposit, &[])?;

            config.campaign_count = id;
            config.save(config_acc);
            Campaign {
                id,
                sponsor: *sponsor.key,
                mint: *mint.key,
                bump,
                reclaimed: false,
                ends_at,
                claim_window,
                claim_deadline: 0,
                deposit,
                max_per_recipient,
                allocated_total: 0,
                claimed_total: 0,
                merkle_root: [0; 32],
                external_ref,
            }
            .save(campaign_acc);
            msg!("MUSO rewards: campaign {} funded with {}", id, deposit);
            Ok(())
        }
        // 3 PublishAllocations { merkle_root, allocated_total }   [allocator (s), config, campaign (w)]
        3 => {
            let (root, total) = (r.b32()?, r.u64()?);
            let allocator = next_account_info(it)?;
            let config = Config::load(program_id, next_account_info(it)?)?;
            let campaign_acc = next_account_info(it)?;
            let mut c = Campaign::load(program_id, campaign_acc)?;
            ensure!(allocator.is_signer && allocator.key == &config.allocator, Unauthorized);
            let t = now()?;
            ensure!(t >= c.ends_at, CampaignNotEnded);
            ensure!(c.merkle_root == [0; 32] && !c.reclaimed, AlreadyPublished);
            ensure!(root != [0; 32], InvalidParams);
            ensure!(total <= c.deposit, ExceedsDeposit);
            c.merkle_root = root;
            c.allocated_total = total;
            c.claim_deadline = t + c.claim_window;
            c.save(campaign_acc);
            msg!("MUSO rewards: campaign {} allocations published, total {}", c.id, total);
            Ok(())
        }
        // 4 Claim { amount, n: u8, proof: [[u8;32]; n] }
        //   [payer (s,w), campaign (w), vault (w), recipient, recipient_token (w), receipt (w), token_program, system]
        //   Anyone may relay; funds always go to the recipient's own token account.
        4 => {
            let amount = r.u64()?;
            let n = r.u8()? as usize;
            ensure!(n <= MAX_PROOF, InvalidParams);
            let mut proof = Vec::with_capacity(n);
            for _ in 0..n {
                proof.push(r.b32()?);
            }
            let payer = next_account_info(it)?;
            let campaign_acc = next_account_info(it)?;
            let vault = next_account_info(it)?;
            let recipient = next_account_info(it)?;
            let recipient_token = next_account_info(it)?;
            let receipt = next_account_info(it)?;
            let token_program = next_account_info(it)?;
            let system = next_account_info(it)?;
            ensure!(payer.is_signer, Unauthorized);
            ensure!(token_program.key == &TOKEN_PROGRAM_ID, BadAccount);
            let mut c = Campaign::load(program_id, campaign_acc)?;
            ensure!(c.merkle_root != [0; 32], NotPublished);
            ensure!(now()? <= c.claim_deadline && !c.reclaimed, ClaimWindowClosed);
            ensure!(amount <= c.max_per_recipient, ExceedsRecipientCap);
            ensure!(verify(&proof, &c.merkle_root, leaf(c.id, recipient.key, amount)), InvalidProof);
            let new_total = c.claimed_total.checked_add(amount).ok_or(ProgramError::ArithmeticOverflow)?;
            ensure!(new_total <= c.allocated_total, ExceedsDeposit);
            let (vault_pda, _) = Pubkey::find_program_address(&[b"vault", campaign_acc.key.as_ref()], program_id);
            ensure!(vault.key == &vault_pda, BadAccount);
            check_token_account(recipient_token, &c.mint, recipient.key)?;

            // The receipt PDA is the "hasClaimed" flag: creating it a second time fails.
            let (rpda, rbump) =
                Pubkey::find_program_address(&[b"claim", campaign_acc.key.as_ref(), recipient.key.as_ref()], program_id);
            ensure!(receipt.key == &rpda, BadAccount);
            create_pda(payer, receipt, system, program_id, 1 + 8,
                &[b"claim", campaign_acc.key.as_ref(), recipient.key.as_ref(), &[rbump]])?;
            {
                let mut d = receipt.data.borrow_mut();
                d[0] = RECEIPT_TAG;
                d[1..9].copy_from_slice(&amount.to_le_bytes());
            }

            c.claimed_total = new_total;
            c.save(campaign_acc);
            let id_le = c.id.to_le_bytes();
            token_transfer(token_program, vault, recipient_token, campaign_acc, amount, &[b"campaign", &id_le, &[c.bump]])?;
            msg!("MUSO rewards: {} claimed {} from campaign {}", recipient.key, amount, c.id);
            Ok(())
        }
        // 5 Reclaim   [sponsor (s), campaign (w), vault (w), sponsor_token (w), token_program]
        5 => {
            let sponsor = next_account_info(it)?;
            let campaign_acc = next_account_info(it)?;
            let vault = next_account_info(it)?;
            let sponsor_token = next_account_info(it)?;
            let token_program = next_account_info(it)?;
            ensure!(token_program.key == &TOKEN_PROGRAM_ID, BadAccount);
            let mut c = Campaign::load(program_id, campaign_acc)?;
            ensure!(sponsor.is_signer && sponsor.key == &c.sponsor, Unauthorized);
            ensure!(!c.reclaimed, NothingToReclaim);
            let t = now()?;
            if c.merkle_root == [0; 32] {
                ensure!(t >= c.ends_at + ALLOCATION_GRACE, ClaimWindowOpen);
            } else {
                ensure!(t > c.claim_deadline, ClaimWindowOpen);
            }
            let amount = c.deposit - c.claimed_total;
            ensure!(amount > 0, NothingToReclaim);
            let (vault_pda, _) = Pubkey::find_program_address(&[b"vault", campaign_acc.key.as_ref()], program_id);
            ensure!(vault.key == &vault_pda, BadAccount);
            check_token_account(sponsor_token, &c.mint, sponsor.key)?;
            c.reclaimed = true;
            c.save(campaign_acc);
            let id_le = c.id.to_le_bytes();
            token_transfer(token_program, vault, sponsor_token, campaign_acc, amount, &[b"campaign", &id_le, &[c.bump]])?;
            msg!("MUSO rewards: sponsor reclaimed {} from campaign {}", amount, c.id);
            Ok(())
        }
        _ => bail!(InvalidInstruction),
    }
}
