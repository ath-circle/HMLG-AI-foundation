-- =============================================================
-- 17_surface_failed.sql · 让「型号找不到」在 Airtable 上可见
--
-- 端到端实测发现的漏洞：
--   粘贴 3 个型号，其中 1 个在 product_info_master 里不存在。
--   Supabase 正确记成 workflow2_status='FAILED' / product_info_status='MISSING'，
--   但 wf2_next_items 只返回 PENDING 且 product_id 非空的条目，
--   FAILED 条目到不了 Edge Function，于是 Airtable 上一条记录都没有——
--   用户看到 3 个型号只出 2 条结果，第 3 个凭空消失，且没有任何提示。
--
-- 静默丢失比报错更糟：报错至少能看见。
--
-- 这个函数把「需要在 UI 上出现、但不会走生成流程」的条目取出来，
-- 并原子地打上 surfaced 标记，避免轮询重复建 Airtable 记录。
-- =============================================================

create or replace function wf2_claim_failed_items(p_batch_id uuid)
returns jsonb
language plpgsql
as $$
declare
  v_result jsonb;
begin
  with claimed as (
    update batch_items bi
    set ai_responses = coalesce(bi.ai_responses, '{}'::jsonb)
                       || jsonb_build_object('surfaced_at', now()),
        updated_at   = now()
    where bi.batch_id = p_batch_id
      and bi.workflow2_status = 'FAILED'
      and not (coalesce(bi.ai_responses, '{}'::jsonb) ? 'surfaced_at')
    returning bi.id, bi.model_number, bi.product_info_status, bi.catalog_model_status
  )
  select jsonb_agg(jsonb_build_object(
    'batch_item_id', c.id,
    'model_number',  c.model_number,
    'reason', case
      when c.product_info_status = 'MISSING'
        then 'MODEL_NOT_IN_CATALOG'
      else 'GENERATION_FAILED'
    end,
    'message', case
      when c.product_info_status = 'MISSING'
        then format('型号 %s 在 product_info_master 里找不到，未调用 LLM。请先确认型号拼写，或跑 Workflow 0 补数据。', c.model_number)
      else format('型号 %s 生成失败，详见 batch_items.ai_responses。', c.model_number)
    end
  )) into v_result
  from claimed c;

  return coalesce(v_result, '[]'::jsonb);
end;
$$;

revoke all on function wf2_claim_failed_items(uuid) from public, anon, authenticated;
grant execute on function wf2_claim_failed_items(uuid) to service_role;


-- 同时补 batch_issues，让问题在 Supabase 侧也留痕
create or replace function wf2_log_missing_models(p_batch_id uuid)
returns int
language plpgsql
as $$
declare v_n int;
begin
  insert into batch_issues (batch_id, batch_item_id, stage, issue_type, severity, message)
  select p_batch_id, bi.id, 'WF2', 'MODEL_NOT_IN_CATALOG', 'BLOCKING',
         format('型号 %s 在 product_info_master 里找不到', bi.model_number)
  from batch_items bi
  where bi.batch_id = p_batch_id
    and bi.product_info_status = 'MISSING'
    and not exists (
      select 1 from batch_issues bx
      where bx.batch_item_id = bi.id and bx.issue_type = 'MODEL_NOT_IN_CATALOG'
    );
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;

revoke all on function wf2_log_missing_models(uuid) from public, anon, authenticated;
grant execute on function wf2_log_missing_models(uuid) to service_role;
