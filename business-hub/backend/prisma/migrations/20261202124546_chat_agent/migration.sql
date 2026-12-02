-- CreateTable
CREATE TABLE "ChatLink" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "senderId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "ChatLink_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ChatLinkCode" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),

    CONSTRAINT "ChatLinkCode_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ChatSeenMessage" (
    "id" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ChatSeenMessage_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ChatLink_tenantId_userId_idx" ON "ChatLink"("tenantId", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "ChatLink_channel_senderId_key" ON "ChatLink"("channel", "senderId");

-- CreateIndex
CREATE UNIQUE INDEX "ChatLinkCode_codeHash_key" ON "ChatLinkCode"("codeHash");

-- CreateIndex
CREATE INDEX "ChatLinkCode_tenantId_userId_idx" ON "ChatLinkCode"("tenantId", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "ChatSeenMessage_channel_messageId_key" ON "ChatSeenMessage"("channel", "messageId");
