-- Public names on Cota boards (Chip Board). Same table Cota Práctica's branch defines in
-- 20261102200000_cotas_game; when Práctica merges, that migration must stop creating it.

-- CreateTable
CREATE TABLE "CotasProfile" (
    "playerId" TEXT NOT NULL,
    "alias" TEXT NOT NULL,
    "aliasKey" TEXT NOT NULL,
    "listed" BOOLEAN NOT NULL DEFAULT false,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CotasProfile_pkey" PRIMARY KEY ("playerId")
);

-- CreateIndex
CREATE UNIQUE INDEX "CotasProfile_aliasKey_key" ON "CotasProfile"("aliasKey");

-- AddForeignKey
ALTER TABLE "CotasProfile" ADD CONSTRAINT "CotasProfile_playerId_fkey" FOREIGN KEY ("playerId") REFERENCES "Player"("id") ON DELETE CASCADE ON UPDATE CASCADE;
