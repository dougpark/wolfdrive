CREATE TABLE `share_items` (
	`id` text PRIMARY KEY NOT NULL,
	`session_id` text NOT NULL,
	`kind` text NOT NULL,
	`content` text,
	`original_filename` text,
	`stored_filename` text,
	`mime_type` text,
	`size_bytes` integer,
	`sender_label` text,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	FOREIGN KEY (`session_id`) REFERENCES `share_sessions`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `share_items_session_created_idx` ON `share_items` (`session_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `share_sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`slug` text NOT NULL,
	`name` text NOT NULL,
	`is_default` integer DEFAULT false NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `share_sessions_slug_idx` ON `share_sessions` (`slug`);--> statement-breakpoint
CREATE INDEX `share_sessions_updated_at_idx` ON `share_sessions` (`updated_at`);