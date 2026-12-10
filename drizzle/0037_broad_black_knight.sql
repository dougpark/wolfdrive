ALTER TABLE `categories` ADD `parent_id` text REFERENCES categories(id);--> statement-breakpoint
CREATE INDEX `categories_user_parent_idx` ON `categories` (`user_id`,`parent_id`);