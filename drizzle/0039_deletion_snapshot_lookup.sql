CREATE INDEX IF NOT EXISTS `agent_operations_snapshot_idx` ON `agent_operations` (`user_key`,`id`) WHERE "agent_operations"."deletion_snapshot" IS NOT NULL;
