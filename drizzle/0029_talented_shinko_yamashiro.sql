CREATE TABLE `artwork_ai_meta` (
	`blob_hash` text PRIMARY KEY NOT NULL,
	`album_id` text NOT NULL,
	`artist` text NOT NULL,
	`album` text NOT NULL,
	`prompt` text NOT NULL,
	`style` text,
	`llm_model` text,
	`image_model` text,
	`seed` integer,
	`created_at` text DEFAULT CURRENT_TIMESTAMP,
	FOREIGN KEY (`blob_hash`) REFERENCES `artwork_blobs`(`hash`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `artwork_ai_meta_album_idx` ON `artwork_ai_meta` (`album_id`);--> statement-breakpoint
CREATE INDEX `artwork_ai_meta_artist_idx` ON `artwork_ai_meta` (`artist`);