# 11 · 账号、角色与权限

> **一句话**：Supabase Auth（邮箱+密码）负责"你是谁"，`app_users` 表负责"你能做什么"（`role` + `active`）。页面没有注册入口：账号由 admin 在 `/admin.html` 创建（Auth 层的公开注册是开着的，用户决定保留，见 `01b` §6）。权限**只在服务端判断**，页面的显隐只是 UI。

## 1. 位置

| 项 | 值 |
|---|---|
| 页面 | `/admin.html`（Accounts，仅 admin）；首页右上登录；每个页面右上角的头像/登出 |
| 后端 | Edge Function `admin-users`（动作 `list` / `create` / `update` / `delete` / `reset_password`）；其余函数各自查 `app_users` |
| 表 | `app_users`（12 行：1 admin、3 editor、8 reviewer）：`user_id`（=auth.users.id）、`display_name`、`role`、`active`；RLS：`app_users_admin_all`、`app_users_self_read` |
| 会话存储 | `web/export-template/auth-storage.js`：默认 `sessionStorage`，登录时勾 "Remember me" 才存 `localStorage` |

![账号页](images/10-accounts.jpg)

## 2. 认证流程

1. 浏览器用 publishable key 创建 `supabase-js` 客户端（`web/export-template/shared.js`），邮箱+密码登录，得到用户 JWT。
2. 调 Edge Function 时 `supabase.functions.invoke(...)` 自动带 `Authorization: Bearer <用户 JWT>`。
3. 函数用该 JWT 调 `/auth/v1/user` 得到 `user.id` → 查 `app_users?user_id=eq.<id>`（`role`、`active`）→ 按动作要求放行或 401/403。
4. 忘记密码/重置：首页"Forgot password?"走 Supabase 的重置邮件（`window.location.origin` 作为回跳，代码里没写死域名）；Site URL 与 Redirect URLs **已经配好**（2026-11-24 用 Management API 核对：Site URL = `https://ai.homelegance.work`，允许列表含 `ai.homelegance.work/*` 和两个 `pages.dev` 通配）；早先文档里"待用户手动改"的说法已过时。agent 的 `ACCESS_TOKEN` 只能读这项配置，不能改。
5. **没有"自助注册"**：首页 "Create account" 链接是一封**预先填好的邮件**（`mailto:`，发给管理员），内容是姓名/邮箱/部门职位。**但 Supabase Auth 的 `disable_signup` 是 false，用户决定保留**：直接调 `/auth/v1/signup` 仍能建 Auth 账号（邮箱需确认；没有 `app_users` 行就没有任何权限，只能读 17 张公开表）。

## 3. 角色与权限矩阵（以代码为准）

| 能力 | reviewer | editor | admin |
|---|:--:|:--:|:--:|
| 登录、看首页（按角色显示卡片） | ✓ | ✓ | ✓ |
| Marketplace Copy Generation：Generate、Collection Names、resume/cancel/status、Extract Data | ✓ | ✓ | ✓ |
| Wholesale Copy Generation（页面和 `start`/`list_batches` 对 website-wholesale） | ✗ | ✓ | ✓ |
| Copy Table：读、改格子、备注、退回未批准行 | ✓ | ✓ | ✓ |
| Copy Table：**批准**、**重新生成** | ✗ | ✓ | ✓ |
| Copy Table：Sent to the API（`review_trace`） | ✗ | ✗ | ✓ |
| Payload Viewer（`item_detail`、`batch_payload_rows`、`batch_collections`）、Collection 共享提示词的读写、`get/save_collection_stage_prompt` | ✗ | ✗ | ✓ |
| 多平台同时测试（"Test several marketplaces at once"） | ✗ | ✗ | ✓ |
| ERP Catalog Upload（`import-catalog`）、Content Import/Export（`import-content`） | ✗ | ✓ | ✓ |
| 遗留动作 `save_reviewed`、`create_bundle_masters`、`create_missing_sets`（`requireExportRole`） | ✗ | ✓ | ✓ |
| Field Prompt Manager：打开/查看 | ✗ | ✓（只读） | ✓ |
| Field Prompt Manager：保存/发布/回滚/丢弃 | ✗ | ✗ | ✓ |
| Photo Upload to Cloud（`r2-upload`） | ✓ | ✓ | ✓ |
| Listing Requirements | ✓ | ✓ | ✓ |
| Accounts（`admin-users`） | ✗ | ✗ | ✓ |

> 账号页里的角色对照表（"What each role can do"）是**参考说明**，服务端才是真实闸门；其中仍写着已删除的功能，**页面表格已过时**，以本表为准（可顺手清理）。

## 4. 账号管理（`admin-users`）

- `create`：建 Auth 用户（Admin API，需 service key）+ `app_users` 行；`update`：改 `display_name`、`role`（只能在 reviewer/editor 间）、`active`；`delete`：删非 admin 账号；`reset_password`。
- **admin 行不能在页面里改角色/启用状态/删除**（想改 admin 必须直接在 Supabase 里改）；不能在页面里授予 admin。这是故意的"防自我锁死"。
- 函数每次调用先验证调用者是 `active` 的 `admin`，包括已登录的 editor/reviewer 一律拒绝。

## 5. 通用适配点

| 可复用件 | 说明 |
|---|---|
| **"Auth 管身份、一张 `app_users`（role, active）管权限、函数里统一 `callerRole`"** | 最小可用的 RBAC；每个函数 20 行就能复制；"停用账号"= `active=false` 即时生效，无需吊销 JWT |
| 角色分级用"最低角色"表达（`requireAnyRole / EditorUp / Admin / ExportRole`） | 比散落的 if 好维护 |
| 受保护的 admin 行 | 防止通过页面把最后一个 admin 降级 |
| 预填邮件申请账号 | 无自助注册时的最低成本"开通流程" |

## 6. 已知问题 / 待办

- 数据库层的 RLS 策略会查 `app_users`（不是"任何登录账号都能写"），2026-11-24 又收紧过：`diag` 动作删除、`process` 只认内部调用、reviewer 不能再直接改生成结果（`sql/179`）；公开注册按用户决定保留。完整清单见 `01b-supabase-reference.md` §5、§8。
