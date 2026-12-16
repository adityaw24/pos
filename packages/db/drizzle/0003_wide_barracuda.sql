ALTER TYPE "public"."payment_method" ADD VALUE 'bank_transfer';--> statement-breakpoint
ALTER TYPE "public"."payment_method" ADD VALUE 'manual_transfer';--> statement-breakpoint
ALTER TABLE "outlets" ADD COLUMN "bank_name" text;--> statement-breakpoint
ALTER TABLE "outlets" ADD COLUMN "bank_account_number" text;--> statement-breakpoint
ALTER TABLE "outlets" ADD COLUMN "bank_account_holder" text;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "proof_key" text;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "expires_at" timestamp with time zone;