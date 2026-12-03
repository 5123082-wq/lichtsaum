ALTER TABLE "leads" ADD COLUMN "manager_email_state" text DEFAULT 'pending' NOT NULL;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN "customer_email_state" text DEFAULT 'pending' NOT NULL;