ALTER TABLE `inventory_report_items`
  ADD COLUMN IF NOT EXISTS `sortOrder` INTEGER NOT NULL DEFAULT 0;

SET @category_hex := '';
SET @rownum := 0;

UPDATE `inventory_report_items` target
JOIN (
  SELECT
    src.id,
    (@rownum := IF(@category_hex = HEX(src.categoryId), @rownum + 1, 1)) AS rn,
    (@category_hex := HEX(src.categoryId)) AS _cat
  FROM (
    SELECT id, categoryId
    FROM `inventory_report_items`
    WHERE `isArchived` = false
    ORDER BY `categoryId` ASC, `createdAt` ASC, `id` ASC
  ) src
) ordered
ON target.id = ordered.id
SET target.sortOrder = ordered.rn;

CREATE INDEX `inventory_report_items_categoryId_sortOrder_createdAt_idx`
ON `inventory_report_items`(`categoryId`, `sortOrder`, `createdAt`);
