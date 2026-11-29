-- AlterEnum
ALTER TYPE "AuthCodePurpose" ADD VALUE 'SOLANA_WALLET_LINK';

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "solana_payout_address" TEXT,
ADD COLUMN     "solana_payout_verified_at" TIMESTAMP(3);

-- CreateIndex
CREATE UNIQUE INDEX "users_solana_payout_address_key" ON "users"("solana_payout_address");
