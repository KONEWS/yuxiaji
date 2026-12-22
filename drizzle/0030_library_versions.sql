CREATE TABLE `library_versions` (
	`id` integer PRIMARY KEY NOT NULL,
	`media` text NOT NULL,
	`devices` text NOT NULL,
	`preferences` text NOT NULL,
	`airing` text NOT NULL
);
--> statement-breakpoint
INSERT INTO library_versions VALUES (1, hex(randomblob(16)), hex(randomblob(16)), hex(randomblob(16)), hex(randomblob(16)));
--> statement-breakpoint
CREATE TRIGGER library_version_user_subjects_insert AFTER INSERT ON user_subjects
BEGIN
  UPDATE library_versions SET media = hex(randomblob(16)),
    airing = CASE WHEN NEW.type = 'anime' THEN hex(randomblob(16)) ELSE airing END WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER library_version_user_subjects_update AFTER UPDATE ON user_subjects
BEGIN
  UPDATE library_versions SET media = hex(randomblob(16)),
    airing = CASE WHEN OLD.type = 'anime' OR NEW.type = 'anime' THEN hex(randomblob(16)) ELSE airing END WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER library_version_user_subjects_delete AFTER DELETE ON user_subjects
BEGIN
  UPDATE library_versions SET media = hex(randomblob(16)),
    airing = CASE WHEN OLD.type = 'anime' THEN hex(randomblob(16)) ELSE airing END WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER library_version_user_subject_images_insert AFTER INSERT ON user_subject_images
BEGIN
  UPDATE library_versions SET media = hex(randomblob(16)) WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER library_version_user_subject_images_update AFTER UPDATE ON user_subject_images
BEGIN
  UPDATE library_versions SET media = hex(randomblob(16)) WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER library_version_user_subject_images_delete AFTER DELETE ON user_subject_images
BEGIN
  UPDATE library_versions SET media = hex(randomblob(16)) WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER library_version_media_storage_links_insert AFTER INSERT ON media_storage_links
BEGIN
  UPDATE library_versions SET media = hex(randomblob(16)) WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER library_version_media_storage_links_update AFTER UPDATE ON media_storage_links
BEGIN
  UPDATE library_versions SET media = hex(randomblob(16)) WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER library_version_media_storage_links_delete AFTER DELETE ON media_storage_links
BEGIN
  UPDATE library_versions SET media = hex(randomblob(16)) WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER library_version_user_devices_insert AFTER INSERT ON user_devices
BEGIN
  UPDATE library_versions SET devices = hex(randomblob(16)) WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER library_version_user_devices_update AFTER UPDATE ON user_devices
BEGIN
  UPDATE library_versions SET devices = hex(randomblob(16)) WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER library_version_user_devices_delete AFTER DELETE ON user_devices
BEGIN
  UPDATE library_versions SET devices = hex(randomblob(16)) WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER library_version_user_state_insert AFTER INSERT ON user_state
BEGIN
  UPDATE library_versions SET preferences = hex(randomblob(16)) WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER library_version_user_state_update AFTER UPDATE ON user_state
BEGIN
  UPDATE library_versions SET preferences = hex(randomblob(16)) WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER library_version_user_state_delete AFTER DELETE ON user_state
BEGIN
  UPDATE library_versions SET preferences = hex(randomblob(16)) WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER library_version_anime_airing_schedule_insert AFTER INSERT ON anime_airing_schedule
BEGIN
  UPDATE library_versions SET airing = hex(randomblob(16)) WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER library_version_anime_airing_schedule_update AFTER UPDATE ON anime_airing_schedule
BEGIN
  UPDATE library_versions SET airing = hex(randomblob(16)) WHERE id = 1;
END;
--> statement-breakpoint
CREATE TRIGGER library_version_anime_airing_schedule_delete AFTER DELETE ON anime_airing_schedule
BEGIN
  UPDATE library_versions SET airing = hex(randomblob(16)) WHERE id = 1;
END;
