CREATE TABLE `album_completions` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`album_id` text NOT NULL,
	`artist` text NOT NULL,
	`album` text NOT NULL,
	`status` text NOT NULL,
	`match_confidence` real,
	`match_method` text,
	`mb_release_id` text,
	`mb_release_group_id` text,
	`edition_title` text,
	`edition_country` text,
	`edition_date` text,
	`edition_format` text,
	`edition_disambiguation` text,
	`canonical_tracks` text,
	`manual_owned_keys` text,
	`candidate_releases` text,
	`is_dismissed` integer DEFAULT false NOT NULL,
	`error_message` text,
	`checked_at` text NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `album_completions_user_album_idx` ON `album_completions` (`user_id`,`album_id`);--> statement-breakpoint
CREATE INDEX `album_completions_user_status_idx` ON `album_completions` (`user_id`,`status`);