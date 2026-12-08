CREATE TABLE `genealogy_attachments` (
	`id` text PRIMARY KEY NOT NULL,
	`story_id` text,
	`person_id` text,
	`original_filename` text NOT NULL,
	`stored_filename` text NOT NULL,
	`mime_type` text NOT NULL,
	`size_bytes` integer NOT NULL,
	`kind` text DEFAULT 'other' NOT NULL,
	`caption` text,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	FOREIGN KEY (`story_id`) REFERENCES `genealogy_stories`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`person_id`) REFERENCES `genealogy_people`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `genealogy_attachments_story_idx` ON `genealogy_attachments` (`story_id`);--> statement-breakpoint
CREATE INDEX `genealogy_attachments_person_idx` ON `genealogy_attachments` (`person_id`);--> statement-breakpoint
CREATE TABLE `genealogy_events` (
	`id` text PRIMARY KEY NOT NULL,
	`person_id` text,
	`union_id` text,
	`event_type` text DEFAULT 'other' NOT NULL,
	`title` text NOT NULL,
	`event_date` text,
	`event_date_precision` text DEFAULT 'unknown' NOT NULL,
	`event_year` integer,
	`location` text,
	`notes` text,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	FOREIGN KEY (`person_id`) REFERENCES `genealogy_people`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`union_id`) REFERENCES `genealogy_unions`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `genealogy_events_person_idx` ON `genealogy_events` (`person_id`);--> statement-breakpoint
CREATE INDEX `genealogy_events_union_idx` ON `genealogy_events` (`union_id`);--> statement-breakpoint
CREATE INDEX `genealogy_events_year_idx` ON `genealogy_events` (`event_year`);--> statement-breakpoint
CREATE TABLE `genealogy_parent_child` (
	`id` text PRIMARY KEY NOT NULL,
	`parent_id` text NOT NULL,
	`child_id` text NOT NULL,
	`union_id` text,
	`relationship_type` text DEFAULT 'biological' NOT NULL,
	`notes` text,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	FOREIGN KEY (`parent_id`) REFERENCES `genealogy_people`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`child_id`) REFERENCES `genealogy_people`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`union_id`) REFERENCES `genealogy_unions`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `genealogy_parent_child_pair_idx` ON `genealogy_parent_child` (`parent_id`,`child_id`);--> statement-breakpoint
CREATE INDEX `genealogy_parent_child_parent_idx` ON `genealogy_parent_child` (`parent_id`);--> statement-breakpoint
CREATE INDEX `genealogy_parent_child_child_idx` ON `genealogy_parent_child` (`child_id`);--> statement-breakpoint
CREATE TABLE `genealogy_people` (
	`id` text PRIMARY KEY NOT NULL,
	`external_key` text,
	`display_name` text NOT NULL,
	`given_name` text,
	`middle_name` text,
	`surname` text,
	`maiden_name` text,
	`nickname` text,
	`birth_date` text,
	`birth_date_precision` text DEFAULT 'unknown' NOT NULL,
	`birth_year` integer,
	`death_date` text,
	`death_date_precision` text DEFAULT 'unknown' NOT NULL,
	`death_year` integer,
	`living_status` text DEFAULT 'unknown' NOT NULL,
	`primary_location` text,
	`notes` text,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `genealogy_people_external_key_idx` ON `genealogy_people` (`external_key`);--> statement-breakpoint
CREATE INDEX `genealogy_people_surname_idx` ON `genealogy_people` (`surname`);--> statement-breakpoint
CREATE INDEX `genealogy_people_birth_year_idx` ON `genealogy_people` (`birth_year`);--> statement-breakpoint
CREATE TABLE `genealogy_stories` (
	`id` text PRIMARY KEY NOT NULL,
	`slug` text NOT NULL,
	`title` text NOT NULL,
	`body_md` text DEFAULT '' NOT NULL,
	`event_date` text,
	`event_date_precision` text DEFAULT 'unknown' NOT NULL,
	`event_year` integer,
	`is_draft` integer DEFAULT true NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `genealogy_stories_slug_idx` ON `genealogy_stories` (`slug`);--> statement-breakpoint
CREATE INDEX `genealogy_stories_year_idx` ON `genealogy_stories` (`event_year`);--> statement-breakpoint
CREATE TABLE `genealogy_story_people` (
	`story_id` text NOT NULL,
	`person_id` text NOT NULL,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	FOREIGN KEY (`story_id`) REFERENCES `genealogy_stories`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`person_id`) REFERENCES `genealogy_people`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `genealogy_story_people_pair_idx` ON `genealogy_story_people` (`story_id`,`person_id`);--> statement-breakpoint
CREATE INDEX `genealogy_story_people_person_idx` ON `genealogy_story_people` (`person_id`);--> statement-breakpoint
CREATE TABLE `genealogy_unions` (
	`id` text PRIMARY KEY NOT NULL,
	`external_key` text,
	`partner_a_id` text NOT NULL,
	`partner_b_id` text NOT NULL,
	`union_type` text DEFAULT 'marriage' NOT NULL,
	`status` text DEFAULT 'unknown' NOT NULL,
	`start_date` text,
	`start_date_precision` text DEFAULT 'unknown' NOT NULL,
	`start_year` integer,
	`end_date` text,
	`end_date_precision` text DEFAULT 'unknown' NOT NULL,
	`end_year` integer,
	`location` text,
	`notes` text,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	FOREIGN KEY (`partner_a_id`) REFERENCES `genealogy_people`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`partner_b_id`) REFERENCES `genealogy_people`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `genealogy_unions_external_key_idx` ON `genealogy_unions` (`external_key`);--> statement-breakpoint
CREATE INDEX `genealogy_unions_partner_a_idx` ON `genealogy_unions` (`partner_a_id`);--> statement-breakpoint
CREATE INDEX `genealogy_unions_partner_b_idx` ON `genealogy_unions` (`partner_b_id`);