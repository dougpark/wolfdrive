CREATE TABLE `bookmarks` (
	`id` text PRIMARY KEY NOT NULL,
	`title` text NOT NULL,
	`url` text NOT NULL,
	`description` text,
	`site_name` text,
	`favicon_url` text,
	`preview_image_url` text,
	`folder` text,
	`tags` text DEFAULT '[]' NOT NULL,
	`is_favorite` integer DEFAULT false NOT NULL,
	`is_archived` integer DEFAULT false NOT NULL,
	`source` text DEFAULT 'inbox' NOT NULL,
	`inbox_item_id` text,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE INDEX `bookmarks_url_idx` ON `bookmarks` (`url`);--> statement-breakpoint
CREATE INDEX `bookmarks_folder_idx` ON `bookmarks` (`folder`);--> statement-breakpoint
CREATE INDEX `bookmarks_archived_idx` ON `bookmarks` (`is_archived`);--> statement-breakpoint
CREATE INDEX `bookmarks_created_at_idx` ON `bookmarks` (`created_at`);--> statement-breakpoint
ALTER TABLE `inbox_items` ADD `filed_target` text;--> statement-breakpoint
ALTER TABLE `inbox_items` ADD `filed_category_id` text;--> statement-breakpoint
ALTER TABLE `inbox_items` ADD `filed_category_name` text;--> statement-breakpoint
ALTER TABLE `inbox_items` ADD `filed_media_file_id` text;--> statement-breakpoint
ALTER TABLE `inbox_items` ADD `filed_bookmark_id` text;--> statement-breakpoint
ALTER TABLE `inbox_items` ADD `filed_at` text;