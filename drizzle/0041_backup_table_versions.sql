ALTER TABLE `library_versions` ADD `backup_subjects` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `library_versions` ADD `backup_images` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `library_versions` ADD `backup_links` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `library_versions` ADD `backup_airing` text DEFAULT '' NOT NULL;
--> statement-breakpoint
UPDATE library_versions SET
  backup_subjects = hex(randomblob(16)), backup_images = hex(randomblob(16)),
  backup_links = hex(randomblob(16)), backup_airing = hex(randomblob(16))
WHERE id = 1;
--> statement-breakpoint
DROP TRIGGER library_version_user_subjects_insert;
--> statement-breakpoint
CREATE TRIGGER library_version_user_subjects_insert AFTER INSERT ON user_subjects
BEGIN
  UPDATE library_versions SET backup_subjects = hex(randomblob(16)), media = hex(randomblob(16)),
    airing = CASE WHEN NEW.type = 'anime' THEN hex(randomblob(16)) ELSE airing END WHERE id = 1;
END;
--> statement-breakpoint
DROP TRIGGER library_version_user_subjects_update;
--> statement-breakpoint
CREATE TRIGGER library_version_user_subjects_update AFTER UPDATE ON user_subjects
BEGIN
  UPDATE library_versions SET backup_subjects = hex(randomblob(16)), media = hex(randomblob(16)),
    airing = CASE WHEN OLD.type = 'anime' OR NEW.type = 'anime' THEN hex(randomblob(16)) ELSE airing END WHERE id = 1;
END;
--> statement-breakpoint
DROP TRIGGER library_version_user_subjects_delete;
--> statement-breakpoint
CREATE TRIGGER library_version_user_subjects_delete AFTER DELETE ON user_subjects
BEGIN
  UPDATE library_versions SET backup_subjects = hex(randomblob(16)), media = hex(randomblob(16)),
    airing = CASE WHEN OLD.type = 'anime' THEN hex(randomblob(16)) ELSE airing END WHERE id = 1;
END;
--> statement-breakpoint
DROP TRIGGER library_version_user_subject_images_insert;
--> statement-breakpoint
CREATE TRIGGER library_version_user_subject_images_insert AFTER INSERT ON user_subject_images
BEGIN
  UPDATE library_versions SET backup_images = hex(randomblob(16)), media = hex(randomblob(16)) WHERE id = 1;
END;
--> statement-breakpoint
DROP TRIGGER library_version_user_subject_images_update;
--> statement-breakpoint
CREATE TRIGGER library_version_user_subject_images_update AFTER UPDATE ON user_subject_images
BEGIN
  UPDATE library_versions SET backup_images = hex(randomblob(16)), media = hex(randomblob(16)) WHERE id = 1;
END;
--> statement-breakpoint
DROP TRIGGER library_version_user_subject_images_delete;
--> statement-breakpoint
CREATE TRIGGER library_version_user_subject_images_delete AFTER DELETE ON user_subject_images
BEGIN
  UPDATE library_versions SET backup_images = hex(randomblob(16)), media = hex(randomblob(16)) WHERE id = 1;
END;
--> statement-breakpoint
DROP TRIGGER library_version_media_storage_links_insert;
--> statement-breakpoint
CREATE TRIGGER library_version_media_storage_links_insert AFTER INSERT ON media_storage_links
BEGIN
  UPDATE library_versions SET backup_links = hex(randomblob(16)), media = hex(randomblob(16)) WHERE id = 1;
END;
--> statement-breakpoint
DROP TRIGGER library_version_media_storage_links_update;
--> statement-breakpoint
CREATE TRIGGER library_version_media_storage_links_update AFTER UPDATE ON media_storage_links
BEGIN
  UPDATE library_versions SET backup_links = hex(randomblob(16)), media = hex(randomblob(16)) WHERE id = 1;
END;
--> statement-breakpoint
DROP TRIGGER library_version_media_storage_links_delete;
--> statement-breakpoint
CREATE TRIGGER library_version_media_storage_links_delete AFTER DELETE ON media_storage_links
BEGIN
  UPDATE library_versions SET backup_links = hex(randomblob(16)), media = hex(randomblob(16)) WHERE id = 1;
END;
--> statement-breakpoint
DROP TRIGGER library_version_anime_airing_schedule_insert;
--> statement-breakpoint
CREATE TRIGGER library_version_anime_airing_schedule_insert AFTER INSERT ON anime_airing_schedule
BEGIN
  UPDATE library_versions SET backup_airing = hex(randomblob(16)), airing = hex(randomblob(16)) WHERE id = 1;
END;
--> statement-breakpoint
DROP TRIGGER library_version_anime_airing_schedule_update;
--> statement-breakpoint
CREATE TRIGGER library_version_anime_airing_schedule_update AFTER UPDATE ON anime_airing_schedule
BEGIN
  UPDATE library_versions SET backup_airing = hex(randomblob(16)), airing = hex(randomblob(16)) WHERE id = 1;
END;
--> statement-breakpoint
DROP TRIGGER library_version_anime_airing_schedule_delete;
--> statement-breakpoint
CREATE TRIGGER library_version_anime_airing_schedule_delete AFTER DELETE ON anime_airing_schedule
BEGIN
  UPDATE library_versions SET backup_airing = hex(randomblob(16)), airing = hex(randomblob(16)) WHERE id = 1;
END;
