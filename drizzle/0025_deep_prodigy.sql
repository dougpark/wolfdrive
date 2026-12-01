CREATE TABLE `audio_profiles` (
	`file_id` text PRIMARY KEY NOT NULL,
	`genres` text,
	`mb_artist_id` text,
	`mb_release_id` text,
	`has_embedded_art` integer,
	`has_folder_art` integer,
	`replay_gain_track_db` real,
	`replay_gain_album_db` real,
	`replay_gain_track_peak` real,
	`mood_summary` text,
	`embedding` blob,
	`embedding_dim` integer,
	`llm_model` text,
	`embedding_model` text,
	`bpm` real,
	`energy` real,
	`brightness` real,
	`danceability` real,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP,
	FOREIGN KEY (`file_id`) REFERENCES `media_files`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `audio_profiles_mb_artist_idx` ON `audio_profiles` (`mb_artist_id`);--> statement-breakpoint
CREATE INDEX `audio_profiles_art_idx` ON `audio_profiles` (`has_embedded_art`,`has_folder_art`);