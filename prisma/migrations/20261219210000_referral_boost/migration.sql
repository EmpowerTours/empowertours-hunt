-- AlterTable
ALTER TABLE "Player" ADD COLUMN "referralCode" TEXT,
ADD COLUMN "signupIpHash" TEXT;

-- CreateTable
CREATE TABLE "Referral" (
    "id" TEXT NOT NULL,
    "referrerId" TEXT NOT NULL,
    "referredPlayerId" TEXT NOT NULL,
    "signupIpHash" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedAt" TIMESTAMP(3),
    "qualifiedAt" TIMESTAMP(3),
    "boostExpiresAt" TIMESTAMP(3),
    "blockedReason" TEXT,

    CONSTRAINT "Referral_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Player_referralCode_key" ON "Player"("referralCode");

-- CreateIndex
CREATE UNIQUE INDEX "Referral_referredPlayerId_key" ON "Referral"("referredPlayerId");

-- CreateIndex
CREATE INDEX "Referral_referrerId_boostExpiresAt_idx" ON "Referral"("referrerId", "boostExpiresAt");

-- AddForeignKey
ALTER TABLE "Referral" ADD CONSTRAINT "Referral_referrerId_fkey" FOREIGN KEY ("referrerId") REFERENCES "Player"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Referral" ADD CONSTRAINT "Referral_referredPlayerId_fkey" FOREIGN KEY ("referredPlayerId") REFERENCES "Player"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
