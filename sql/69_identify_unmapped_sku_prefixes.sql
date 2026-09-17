-- =============================================================
-- 69_identify_unmapped_sku_prefixes.sql · Name the "Unmapped prefix: X"
-- placeholder rows sql/68 created, now that there's real evidence for most
--
-- Evidence per prefix (real Dropbox folder contents, cross-checked against
-- product_info_master where a matching row exists):
--   OVSTK 195T  -> folder 195T1138, file "195T1138-31_CKL_2.jpg" strips to
--                  "1138-31", a real row: Occasional / Occasional Sets.
--   OVSTK 196H  -> folder 196H3228-15 strips to "3228-15", a real row:
--                  Office / Desks. Matches WMDV 210H below independently.
--   OVSTK 196HH -> folder 196HH13475: no descriptive filename, and
--                  "13475" isn't in product_info_master yet (not
--                  imported) — genuinely unidentifiable right now, left
--                  as "Unmapped prefix: 196HH" rather than guessed.
--   OVSTK 199LH -> folder 199LH10081: same story, "10081" not in
--                  product_info_master. The "LH" letters match WMDV
--                  210LH (confirmed Lamp below) closely enough to guess
--                  Lamps, but there's no direct confirmation for
--                  Overstock specifically — named as a tentative guess,
--                  not treated as settled.
--   WMDV  210A    -> descriptive filenames: "OakvillePark ... Storage
--                    Cocktail Ottoman", "... Convertible Storage Ottoman
--                    Chair" -> Ottomans.
--   WMDV  210B    -> "OakvillePark Osborn Nightstand" -> Nightstand.
--   WMDV  210BB   -> "OakvillePark Delmater Metal Bunk Bed" -> Bunk Bed.
--   WMDV  210D    -> "OakvillePark Odelia Swivel Counter Height Barstool"
--                    -> Counter Height Chair (bar stool).
--   WMDV  210H    -> "OakvillePark Harris Writing Desk and Chair Set"
--                    -> Desk.
--   WMDV  210LH   -> "OakvillePark Erding Table Lamp" -> Table Lamp.
--   WMDV  210MBF- -> "OakvillePark ... Headboard Adaptors for Adjustable
--                    Bed Frame" -> Adjustable Bed Frame Accessories.
--   WMDV  210MMT- -> "OakvillePark Popham ... Memory Foam Mattress"
--                    -> Mattress.
--   WMDV  210T    -> "OakvillePark Bonita End Table" -> End Table (a
--                    distinct product line from WMDV's existing "Table"
--                    category, which already carries prefix 210S).
-- =============================================================

update marketplace_categories set category_name = 'Occasional Sets',
  metadata = metadata || jsonb_build_object('confirmed', 'product_info_master match: 1138-31 -> Occasional/Occasional Sets')
where marketplace_id = (select id from marketplaces where marketplace_code = 'OVSTK') and sku_prefix = '195T';

update marketplace_categories set category_name = 'Desks',
  metadata = metadata || jsonb_build_object('confirmed', 'product_info_master match: 3228-15 -> Office/Desks')
where marketplace_id = (select id from marketplaces where marketplace_code = 'OVSTK') and sku_prefix = '196H';

update marketplace_categories set category_name = 'Lamps (tentative)',
  metadata = metadata || jsonb_build_object('confirmed', 'not verified against product_info_master (product not yet imported); guessed from WMDV 210LH=Lamp sharing the LH letters')
where marketplace_id = (select id from marketplaces where marketplace_code = 'OVSTK') and sku_prefix = '199LH';

-- 196HH left untouched: no evidence found (no descriptive filename, no
-- product_info_master match for the stripped candidate "13475").

update marketplace_categories set category_name = 'Ottomans',
  metadata = metadata || jsonb_build_object('confirmed', 'Dropbox filenames: OakvillePark ... Storage Cocktail Ottoman / Convertible Storage Ottoman Chair')
where marketplace_id = (select id from marketplaces where marketplace_code = 'WMDV') and sku_prefix = '210A';

update marketplace_categories set category_name = 'Nightstand',
  metadata = metadata || jsonb_build_object('confirmed', 'Dropbox filename: OakvillePark Osborn Nightstand')
where marketplace_id = (select id from marketplaces where marketplace_code = 'WMDV') and sku_prefix = '210B';

update marketplace_categories set category_name = 'Bunk Bed',
  metadata = metadata || jsonb_build_object('confirmed', 'Dropbox filename: OakvillePark Delmater Metal Bunk Bed')
where marketplace_id = (select id from marketplaces where marketplace_code = 'WMDV') and sku_prefix = '210BB';

update marketplace_categories set category_name = 'Counter Height Chair',
  metadata = metadata || jsonb_build_object('confirmed', 'Dropbox filename: OakvillePark Odelia Swivel Counter Height Barstool')
where marketplace_id = (select id from marketplaces where marketplace_code = 'WMDV') and sku_prefix = '210D';

update marketplace_categories set category_name = 'Desk',
  metadata = metadata || jsonb_build_object('confirmed', 'Dropbox filename: OakvillePark Harris Writing Desk and Chair Set')
where marketplace_id = (select id from marketplaces where marketplace_code = 'WMDV') and sku_prefix = '210H';

update marketplace_categories set category_name = 'Table Lamp',
  metadata = metadata || jsonb_build_object('confirmed', 'Dropbox filename: OakvillePark Erding Table Lamp')
where marketplace_id = (select id from marketplaces where marketplace_code = 'WMDV') and sku_prefix = '210LH';

update marketplace_categories set category_name = 'Adjustable Bed Frame Accessories',
  metadata = metadata || jsonb_build_object('confirmed', 'Dropbox filename: OakvillePark ... Headboard Adaptors for Adjustable Bed Frame')
where marketplace_id = (select id from marketplaces where marketplace_code = 'WMDV') and sku_prefix = '210MBF-';

update marketplace_categories set category_name = 'Mattress',
  metadata = metadata || jsonb_build_object('confirmed', 'Dropbox filename: OakvillePark Popham 6-Inch Gel Infused Memory Foam Mattress')
where marketplace_id = (select id from marketplaces where marketplace_code = 'WMDV') and sku_prefix = '210MMT-';

update marketplace_categories set category_name = 'End Table',
  metadata = metadata || jsonb_build_object('confirmed', 'Dropbox filename: OakvillePark Bonita End Table; distinct product line from the existing Table category (prefix 210S)')
where marketplace_id = (select id from marketplaces where marketplace_code = 'WMDV') and sku_prefix = '210T';
