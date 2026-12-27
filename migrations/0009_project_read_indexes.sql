CREATE INDEX IF NOT EXISTS "npi_events_program_time_idx" ON "npi_events" USING btree ("program_id","created_at","id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "npi_events_time_idx" ON "npi_events" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "npi_promise_program_time_idx" ON "npi_promise_history" USING btree ("program_id","changed_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "npi_tracking_program_idx" ON "npi_tracking_items" USING btree ("program_id","created_at","name");
--> statement-breakpoint
ANALYZE npi_events;
--> statement-breakpoint
ANALYZE npi_tracking_items;
--> statement-breakpoint
ANALYZE npi_promise_history;
