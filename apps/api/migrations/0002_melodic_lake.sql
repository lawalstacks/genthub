CREATE TABLE `reviews` (
	`id` text PRIMARY KEY NOT NULL,
	`change_id` text NOT NULL,
	`tier` integer DEFAULT 0 NOT NULL,
	`verdict` text NOT NULL,
	`signals` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_reviews_change` ON `reviews` (`change_id`);--> statement-breakpoint
ALTER TABLE `changes` ADD `merged_commit` text;--> statement-breakpoint
ALTER TABLE `changes` ADD `merged_at` integer;