CREATE TABLE `cd_scan_photos` (
	`id` text PRIMARY KEY NOT NULL,
	`scan_id` text NOT NULL,
	`linked_album_id` text,
	`view_type` text DEFAULT 'unknown' NOT NULL,
	`original_filename` text NOT NULL,
	`stored_filename` text NOT NULL,
	`mime_type` text NOT NULL,
	`size_bytes` integer NOT NULL,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	FOREIGN KEY (`scan_id`) REFERENCES `cd_scans`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `cd_scan_photos_scan_idx` ON `cd_scan_photos` (`scan_id`);--> statement-breakpoint
CREATE INDEX `cd_scan_photos_linked_album_idx` ON `cd_scan_photos` (`linked_album_id`);--> statement-breakpoint
CREATE TABLE `cd_scans` (
	`id` text PRIMARY KEY NOT NULL,
	`artist` text,
	`album_title` text,
	`year` text,
	`label` text,
	`catalog_number` text,
	`barcode` text,
	`model_used` text,
	`verdict` text DEFAULT 'unknown' NOT NULL,
	`verdict_reason` text,
	`total_tracks` integer DEFAULT 0 NOT NULL,
	`owned_on_album_count` integer DEFAULT 0 NOT NULL,
	`owned_by_artist_count` integer DEFAULT 0 NOT NULL,
	`owned_other_artist_count` integer DEFAULT 0 NOT NULL,
	`missing_count` integer DEFAULT 0 NOT NULL,
	`linked_album_id` text,
	`linked_album_name` text,
	`linked_album_artist` text,
	`mb_release_id` text,
	`tracklist_source` text DEFAULT 'photo' NOT NULL,
	`extraction_json` text,
	`tracks_json` text,
	`notes` text,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE INDEX `cd_scans_linked_album_idx` ON `cd_scans` (`linked_album_id`);--> statement-breakpoint
CREATE INDEX `cd_scans_created_at_idx` ON `cd_scans` (`created_at`);