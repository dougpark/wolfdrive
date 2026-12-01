CREATE TABLE `artist_mb_sync` (
	`mb_artist_id` text PRIMARY KEY NOT NULL,
	`artist_name` text,
	`relation_count` integer DEFAULT 0 NOT NULL,
	`genres` text,
	`synced_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `artist_relations` (
	`id` text PRIMARY KEY NOT NULL,
	`source_mbid` text NOT NULL,
	`target_mbid` text NOT NULL,
	`target_name` text,
	`relation_type` text NOT NULL,
	`weight` real NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP
);
--> statement-breakpoint
CREATE UNIQUE INDEX `artist_relations_edge_idx` ON `artist_relations` (`source_mbid`,`target_mbid`,`relation_type`);--> statement-breakpoint
CREATE INDEX `artist_relations_source_idx` ON `artist_relations` (`source_mbid`);--> statement-breakpoint
CREATE INDEX `artist_relations_target_idx` ON `artist_relations` (`target_mbid`);