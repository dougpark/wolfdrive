CREATE TABLE `subsonic_accounts` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`username` text NOT NULL,
	`password` text NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`is_admin` integer DEFAULT false NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `subsonic_accounts_username_idx` ON `subsonic_accounts` (`username`);--> statement-breakpoint
CREATE INDEX `subsonic_accounts_user_id_idx` ON `subsonic_accounts` (`user_id`);--> statement-breakpoint
ALTER TABLE `playlists` ADD `is_public` integer DEFAULT false NOT NULL;