CREATE TABLE `artwork_lookup_log` (
	`id` text PRIMARY KEY NOT NULL,
	`entity_type` text NOT NULL,
	`entity_id` text NOT NULL,
	`display_name` text NOT NULL,
	`status` text NOT NULL,
	`source` text,
	`error_message` text,
	`attempted_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `artwork_lookup_status_idx` ON `artwork_lookup_log` (`entity_type`,`status`);