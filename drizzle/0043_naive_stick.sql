CREATE TABLE `homepage_links` (
	`id` text PRIMARY KEY NOT NULL,
	`title` text NOT NULL,
	`url` text NOT NULL,
	`description` text,
	`category` text DEFAULT 'Homelab' NOT NULL,
	`icon` text DEFAULT 'link' NOT NULL,
	`open_in_new_tab` integer DEFAULT true NOT NULL,
	`is_visible` integer DEFAULT true NOT NULL,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE INDEX `homepage_links_sort_order_idx` ON `homepage_links` (`sort_order`);