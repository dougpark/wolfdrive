CREATE TABLE `track_lyrics` (
	`file_id` text PRIMARY KEY NOT NULL,
	`status` text NOT NULL,
	`source` text,
	`plain_lyrics` text,
	`synced_lyrics` text,
	`lrclib_id` integer,
	`error_message` text,
	`fetched_at` text NOT NULL,
	FOREIGN KEY (`file_id`) REFERENCES `media_files`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `track_lyrics_status_idx` ON `track_lyrics` (`status`);