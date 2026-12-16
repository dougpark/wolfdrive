CREATE TABLE `inbox_items` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text DEFAULT 'bookmark' NOT NULL,
	`title` text,
	`url` text,
	`content` text,
	`site_name` text,
	`favicon_url` text,
	`preview_image_url` text,
	`stored_filename` text,
	`original_filename` text,
	`mime_type` text,
	`size_bytes` integer,
	`tags` text DEFAULT '[]' NOT NULL,
	`source` text DEFAULT 'ios-shortcut' NOT NULL,
	`is_pinned` integer DEFAULT false NOT NULL,
	`is_archived` integer DEFAULT false NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE INDEX `inbox_items_kind_idx` ON `inbox_items` (`kind`);--> statement-breakpoint
CREATE INDEX `inbox_items_archived_idx` ON `inbox_items` (`is_archived`);--> statement-breakpoint
CREATE INDEX `inbox_items_created_at_idx` ON `inbox_items` (`created_at`);