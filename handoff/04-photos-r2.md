# 04 · 照片（Photo Upload to Cloud / R2）

> **一句话**：产品照片只存在 Cloudflare R2；用户把整个照片文件夹拖进页面，系统按"路径规则"识别型号，浏览器直传 R2，库里只记 key。生成文案时按规则挑一张（套装没有自己的照片就用组件的照片）发给 AI；导出图片链接清单时给公开链接。

## 1. 位置

| 项 | 值 |
|---|---|
| 页面 | `https://ai.homelegance.work/r2-upload/`（`web/r2-upload/index.html`）；首页"Shared product data → Photo Upload to Cloud"，所有登录账号可用 |
| 后端 | Edge Function `r2-upload`（动作 `check` / `start` / `done` / `list` / `batches` / `export`） |
| 表 | `r2_media_files`（2139 行，2026-11-24：walmart 974 个文件/96 个型号、walmart-upload 651/90、wholesale 514/514；`r2_key`、`model_number`、`file_name`、`size_bytes`、`content_type`、`marketplace`、`batch_id`、`uploaded_by/at`）、`r2_upload_batches`（26 次上传；batch id 就是页面显示的批次号） |
| 函数 | `r2_photo_key(model)`、`product_image_urls(product_id)`、`r2_public_url(key)`、`r2_url_encode`、`photo_priority(file_name)`、`r2_recent_batches` |
| 迁移 | `sql/100`、`102`（批次）、`119`（生成用照片）、`157`（图片链接改读 R2）、`158`（清空旧网站图片） |
| 公开域名 | `https://images.homelegance.work`（`app_settings.r2_image_base`）；Cloudflare 图片缩放走 `/cdn-cgi/image/width=…,height=…,fit=…,format=…/<key>` |

![上传页](images/03-r2-upload.jpg)
![导出链接](images/03b-r2-export-urls.jpg)

## 2. 技术框架：浏览器直传，函数只签名

1. **check**：页面把整个文件夹每个文件的相对路径+大小发给函数；函数逐个按"路径规则"校验（见 §3），通过的返回 **1 小时有效的 presigned PUT URL**，不通过的带原因返回（**不上传**）。
2. 浏览器用 PUT 直接把文件传到 R2；**对象 key = 你拖进来的路径**（文件夹结构原样保留，同 key 直接覆盖）。字节**不经过**函数。
3. **done**：页面汇报已传的 key；函数对每个 key 做 presigned **HEAD**（确认存在且大小一致）后才写 `r2_media_files`，防止假汇报。
4. **start**/**done** 配对：一次文件夹上传 = 一个批次（`r2_upload_batches`），`done` 把本次所有行盖上批次号。
5. **list / batches / export**：最近批次和文件；**export** 把链接按型号分组返回（按粘贴的型号，或按某个批次），页面转成 CSV（"Export URLs"标签）。

机密（Edge Function secrets）：`R2_ACCOUNT_ID`、`R2_ACCESS_KEY_ID`、`R2_SECRET_ACCESS_KEY`、`R2_BUCKET`、可选 `R2_PUBLIC_BASE`、`R2_IMAGE_RESIZE`（"1" 才使用缩放链接）。

## 3. 路径规则（页面顶部也有说明）

- 先在页面里选 **Marketplace**：`walmart`、`wholesale`，或临时的 `walmart-upload`（规则同 walmart，存在单独的 r2.dev 桶）。
- **第一级文件夹必须正好是该小写名字**（`walmart/…`），桶根目录不允许出现别的东西。中间文件夹随意。
- 型号从不同位置取：

| 文件 | 型号来自 | 例子 |
|---|---|---|
| `.jpg/.jpeg`（walmart） | **直接包含它的文件夹名** | `walmart/9717/9717DBR-1SW/210S9717DBR-1SW_1.jpg` → `9717DBR-1SW` |
| `.jpg`（wholesale） | 直接放在 `wholesale/` 下，文件名 `<型号>_<序号>.jpg` | `wholesale/8429BE-1_1.jpg` → `8429BE-1`（开头的 `210S` 会被容忍并丢掉） |
| `.pdf`（装配说明，"ai"） | 文件名 | `walmart/ai/5909S.pdf` → `5909S` |
| `.mp4`（视频） | 文件名 | `walmart/videos/5909S.mp4` → `5909S` |
| `walmart/videos/` 里的 `.jpg`（视频缩略图） | 文件名 | `walmart/videos/5909S.jpg` → `5909S` |

- 型号**不会**校验是否存在于 `product_info_master`：按写的算（转大写，库里有就用库里的写法），导出时按它匹配。唯一被拒的是模板示例名 `0000AA-…`。
- 路径/库里同路径覆盖；单次上传最大 7 GB（页面限制），函数另限每个文件：照片 50 MB、PDF 100 MB、视频 2 GB，每次 `check` 最多 300 个文件（页面自动分批）；上传只接受 `.jpg`/`.jpeg`/`.pdf`/`.mp4`（传不上 `.png`）；文件名里的 `*` 在路径里常写成 `#`（Windows 不允许 `*`），型号匹配时按库里写法还原（页面截图里的 `AI_210S8315#SCPW.pdf`）。
- 页面有 **"Download template folder"**：下载一个示范目录结构。

## 4. 生成时怎么用照片（`listing-api`）

- `wf2_next_items` 返回每个条目的 `photo_key = r2_photo_key(model)`：**只从 `wholesale` 文件夹取 `.jpg/.jpeg/.png`**，按 `photo_priority(file_name)` 排序（优先级 1 无背景侧面 `_nobg_side` → 2 无背景正面 `_nobg_front` → 其他 `_nobg*`/`_angle`/`_front`/`_side`…；swatch/detail/pillow/finish/thumbnail 等细节图**排到最后**（按 50 算）——但只有细节图时仍会被选到，并没有被排除），同优先级取 `uploaded_at` 最新的一张。
- 套装：**有自己的照片就只发自己的**；没有就发它的组件照片（`component_photos`，SQL 里取最多 6 个，代码里再限 `MAX_PIECE_PHOTOS=4`），并在用户消息里附上"第几张是哪一件（x数量）"的标签（`withPhotoLabels`）。
- 发送方式：`r2ResizeUrl(key)` = `images.homelegance.work/cdn-cgi/image/width=1024,height=1024,fit=scale-down,format=jpeg/<key>`；函数自己抓取（8 秒超时），小于 4 MB 的原样转成 `data:` URL，大图用 `imagescript` 缩到 1024、JPEG 70——**不把裸链接交给 OpenAI**（OpenAI 自己抓 2–7 MB 的图经常超时，真发生过）。抓不到图不会让条目失败，只是不带图。
- 每个字段可配：**是否看图**（`never` / `first try only` / `every time`，对应 `image_attempts`/`plan_image_attempts`）。字段要求"必须带图"（"Always attach"）而这个型号没有照片时，该字段**报错** "no product photo in R2 and Call 1 photo is Always attach"（环境变量 `PHOTO_REQUIRED` 默认开）。这是**目前最大的失败来源之一**：只有 472 个产品有可用照片（总共 5697 个，2026-11-24）。
- Field Prompt Manager 的"Test"只用该型号**自己的**照片（不用组件照片）。

## 5. 其他用到照片的地方

- **需要图片链接的地方**（批次字段值等；已搁置的模板导出也用它）：用 `product_image_urls(product_id)`：优先 `walmart` 文件夹的 jpg/png（按文件名里的 `_N` 排序，同名文件去重取最新），没有才用 `wholesale` 的。链接 = `r2_image_base` + 编码后的 key。
- **Copy Table 的照片列**：`photo_url`（160×160 缩略图）、`photo_big`（1200，查看器），用 `r2_photo_key`。
- 旧的网站图片：`product_assets` 7 万条已清空并删表；Dropbox 链接（`dropbox_media_links`）是另一个独立工具，不参与生成。

## 6. 使用流程

1. 在照片所在电脑上按规则整理文件夹（`wholesale/` 下放 `<型号>_<n>.jpg` 最省事）。
2. 打开页面 → 选 Marketplace → 把文件夹拖进虚线框（或"Choose a folder"）。
3. 页面先 check：不合规的文件列出原因（不会传）；合规的并发直传 R2。
4. 传完页面显示本批的型号数/文件数；"Last uploaded photos" 列出刚传的文件和公开链接。
5. 需要链接清单：切到 **Export URLs** 标签，按批次或按型号导出 CSV。

## 7. 特别点 / 用户的要求

- **图片只用 R2，不再要 catalog 的照片**（2026-11-23 用户定）。
- 生成要看图是因为 prompt 里写了"只用图片里可见的外观细节"（visual_identity 等）；没有图就没有这部分信息。
- 照片覆盖面是质量瓶颈：需要持续往 `wholesale/` 补照片；补上之后不需要改任何配置，下次生成自动用上。

## 8. 通用适配点

| 可复用件 | 说明 |
|---|---|
| "签名 URL + 浏览器直传 + 事后 HEAD 校验再入库" | 任何大文件上传都适用，函数零带宽；校验防假汇报 |
| 路径即语义（第一级文件夹 = 渠道，型号取自固定位置） | 用文件系统结构替代元数据表单，操作者零学习成本 |
| `photo_priority(file_name)` 文件名打分 | 通用的"从一堆图里挑主图"规则，改正则即可适配别的命名习惯 |
| 发给 AI 前先缩图、转 data URL | 任何多模态调用都应该这么做 |

## 9. 已知问题

- `walmart-upload` 是临时桶，目前仍有 90 个型号在里面。
- 生成用图**只看 `wholesale/` 文件夹**；walmart 文件夹的图只用于 `product_image_urls` 给出的图片链接。若想让生成也用 walmart 图，要改 `r2_photo_key`。
- 页面只能登录后使用；resize 链接依赖 Cloudflare Transformations 开启和 `R2_IMAGE_RESIZE=1`。
