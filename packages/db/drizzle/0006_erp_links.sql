CREATE TABLE "erp_links" (
	"outlet_id" uuid PRIMARY KEY NOT NULL,
	"key" text NOT NULL,
	"sent_through" date NOT NULL,
	"waiting" boolean DEFAULT false NOT NULL,
	"last_sent_at" timestamp with time zone,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "erp_links" ADD CONSTRAINT "erp_links_outlet_id_outlets_id_fk" FOREIGN KEY ("outlet_id") REFERENCES "public"."outlets"("id") ON DELETE cascade ON UPDATE no action;