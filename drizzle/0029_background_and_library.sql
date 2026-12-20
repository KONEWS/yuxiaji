DROP INDEX `user_subjects_user_key_idx`;--> statement-breakpoint
CREATE INDEX `user_subjects_user_updated_idx` ON `user_subjects` (`user_key`,`updated_at`);--> statement-breakpoint
ALTER TABLE `user_state` ADD `background_transform_json` text DEFAULT '{}' NOT NULL;