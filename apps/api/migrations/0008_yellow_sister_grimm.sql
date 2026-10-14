CREATE TABLE `review_requests` (
	`id` text PRIMARY KEY NOT NULL,
	`change_id` text NOT NULL,
	`repo_name` text NOT NULL,
	`requested_by` text NOT NULL,
	`requested_from` text,
	`status` text DEFAULT 'pending' NOT NULL,
	`responded_by` text,
	`reason` text,
	`created_at` integer NOT NULL,
	`responded_at` integer
);
--> statement-breakpoint
CREATE INDEX `idx_review_requests_change` ON `review_requests` (`change_id`);--> statement-breakpoint
CREATE INDEX `idx_review_requests_repo` ON `review_requests` (`repo_name`,`status`);--> statement-breakpoint
CREATE INDEX `idx_review_requests_pending` ON `review_requests` (`status`,`requested_from`);