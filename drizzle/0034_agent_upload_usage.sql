ALTER TABLE `agent_operations` ADD `upload_confirmed_at` integer;--> statement-breakpoint
ALTER TABLE `agent_operations` ADD `upload_display_bytes` integer;--> statement-breakpoint
ALTER TABLE `agent_operations` ADD `upload_preview_bytes` integer;--> statement-breakpoint
CREATE INDEX `agent_operations_user_upload_idx` ON `agent_operations` (`user_key`,`upload_confirmed_at`) WHERE "agent_operations"."upload_confirmed_at" IS NOT NULL;