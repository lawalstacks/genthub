CREATE TABLE `cothink_sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`actor_key` text NOT NULL,
	`title` text DEFAULT '' NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_cothink_sessions_actor` ON `cothink_sessions` (`actor_key`,`updated_at`);