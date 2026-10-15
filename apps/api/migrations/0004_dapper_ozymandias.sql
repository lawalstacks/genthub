CREATE TABLE `runs` (
	`id` text PRIMARY KEY NOT NULL,
	`task_id` text NOT NULL,
	`repo_name` text NOT NULL,
	`agent_id` text,
	`status` text DEFAULT 'queued' NOT NULL,
	`workflow_id` text,
	`change_id` text,
	`goal` text NOT NULL,
	`input` text,
	`result` text,
	`error` text,
	`created_by` text,
	`created_at` integer NOT NULL,
	`started_at` integer,
	`finished_at` integer
);
--> statement-breakpoint
CREATE INDEX `idx_runs_task` ON `runs` (`task_id`);--> statement-breakpoint
CREATE INDEX `idx_runs_status` ON `runs` (`status`);--> statement-breakpoint
CREATE INDEX `idx_runs_repo` ON `runs` (`repo_name`,`created_at`);