ALTER TABLE `media_files` ADD `audio_title` text;--> statement-breakpoint
ALTER TABLE `media_files` ADD `audio_artist` text;--> statement-breakpoint
ALTER TABLE `media_files` ADD `audio_album_artist` text;--> statement-breakpoint
ALTER TABLE `media_files` ADD `audio_album` text;--> statement-breakpoint
ALTER TABLE `media_files` ADD `audio_track_number` integer;--> statement-breakpoint
ALTER TABLE `media_files` ADD `audio_disc_number` integer;--> statement-breakpoint
ALTER TABLE `media_files` ADD `audio_year` integer;--> statement-breakpoint
ALTER TABLE `media_files` ADD `audio_duration_sec` real;--> statement-breakpoint
CREATE INDEX `media_files_user_audio_album_idx` ON `media_files` (`user_id`,`audio_album`);--> statement-breakpoint
CREATE INDEX `media_files_user_audio_artist_idx` ON `media_files` (`user_id`,`audio_artist`);--> statement-breakpoint
CREATE INDEX `media_files_user_audio_album_artist_idx` ON `media_files` (`user_id`,`audio_album_artist`);