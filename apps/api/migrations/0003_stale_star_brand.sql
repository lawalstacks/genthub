CREATE TABLE `activity` (
	`id` text PRIMARY KEY NOT NULL,
	`repo_name` text,
	`change_id` text,
	`agent_id` text,
	`kind` text DEFAULT 'change' NOT NULL,
	`type` text NOT NULL,
	`message` text,
	`detail` text,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_activity_change` ON `activity` (`change_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `idx_activity_repo` ON `activity` (`repo_name`,`created_at`);--> statement-breakpoint
ALTER TABLE `agents` ADD `token_hash` text;--> statement-breakpoint
ALTER TABLE `agents` ADD `token_prefix` text;--> statement-breakpoint
ALTER TABLE `agents` ADD `token_created_at` integer;--> statement-breakpoint
CREATE UNIQUE INDEX `agents_token_prefix_unique` ON `agents` (`token_prefix`);--> statement-breakpoint
ALTER TABLE `tasks` ADD `assignee_agent_id` text;