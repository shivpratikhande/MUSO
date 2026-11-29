-- AlterTable: ElevenLabs audio recap cached on the event
ALTER TABLE "events" ADD COLUMN     "recap_audio_key" TEXT,
ADD COLUMN     "recap_script" TEXT,
ADD COLUMN     "recap_generated_at" TIMESTAMP(3);
