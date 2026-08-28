# =============================================================
# import_11_wfair_mapping_accent_chair.ps1
# Phase D · Workflow 2 核心：Wayfair Accent Chair 的 mapping_rules + value_mappings
#   ① 补 3 个此前没有注册进字典的内部字段（features / setup_size_raw / carton_dimension_raw）
#   ② WF_COMMON（平台通用，category=null）+ WF_ACCENT_CHAIR（分类专属，parent=WF_COMMON）
#   ③ value_mappings：受控词表翻译
#   ④ prompt_versions：Marketing Copy 的 AI 生成占位（本次不实际调用 LLM API，
#      只把规则接线接对，避免在没有真实调用的情况下编造文案）
#   ⑤ validate_mapping_set() 跑一遍，暴露真实缺口
# =============================================================
. "$PSScriptRoot\lib_supabase.ps1"
$envMap = Get-SbEnv

$sql = "select id from marketplaces where marketplace_code='WFAIR';"
$r = Invoke-SbSql -SqlText $sql -EnvMap $envMap
$wfairId = $r.data[0].id
$categoryId = "93cee8e6-63d8-4335-b03b-520d25e3b97f"   # marketplace_categories: WFAIR / Accent Chairs

# -------------------------------------------------------------
# ① 补内部字段字典
# -------------------------------------------------------------
Write-Host "=== 补 canonical_fields ===" -ForegroundColor Cyan
$sql = @"
insert into canonical_fields (field_code, display_name, data_type, storage_type, storage_ref)
values
  ('features', '卖点列表', 'JSON', 'MASTER_COLUMN', 'features'),
  ('setup_size_raw', '成品尺寸原文', 'TEXT', 'MASTER_COLUMN', 'setup_size_raw'),
  ('carton_dimension_raw', '外箱尺寸原文', 'TEXT', 'MASTER_COLUMN', 'carton_dimension_raw')
on conflict (field_code) do nothing;
"@
$r = Invoke-SbSql -SqlText $sql -EnvMap $envMap
if (-not $r.ok) { Write-Host "失败：$($r.error)" -ForegroundColor Red; exit 1 }
Write-Host "完成" -ForegroundColor Green

# -------------------------------------------------------------
# ② mapping_sets
# -------------------------------------------------------------
Write-Host "`n=== mapping_sets ===" -ForegroundColor Cyan
$sql = @"
insert into mapping_sets (mapping_code, version, mapping_type, marketplace_id, marketplace_category_id, status)
values ('WF_COMMON', 1, 'CANONICAL_TO_MARKETPLACE', $(SqlStr $wfairId)::uuid, null, 'ACTIVE')
returning id;
"@
$r = Invoke-SbSql -SqlText $sql -EnvMap $envMap
if (-not $r.ok) { Write-Host "失败：$($r.error)" -ForegroundColor Red; exit 1 }
$commonSetId = $r.data[0].id
Write-Host "WF_COMMON.id = $commonSetId" -ForegroundColor Green

$sql = @"
insert into mapping_sets (mapping_code, version, mapping_type, marketplace_id, marketplace_category_id, parent_mapping_set_id, status)
values ('WF_ACCENT_CHAIR', 1, 'CANONICAL_TO_MARKETPLACE', $(SqlStr $wfairId)::uuid, $(SqlStr $categoryId)::uuid, $(SqlStr $commonSetId)::uuid, 'ACTIVE')
returning id;
"@
$r = Invoke-SbSql -SqlText $sql -EnvMap $envMap
if (-not $r.ok) { Write-Host "失败：$($r.error)" -ForegroundColor Red; exit 1 }
$accentSetId = $r.data[0].id
Write-Host "WF_ACCENT_CHAIR.id = $accentSetId" -ForegroundColor Green

# -------------------------------------------------------------
# ③ WF_COMMON 规则：供应商级别静态默认（跨全部 Wayfair 分类都成立）
# -------------------------------------------------------------
Write-Host "`n=== WF_COMMON mapping_rules ===" -ForegroundColor Cyan
$commonRules = @(
  @{ key="core::manufacturerId";                    v="Homelegance" ; notes="供应商品牌，全平台固定" }
  @{ key="224821";                                  v="Yes" ; notes="CARB Phase II，工厂标准符合" }
  @{ key="225042";                                  v="Yes" ; notes="TSCA Title VI，工厂标准符合" }
  @{ key="364729";                                  v="Yes" ; notes="CANFER" }
  @{ key="159593";                                  v="Yes" ; notes="CAL TB 117-2013" }
  @{ key="225738";                                  v="Yes" ; notes="GCC" }
  @{ key="236111";                                  v="Yes" ; notes="UPLR" }
  @{ key="303756";                                  v="Does Not Apply" ; notes="纺织品阻燃法规，家具类目非纺织品主体" }
  @{ key="shippingAndFulfillment::shipType";        v="LTL" ; notes="家具类目默认整车/零担运输" }
  @{ key="shippingAndFulfillment::leadTime";        v="0"   ; notes="默认现货，无预售期" }
  @{ key="shippingAndFulfillment::replacementLeadTime"; v="0"; notes="默认现货" }
)
$rows = New-Object System.Collections.Generic.List[string]
foreach ($cr in $commonRules) {
  $rows.Add(@"
($(SqlStr $commonSetId)::uuid, 'PRIMARY', $(SqlStr $cr.key), 1, 'STATIC', '[]'::jsonb, 'CONSTANT', $(SqlStr $cr.v), $(SqlStr $cr.notes))
"@.Trim())
}
$sql = @"
insert into mapping_rules
  (mapping_set_id, target_sheet, target_field_key, target_field_instance, source_type, source_refs, transform_code, static_value, notes)
values $($rows -join ",`n");
"@
$r = Invoke-SbSql -SqlText $sql -EnvMap $envMap
if (-not $r.ok) { Write-Host "失败：$($r.error)" -ForegroundColor Red; exit 1 }
Write-Host "写入 $($rows.Count) 条" -ForegroundColor Green

# -------------------------------------------------------------
# ④ WF_ACCENT_CHAIR 规则：CANONICAL 直抄 / TEXT_TEMPLATE / REGEX_EXTRACT / LOOKUP / STATIC / SPLIT_TO_SLOTS
# -------------------------------------------------------------
Write-Host "`n=== WF_ACCENT_CHAIR mapping_rules（直抄/换算/词表类） ===" -ForegroundColor Cyan
$sql = @"
insert into mapping_rules
  (mapping_set_id, target_sheet, target_field_key, target_field_instance,
   source_type, source_refs, source_config, transform_code, transform_config, notes)
values
-- 直抄
($(SqlStr $accentSetId)::uuid, 'PRIMARY', 'core::supplierPartNumber', 1,
 'CANONICAL', '["model_number"]'::jsonb, '{}'::jsonb, 'PASSTHROUGH', '{}'::jsonb, '型号即供应商料号'),
($(SqlStr $accentSetId)::uuid, 'PRIMARY', 'shippingAndFulfillment::productWeight', 1,
 'CANONICAL', '["gross_weight"]'::jsonb, '{}'::jsonb, 'PASSTHROUGH', '{}'::jsonb, null),
($(SqlStr $accentSetId)::uuid, 'PRIMARY', 'shippingAndFulfillment::weight', 1,
 'CANONICAL', '["gross_weight"]'::jsonb, '{}'::jsonb, 'PASSTHROUGH', '{}'::jsonb, '外箱重与产品毛重同源'),
($(SqlStr $accentSetId)::uuid, 'PRIMARY', '13766', 1,
 'CANONICAL', '["weight_capacity"]'::jsonb, '{}'::jsonb, 'PASSTHROUGH', '{}'::jsonb, null),

-- 拼接标题
($(SqlStr $accentSetId)::uuid, 'PRIMARY', 'core::productName', 1,
 'CANONICAL', '["collection_name","fabric_color","description"]'::jsonb, '{}'::jsonb,
 'TEXT_TEMPLATE', $(SqlStr '{"template":"{collection_name} {fabric_color} {description}"}')::jsonb, null),

-- 外箱尺寸：从 "31.5 X 29.25 X 19.25H" 里正则拆三段
($(SqlStr $accentSetId)::uuid, 'PRIMARY', 'shippingAndFulfillment::depth', 1,
 'CANONICAL', '["carton_dimension_raw"]'::jsonb, '{}'::jsonb,
 'REGEX_EXTRACT', $(SqlStr '{"pattern":"([\\d.]+)\\s*X\\s*([\\d.]+)\\s*X\\s*([\\d.]+)H?","group":1}')::jsonb, '外箱长'),
($(SqlStr $accentSetId)::uuid, 'PRIMARY', 'shippingAndFulfillment::width', 1,
 'CANONICAL', '["carton_dimension_raw"]'::jsonb, '{}'::jsonb,
 'REGEX_EXTRACT', $(SqlStr '{"pattern":"([\\d.]+)\\s*X\\s*([\\d.]+)\\s*X\\s*([\\d.]+)H?","group":2}')::jsonb, '外箱宽'),
($(SqlStr $accentSetId)::uuid, 'PRIMARY', 'shippingAndFulfillment::height', 1,
 'CANONICAL', '["carton_dimension_raw"]'::jsonb, '{}'::jsonb,
 'REGEX_EXTRACT', $(SqlStr '{"pattern":"([\\d.]+)\\s*X\\s*([\\d.]+)\\s*X\\s*([\\d.]+)H?","group":3}')::jsonb, '外箱高（H 后缀已在正则里处理）'),

-- 成品尺寸："30.5 X 31.5 X 33.5H" -> 宽/深/高
($(SqlStr $accentSetId)::uuid, 'PRIMARY', '13780', 1,
 'CANONICAL', '["setup_size_raw"]'::jsonb, '{}'::jsonb,
 'REGEX_EXTRACT', $(SqlStr '{"pattern":"([\\d.]+)\\s*X\\s*([\\d.]+)\\s*X\\s*([\\d.]+)H?","group":1}')::jsonb, 'Overall Width'),
($(SqlStr $accentSetId)::uuid, 'PRIMARY', '13781', 1,
 'CANONICAL', '["setup_size_raw"]'::jsonb, '{}'::jsonb,
 'REGEX_EXTRACT', $(SqlStr '{"pattern":"([\\d.]+)\\s*X\\s*([\\d.]+)\\s*X\\s*([\\d.]+)H?","group":2}')::jsonb, 'Overall Depth'),
($(SqlStr $accentSetId)::uuid, 'PRIMARY', '13779', 1,
 'CANONICAL', '["setup_size_raw"]'::jsonb, '{}'::jsonb,
 'REGEX_EXTRACT', $(SqlStr '{"pattern":"([\\d.]+)\\s*X\\s*([\\d.]+)\\s*X\\s*([\\d.]+)H?","group":3}')::jsonb, 'Overall Height'),

-- 受控词表（配 value_mappings）
($(SqlStr $accentSetId)::uuid, 'PRIMARY', 'propSixtyFive::countryOfManufacturer', 1,
 'CANONICAL', '["country_of_origin"]'::jsonb, '{}'::jsonb, 'LOOKUP', '{}'::jsonb, null),
($(SqlStr $accentSetId)::uuid, 'PRIMARY', '14056', 1,
 'CANONICAL', '["fabric_type"]'::jsonb, '{}'::jsonb, 'LOOKUP', '{}'::jsonb, 'Upholstery Material'),
($(SqlStr $accentSetId)::uuid, 'PRIMARY', '377832', 1,
 'CANONICAL', '["fabric_color"]'::jsonb, '{}'::jsonb, 'LOOKUP', '{}'::jsonb, 'Upholstery Color'),

-- 分类专属静态默认（覆盖同 target 的 WF_COMMON 没有的字段，这两个是新增不是覆盖）
($(SqlStr $accentSetId)::uuid, 'PRIMARY', '13789', 1,
 'STATIC', '[]'::jsonb, '{}'::jsonb, 'CONSTANT', '{}'::jsonb, null),
($(SqlStr $accentSetId)::uuid, 'PRIMARY', '241114', 1,
 'STATIC', '[]'::jsonb, '{}'::jsonb, 'CONSTANT', '{}'::jsonb, null)
returning target_field_key;
"@
# 上面两条 STATIC 漏填了 static_value，单独修正（保持每行结构一致，用 UPDATE 更省事）
$r = Invoke-SbSql -SqlText $sql -EnvMap $envMap
if (-not $r.ok) { Write-Host "失败：$($r.error)" -ForegroundColor Red; exit 1 }
Write-Host "写入 $($r.data.Count) 条" -ForegroundColor Green

$sql = @"
update mapping_rules set static_value = 'Yes'
where mapping_set_id = $(SqlStr $accentSetId)::uuid and target_field_key = '13789';
update mapping_rules set static_value = 'Minimal Assembly Needed'
where mapping_set_id = $(SqlStr $accentSetId)::uuid and target_field_key = '241114';
"@
$r = Invoke-SbSql -SqlText $sql -EnvMap $envMap
if (-not $r.ok) { Write-Host "静态值修正失败：$($r.error)" -ForegroundColor Red; exit 1 }
Write-Host "静态值修正完成" -ForegroundColor Green

# -------------------------------------------------------------
# ⑤ Feature Bullet 1-5 <- features[0..4]（SPLIT_TO_SLOTS）
# -------------------------------------------------------------
Write-Host "`n=== Feature Bullet 1-5 (SPLIT_TO_SLOTS) ===" -ForegroundColor Cyan
$rows = New-Object System.Collections.Generic.List[string]
for ($i = 0; $i -lt 5; $i++) {
  $rows.Add(@"
($(SqlStr $accentSetId)::uuid, 'PRIMARY', 'featureDescription::genericFeatures', $($i+1),
 'CANONICAL', '["features"]'::jsonb, '{}'::jsonb, 'SPLIT_TO_SLOTS', $(SqlStr "{`"index`":$i}")::jsonb)
"@.Trim())
}
$sql = @"
insert into mapping_rules
  (mapping_set_id, target_sheet, target_field_key, target_field_instance,
   source_type, source_refs, source_config, transform_code, transform_config)
values $($rows -join ",`n");
"@
$r = Invoke-SbSql -SqlText $sql -EnvMap $envMap
if (-not $r.ok) { Write-Host "失败：$($r.error)" -ForegroundColor Red; exit 1 }
Write-Host "写入 5 条" -ForegroundColor Green

# -------------------------------------------------------------
# ⑥ 图片：主图 1 张 + Additional Images 展开剩余
# -------------------------------------------------------------
Write-Host "`n=== 图片映射（ASSET + 展开） ===" -ForegroundColor Cyan
$sql = @"
insert into mapping_rules
  (mapping_set_id, target_sheet, target_field_key, target_field_instance,
   source_type, source_refs, source_config, transform_code, expand_config)
values
($(SqlStr $accentSetId)::uuid, 'PRIMARY', 'media::imageValue', 1,
 'ASSET', '[]'::jsonb, $(SqlStr '{"asset_type":"PRODUCT","order_by":"sequence_no","pick":"first"}')::jsonb,
 'PASSTHROUGH', null),
($(SqlStr $accentSetId)::uuid, 'Additional Images', 'media::imageValue', 1,
 'ASSET', '[]'::jsonb, $(SqlStr '{"asset_type":"PRODUCT","order_by":"sequence_no"}')::jsonb,
 'PASSTHROUGH', $(SqlStr '{"filter":{"asset_type":"PRODUCT"},"order_by":"sequence_no","skip":1,"max":19}')::jsonb),
($(SqlStr $accentSetId)::uuid, 'Additional Images', 'core::supplierPartNumber', 1,
 'CANONICAL', '["model_number"]'::jsonb, '{}'::jsonb,
 'PASSTHROUGH', $(SqlStr '{"filter":{"asset_type":"PRODUCT"},"order_by":"sequence_no","skip":1,"max":19}')::jsonb);
"@
$r = Invoke-SbSql -SqlText $sql -EnvMap $envMap
if (-not $r.ok) { Write-Host "失败：$($r.error)" -ForegroundColor Red; exit 1 }
Write-Host "完成" -ForegroundColor Green

# -------------------------------------------------------------
# ⑦ prompt_versions + GENERATED 规则（Marketing Copy）
#    本次不实际调 LLM API：只接线，字段先留 PENDING，不编造文案。
# -------------------------------------------------------------
Write-Host "`n=== prompt_versions + GENERATED 规则 ===" -ForegroundColor Cyan
$systemPrompt = "你是 Homelegance 家具的 Wayfair 文案专员。只使用提供的事实字段撰写营销文案，禁止编造任何未出现在事实里的规格、认证或材质信息。"
$userTemplate = "系列：{collection_name}`n品类：{description}`n面料颜色：{fabric_color}`n面料类型：{fabric_type}`n卖点：{features}`n现有详述：{long_description}`n请输出 300-600 字符的 Marketing Copy（英文）。"
$outputSchema = '{"properties":{"romance_copy":{"type":"string"}}}'
$qaConfig = '{"numeric_guard":true,"length":{"min":300,"max":900},"on_violation":"WRITE_ISSUE"}'

$sql = @"
insert into prompt_versions
  (prompt_code, version, task_code, marketplace_id, marketplace_category_id,
   system_prompt, user_template, output_schema, qa_config, status)
values
  ('WFAIR_ACCENT_CHAIR_ROMANCE', 1, 'ROMANCE_COPY', $(SqlStr $wfairId)::uuid, $(SqlStr $categoryId)::uuid,
   $(SqlStr $systemPrompt), $(SqlStr $userTemplate), $(SqlStr $outputSchema)::jsonb, $(SqlStr $qaConfig)::jsonb, 'ACTIVE')
returning id;
"@
$r = Invoke-SbSql -SqlText $sql -EnvMap $envMap
if (-not $r.ok) { Write-Host "失败：$($r.error)" -ForegroundColor Red; exit 1 }
$promptId = $r.data[0].id
Write-Host "prompt_versions.id = $promptId" -ForegroundColor Green

$sql = @"
insert into mapping_rules
  (mapping_set_id, target_sheet, target_field_key, target_field_instance,
   source_type, source_refs, prompt_version_id, output_path, transform_code)
values
($(SqlStr $accentSetId)::uuid, 'PRIMARY', 'featureDescription::romanceCopy', 1,
 'GENERATED',
 '["collection_name","description","long_description","fabric_color","fabric_type","features"]'::jsonb,
 $(SqlStr $promptId)::uuid, '\$.romance_copy', 'PASSTHROUGH');
"@
$r = Invoke-SbSql -SqlText $sql -EnvMap $envMap
if (-not $r.ok) { Write-Host "失败：$($r.error)" -ForegroundColor Red; exit 1 }
Write-Host "GENERATED 规则写入完成" -ForegroundColor Green

# -------------------------------------------------------------
# ⑧ value_mappings
# -------------------------------------------------------------
Write-Host "`n=== value_mappings ===" -ForegroundColor Cyan
$sql = @"
insert into value_mappings (mapping_set_id, canonical_field_id, target_field_key, match_type, source_value, target_value, notes)
select $(SqlStr $accentSetId)::uuid, cf.id, v.target_field_key, 'EXACT', v.source_value, v.target_value, v.notes
from (values
  ('country_of_origin', 'propSixtyFive::countryOfManufacturer', 'MY-Malaysia', 'Malaysia', '产地代码转平台国家名'),
  ('fabric_type', '14056', 'Leather', 'Top Grain Leather', '结合 long_description 确认为头层革'),
  ('fabric_color', '377832', 'Green', 'Green', '本来就是平台合法值，仍登记以便统一走词表校验')
) as v(field_code, target_field_key, source_value, target_value, notes)
join canonical_fields cf on cf.field_code = v.field_code;
"@
$r = Invoke-SbSql -SqlText $sql -EnvMap $envMap
if (-not $r.ok) { Write-Host "失败：$($r.error)" -ForegroundColor Red; exit 1 }
Write-Host "完成" -ForegroundColor Green

# -------------------------------------------------------------
# ⑨ 校验
# -------------------------------------------------------------
Write-Host "`n=== validate_mapping_set(WF_ACCENT_CHAIR) ===" -ForegroundColor Cyan
$sql = "select * from validate_mapping_set('$accentSetId');"
$r = Invoke-SbSql -SqlText $sql -EnvMap $envMap
if ($r.ok) { $r.data | ConvertTo-Json -Depth 5 }

Write-Host "`n=== 完成 ===" -ForegroundColor Green
Write-Host "WF_COMMON.id       = $commonSetId"
Write-Host "WF_ACCENT_CHAIR.id = $accentSetId"
Write-Host "prompt_versions.id = $promptId"
