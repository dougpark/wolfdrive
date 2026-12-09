ALTER TABLE `voice_recordings` ADD `workflow_status` text DEFAULT 'new' NOT NULL;--> statement-breakpoint
CREATE INDEX `voice_recordings_workflow_status_idx` ON `voice_recordings` (`workflow_status`);