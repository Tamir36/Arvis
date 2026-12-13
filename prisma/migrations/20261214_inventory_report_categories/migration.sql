CREATE TABLE IF NOT EXISTS `inventory_report_categories` (
  `id` VARCHAR(191) NOT NULL,
  `name` VARCHAR(191) NOT NULL,
  `sortOrder` INTEGER NOT NULL DEFAULT 0,
  `isArchived` BOOLEAN NOT NULL DEFAULT false,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE INDEX `inventory_report_categories_name_key`(`name`),
  INDEX `inventory_report_categories_sortOrder_createdAt_idx`(`sortOrder`, `createdAt`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

INSERT INTO `inventory_report_categories` (`id`, `name`, `sortOrder`, `isArchived`)
SELECT 'invcat_active', 'Идэвхтэй байгаа бараа', 0, false
WHERE NOT EXISTS (
  SELECT 1 FROM `inventory_report_categories` WHERE `id` = 'invcat_active'
);

INSERT INTO `inventory_report_categories` (`id`, `name`, `sortOrder`, `isArchived`)
SELECT 'invcat_inactive', 'Идэвхгүй бараа', 1, false
WHERE NOT EXISTS (
  SELECT 1 FROM `inventory_report_categories` WHERE `id` = 'invcat_inactive'
);

ALTER TABLE `inventory_report_items`
  ADD COLUMN `categoryId` VARCHAR(191) NULL,
  ADD COLUMN `isArchived` BOOLEAN NOT NULL DEFAULT false;

UPDATE `inventory_report_items`
SET `categoryId` = CASE
  WHEN `section` = 'ACTIVE' THEN 'invcat_active'
  WHEN `section` = 'INACTIVE' THEN 'invcat_inactive'
  ELSE 'invcat_active'
END
WHERE `categoryId` IS NULL;

ALTER TABLE `inventory_report_items`
  MODIFY `section` ENUM('ACTIVE', 'INACTIVE') NULL;

UPDATE `inventory_report_items`
SET `section` = NULL;

ALTER TABLE `inventory_report_items`
  MODIFY `categoryId` VARCHAR(191) NOT NULL;

CREATE INDEX `inventory_report_items_categoryId_createdAt_idx`
ON `inventory_report_items`(`categoryId`, `createdAt`);

CREATE INDEX `inventory_report_items_productId_isArchived_idx`
ON `inventory_report_items`(`productId`, `isArchived`);

CREATE UNIQUE INDEX `inventory_report_items_categoryId_productId_isArchived_key`
ON `inventory_report_items`(`categoryId`, `productId`, `isArchived`);

ALTER TABLE `inventory_report_items`
  ADD CONSTRAINT `inventory_report_items_categoryId_fkey`
  FOREIGN KEY (`categoryId`) REFERENCES `inventory_report_categories`(`id`)
  ON DELETE CASCADE
  ON UPDATE CASCADE;
