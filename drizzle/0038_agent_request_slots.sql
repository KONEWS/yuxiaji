CREATE TABLE IF NOT EXISTS `agent_request_slots` (
	`created_at` integer NOT NULL,
	`request_id` text NOT NULL,
	`ip` text NOT NULL,
	`username` text NOT NULL,
	PRIMARY KEY(`created_at`, `request_id`)
) WITHOUT ROWID;
