CREATE TABLE `artwork_blobs` (
	`hash` text PRIMARY KEY NOT NULL,
	`mime_type` text NOT NULL,
	`ext` text NOT NULL,
	`width` integer,
	`height` integer,
	`byte_size` integer NOT NULL,
	`source` text NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP
);
--> statement-breakpoint
CREATE TABLE `entity_artwork` (
	`id` text PRIMARY KEY NOT NULL,
	`entity_type` text NOT NULL,
	`entity_id` text NOT NULL,
	`role` text DEFAULT 'cover' NOT NULL,
	`blob_hash` text NOT NULL,
	`source` text NOT NULL,
	`is_locked` integer DEFAULT false NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP,
	FOREIGN KEY (`blob_hash`) REFERENCES `artwork_blobs`(`hash`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `entity_artwork_entity_role_idx` ON `entity_artwork` (`entity_type`,`entity_id`,`role`);--> statement-breakpoint
CREATE INDEX `entity_artwork_blob_idx` ON `entity_artwork` (`blob_hash`);--> statement-breakpoint
CREATE INDEX `entity_artwork_type_idx` ON `entity_artwork` (`entity_type`);