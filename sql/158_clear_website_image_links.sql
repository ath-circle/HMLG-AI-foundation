-- =============================================================
-- 158_clear_website_image_links.sql · The website's image links are gone
--
-- product_assets held 70,448 image links from the website export's "Image Link" sheet (www.homelegance.com /
-- nj.homelegance.com URLs). Image columns read R2 now (sql/157) and no function, view or page reads this table
-- any more, so the rows are removed. The table stays (empty) for assets the system itself generates.
--
-- truncate, not delete: parent_asset_id is a self-referencing foreign key without an index, so a row-by-row
-- delete scans the table for every row and runs into the 8s statement limit.
-- =============================================================

truncate table product_assets;
