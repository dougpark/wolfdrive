CREATE TABLE `voice_recordings` (
	`id` text PRIMARY KEY NOT NULL,
	`slug` text NOT NULL,
	`filename` text NOT NULL,
	`size_bytes` integer DEFAULT 0 NOT NULL,
	`file_mtime_ms` integer DEFAULT 0 NOT NULL,
	`duration_sec` real,
	`status` text DEFAULT 'unprocessed' NOT NULL,
	`engine` text,
	`diarize_model` text,
	`markdown_rel_path` text,
	`segments_rel_path` text,
	`story_rel_path` text,
	`speakers_json` text,
	`speaker_map_json` text,
	`extracted_metadata_json` text,
	`genealogy_story_id` text,
	`error_message` text,
	`transcribed_at` text,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	FOREIGN KEY (`genealogy_story_id`) REFERENCES `genealogy_stories`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `voice_recordings_filename_idx` ON `voice_recordings` (`filename`);--> statement-breakpoint
CREATE UNIQUE INDEX `voice_recordings_slug_idx` ON `voice_recordings` (`slug`);--> statement-breakpoint
CREATE INDEX `voice_recordings_status_idx` ON `voice_recordings` (`status`);