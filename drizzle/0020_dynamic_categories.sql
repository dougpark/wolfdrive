CREATE TABLE `categories` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`name` text NOT NULL,
	`slug` text NOT NULL,
	`icon` text DEFAULT 'folder' NOT NULL,
	`color` text,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `categories_user_slug_idx` ON `categories` (`user_id`,`slug`);--> statement-breakpoint
CREATE INDEX `categories_user_sort_idx` ON `categories` (`user_id`,`sort_order`,`name`);--> statement-breakpoint
CREATE TABLE `category_rules` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`category_id` text NOT NULL,
	`match_type` text NOT NULL,
	`pattern` text NOT NULL,
	`priority` integer DEFAULT 0 NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`category_id`) REFERENCES `categories`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `category_rules_user_match_pattern_idx` ON `category_rules` (`user_id`,`match_type`,`pattern`);--> statement-breakpoint
CREATE INDEX `category_rules_category_idx` ON `category_rules` (`category_id`);--> statement-breakpoint
CREATE INDEX `category_rules_user_priority_idx` ON `category_rules` (`user_id`,`priority`);--> statement-breakpoint
DROP TABLE `directory_tags`;--> statement-breakpoint
ALTER TABLE `media_directories` ADD `default_category_id` text REFERENCES categories(id);--> statement-breakpoint
CREATE INDEX `media_directories_default_category_idx` ON `media_directories` (`default_category_id`);--> statement-breakpoint
ALTER TABLE `media_files` ADD `category_id` text REFERENCES categories(id);--> statement-breakpoint
ALTER TABLE `media_files` ADD `category_source` text;--> statement-breakpoint
CREATE INDEX `media_files_user_cat_mtime_idx` ON `media_files` (`user_id`,`category_id`,`mtime_ms`);--> statement-breakpoint
CREATE INDEX `media_files_user_cat_filename_idx` ON `media_files` (`user_id`,`category_id`,`filename`);--> statement-breakpoint
CREATE INDEX `media_files_user_cat_size_idx` ON `media_files` (`user_id`,`category_id`,`size_bytes`);--> statement-breakpoint
ALTER TABLE `media_files` DROP COLUMN `custom_categories`;