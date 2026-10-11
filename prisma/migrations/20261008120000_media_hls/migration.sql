-- Lesson videos are played as encrypted HLS: the key and playlist live on the media row.
ALTER TABLE `Media`
  ADD COLUMN `status` ENUM('PROCESSING', 'READY', 'FAILED') NOT NULL DEFAULT 'READY',
  ADD COLUMN `hlsKey` BINARY(16) NULL,
  ADD COLUMN `hlsPlaylist` MEDIUMTEXT NULL;

-- Videos uploaded before this are converted when the API next starts.
UPDATE `Media` SET `status` = 'PROCESSING' WHERE `provider` = 'BACKBLAZE' AND `type` = 'VIDEO';
