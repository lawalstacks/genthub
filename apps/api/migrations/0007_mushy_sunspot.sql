CREATE TABLE `settings` (
	`k` text PRIMARY KEY NOT NULL,
	`v` text NOT NULL,
	`created_by` text,
	`updated_at` integer NOT NULL
);
