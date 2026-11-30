CREATE TABLE `play_history` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`file_id` text NOT NULL,
	`played_at` text NOT NULL,
	`source` text DEFAULT 'web' NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`file_id`) REFERENCES `media_files`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `play_history_user_played_idx` ON `play_history` (`user_id`,`played_at`);--> statement-breakpoint
CREATE INDEX `play_history_file_idx` ON `play_history` (`file_id`);--> statement-breakpoint
ALTER TABLE `media_files` ADD `play_count` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `media_files` ADD `last_played_at` text;--> statement-breakpoint
CREATE INDEX `media_files_user_play_count_idx` ON `media_files` (`user_id`,`play_count`);--> statement-breakpoint
CREATE INDEX `media_files_user_last_played_idx` ON `media_files` (`user_id`,`last_played_at`);