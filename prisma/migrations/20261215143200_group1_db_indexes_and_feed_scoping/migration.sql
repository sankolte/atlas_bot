-- AlterTable
ALTER TABLE "NewsItem" ADD COLUMN     "feedUrl" TEXT;

-- CreateIndex
CREATE INDEX "Message_userId_createdAt_idx" ON "Message"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "NewsItem_publishedAt_idx" ON "NewsItem"("publishedAt");

-- CreateIndex
CREATE INDEX "NewsItem_feedUrl_publishedAt_idx" ON "NewsItem"("feedUrl", "publishedAt");

-- CreateIndex
CREATE INDEX "Preference_onboardingComplete_briefingTime_idx" ON "Preference"("onboardingComplete", "briefingTime");
