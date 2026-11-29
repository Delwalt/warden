CREATE TABLE `agent_app_grants` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`agent_id` integer NOT NULL,
	`app_id` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `agent_app_grants_agent_id_idx` ON `agent_app_grants` (`agent_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `agent_app_grants_agent_app_unique` ON `agent_app_grants` (`agent_id`,`app_id`);--> statement-breakpoint
CREATE TABLE `agents` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`api_key_hash` text NOT NULL,
	`name` text NOT NULL,
	`created_at` integer NOT NULL,
	`key_hint` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `agents_api_key_hash_unique` ON `agents` (`api_key_hash`);--> statement-breakpoint
CREATE TABLE `app_seeds` (
	`app_id` text PRIMARY KEY NOT NULL,
	`seeded_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `approvals` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`agent_id` integer NOT NULL,
	`status` text NOT NULL,
	`request_details` text NOT NULL,
	`created_at` integer NOT NULL,
	`resolved_at` integer,
	`denial_reason` text,
	`result` text,
	`consumed_at` integer,
	`collected_at` integer,
	FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `approvals_agent_id_idx` ON `approvals` (`agent_id`);--> statement-breakpoint
CREATE TABLE `approver_devices` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`endpoint` text NOT NULL,
	`p256dh` text NOT NULL,
	`auth` text NOT NULL,
	`created_at` integer NOT NULL,
	`revoked` integer DEFAULT false NOT NULL,
	`revoked_at` integer,
	`revoked_reason` text,
	`last_accepted_at` integer,
	`last_failure_at` integer,
	`kind` text,
	`platform` text,
	`model` text
);
--> statement-breakpoint
CREATE INDEX `approver_devices_revoked_idx` ON `approver_devices` (`revoked`);--> statement-breakpoint
CREATE UNIQUE INDEX `approver_devices_endpoint_unique` ON `approver_devices` (`endpoint`);--> statement-breakpoint
CREATE TABLE `audit_logs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`agent_id` integer NOT NULL,
	`tool` text NOT NULL,
	`params_redacted` text NOT NULL,
	`outcome` text NOT NULL,
	`policy_context` text NOT NULL,
	`timestamp` integer NOT NULL,
	FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `audit_logs_agent_id_idx` ON `audit_logs` (`agent_id`);--> statement-breakpoint
CREATE TABLE `connections` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`slug` text NOT NULL,
	`app_id` text NOT NULL,
	`name` text NOT NULL,
	`config` text DEFAULT '{}' NOT NULL,
	`created_at` integer NOT NULL,
	`account` text,
	`account_key` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `connections_slug_unique` ON `connections` (`slug`);--> statement-breakpoint
CREATE INDEX `connections_app_id_idx` ON `connections` (`app_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `connections_app_account_unique` ON `connections` (`app_id`,`account_key`) WHERE account_key is not null;--> statement-breakpoint
CREATE TABLE `integrations` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`type` text NOT NULL,
	`encrypted_credentials` text NOT NULL,
	`status` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `integrations_type_unique` ON `integrations` (`type`);--> statement-breakpoint
CREATE TABLE `policies` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`agent_id` integer NOT NULL,
	`tool_pattern` text NOT NULL,
	`connection` text,
	`decision_type` text NOT NULL,
	`parameters` text NOT NULL,
	FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `policies_agent_id_idx` ON `policies` (`agent_id`);--> statement-breakpoint
CREATE TABLE `rate_limit_counters` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`agent_id` integer NOT NULL,
	`tool` text NOT NULL,
	`date` text NOT NULL,
	`count` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `rate_limit_counters_agent_id_idx` ON `rate_limit_counters` (`agent_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `rate_limit_counters_agent_tool_date_unique` ON `rate_limit_counters` (`agent_id`,`tool`,`date`);