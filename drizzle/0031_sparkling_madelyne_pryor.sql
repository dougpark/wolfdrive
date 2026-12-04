ALTER TABLE `audio_profiles` ADD `vocal_score` real;--> statement-breakpoint
ALTER TABLE `audio_profiles` ADD `is_instrumental` integer;--> statement-breakpoint
ALTER TABLE `audio_profiles` ADD `vocal_model` text;--> statement-breakpoint
ALTER TABLE `audio_profiles` ADD `vocal_analyzed_at` text;--> statement-breakpoint
CREATE INDEX `audio_profiles_instrumental_idx` ON `audio_profiles` (`is_instrumental`);