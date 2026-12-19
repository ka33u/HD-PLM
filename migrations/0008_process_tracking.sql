CREATE TABLE "npi_process_records" (
	"id" uuid PRIMARY KEY NOT NULL,
	"program_id" uuid NOT NULL,
	"kind" varchar(30) NOT NULL,
	"title" varchar(200) NOT NULL,
	"part" varchar(300) DEFAULT '' NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"owner_id" uuid NOT NULL,
	"due_date" date NOT NULL,
	"tooling_id" uuid,
	"status" varchar(30) DEFAULT 'planned' NOT NULL,
	"latest_note" text DEFAULT '' NOT NULL,
	"follow_date" date,
	"completed_date" date,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by" uuid NOT NULL,
	"updated_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "npi_attachments" ADD COLUMN "process_record_id" uuid;--> statement-breakpoint
ALTER TABLE "npi_process_records" ADD CONSTRAINT "npi_process_records_program_id_npi_projects_program_id_fk" FOREIGN KEY ("program_id") REFERENCES "public"."npi_projects"("program_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "npi_process_records" ADD CONSTRAINT "npi_process_records_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "npi_process_records" ADD CONSTRAINT "npi_process_records_tooling_id_npi_tracking_items_id_fk" FOREIGN KEY ("tooling_id") REFERENCES "public"."npi_tracking_items"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "npi_process_records" ADD CONSTRAINT "npi_process_records_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "npi_process_records" ADD CONSTRAINT "npi_process_records_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "npi_process_project" ON "npi_process_records" USING btree ("program_id","status","due_date");--> statement-breakpoint
CREATE UNIQUE INDEX "npi_process_tool" ON "npi_process_records" USING btree ("tooling_id") WHERE "npi_process_records"."kind" = 'tooling' and "npi_process_records"."status" <> 'voided';--> statement-breakpoint
ALTER TABLE "npi_attachments" ADD CONSTRAINT "npi_attachments_process_record_id_npi_process_records_id_fk" FOREIGN KEY ("process_record_id") REFERENCES "public"."npi_process_records"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
INSERT INTO npi_departments (name,role)
SELECT CASE WHEN EXISTS(SELECT 1 FROM npi_departments WHERE name='工艺部') THEN '工艺部（工艺岗位）' ELSE '工艺部' END, 'process'
WHERE NOT EXISTS (SELECT 1 FROM npi_departments WHERE role='process')
ON CONFLICT (name) DO NOTHING;
