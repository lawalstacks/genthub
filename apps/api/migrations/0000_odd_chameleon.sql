CREATE TABLE `agents` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`trust_tier` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_agents_trust` ON `agents` (`trust_tier`);--> statement-breakpoint
CREATE TABLE `changes` (
	`id` text PRIMARY KEY NOT NULL,
	`task_id` text NOT NULL,
	`agent_id` text NOT NULL,
	`repo_name` text NOT NULL,
	`branch` text NOT NULL,
	`intent` text NOT NULL,
	`scope` text NOT NULL,
	`status` text DEFAULT 'declared' NOT NULL,
	`head_commit` text,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_changes_task` ON `changes` (`task_id`);--> statement-breakpoint
CREATE INDEX `idx_changes_agent` ON `changes` (`agent_id`);--> statement-breakpoint
CREATE INDEX `idx_changes_status` ON `changes` (`status`);--> statement-breakpoint
CREATE TABLE `tasks` (
	`id` text PRIMARY KEY NOT NULL,
	`goal` text NOT NULL,
	`baseline_repo` text,
	`baseline_commit` text,
	`status` text DEFAULT 'pending' NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_tasks_status` ON `tasks` (`status`);