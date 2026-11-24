// Guided tour of Copy Table (engine: /export-template/tour.js).
// A step whose target is not on screen is skipped (no batch loaded yet, no cell selected, a reviewer who cannot approve ...).
// The page's helpers put it in the state a step needs: pick() selects a cell, panel() opens the side panel on it.
const SEC = {
  open: { zh: '打开批次', en: 'Open a batch' },
  table: { zh: '看表格', en: 'Read the table' },
  act: { zh: '处理格子', en: 'Work on a cell' },
  done: { zh: '批准和导出', en: 'Approve and export' },
}

export function makeSteps({ pick, panel, reset }) {
  return [
    {
      section: SEC.open, target: '#mp', enter: reset,
      title: { zh: '先选平台和批次', en: 'Pick a marketplace and a batch' },
      body: {
        zh: '<p>平台只有 Wholesale、Wayfair、Home Depot、Amazon、Overstock、Walmart。旁边的<b>创建人</b>可以只看某个人开的批次，没记录创建人的旧批次在「未记录」里。</p><p>然后在批次下拉里选一个，表格就出来了。</p>',
        en: '<p>The marketplaces are Wholesale, Wayfair, Home Depot, Amazon, Overstock and Walmart. <b>Created by</b> next to it shows only the batches one person started; older batches with no recorded creator are under “Unknown”.</p><p>Then pick a batch in the next list and the table appears.</p>',
      },
    },
    {
      section: SEC.open, target: '#newBatch',
      title: { zh: '也可以直接开新批次', en: 'Or start a new batch right here' },
      body: {
        zh: '<p>点<b>＋ 新批次</b>，表格变成一张空白表：从 Excel 复制一列型号，点第一格粘贴，或一格一格输入（重复的会划掉）。选好平台后点<b>生成</b>。</p><p>生成开始后，表格里的行会随着完成一行一行填上，没生成出来的会写明原因。不用离开这个页面。</p>',
        en: '<p>Click <b>+ New batch</b> and the table becomes a blank sheet: copy a column of model numbers from Excel and paste into the first cell, or type them one by one (duplicates are struck out). Pick a marketplace and click <b>Generate</b>.</p><p>Once it runs, the rows fill in as each one finishes, and a model that could not be generated says why. You never leave this page.</p>',
      },
    },
    {
      section: SEC.open, target: '#chips',
      title: { zh: '三种状态', en: 'Three states' },
      body: {
        zh: '<p><b>待审</b>是默认；<b>已批准</b>的文案会进入导出；<b>退回</b>是要改的，可以写原因。</p><p>点标签只看那一种，再点一次取消。旁边的开关可以只看有未解决备注的行。</p>',
        en: '<p><b>Pending</b> is the default; the copy of <b>Approved</b> rows goes into the exports; <b>Returned</b> rows need changes, with a reason.</p><p>Click a tag to see only that state, click again to clear it. The checkbox next to it shows only rows with open notes.</p>',
      },
    },
    {
      section: SEC.table, target: '#grid',
      title: { zh: '一行一个型号', en: 'One row per model' },
      body: {
        zh: '<p>左边依次是<b>照片</b>（点一下放大）、<b>型号</b>和<b>审核状态</b>，这三列横向滚动时不动。再往右是每个字段：产品名称、亮点、产品描述、卖点。</p><p>格子里的 HTML 只显示文字；<b>已改</b>、<b>重生成</b>是这个格子被人改过或重新生成过，<b>⚑ 数字</b>是未解决的备注。</p>',
        en: '<p>On the left are the <b>photo</b> (click to enlarge), the <b>model</b> and the <b>review state</b>; they stay put when you scroll sideways. Then one column per field: product name, highlight, description, feature bullets.</p><p>HTML in a cell is shown as plain text. <b>edited</b> and <b>regenerated</b> mean a person changed the cell or it was regenerated; <b>⚑ number</b> is the open notes.</p>',
      },
    },
    {
      section: SEC.table, target: '#colsBtn',
      title: { zh: '选择要看的列', en: 'Choose the columns you see' },
      body: {
        zh: '<p>点<b>「列」</b>可以显示或隐藏每一列，选择会记在这台电脑上。<b>失败的行</b>在「状态」列里用一句话写出原因。</p><p>默认隐藏、可以打开的：<b>HTML 格式</b>（固定文字 + HTML + 描述 + 卖点）、<b>要点 1、2、3…</b>（卖点拆成独立的列，可以单独改）。editor 和 admin 还能打开<b>提示词</b>列，看当时发给 AI 的内容和它的回答。</p>',
        en: '<p><b>Columns</b> shows or hides each column; your choice is remembered on this computer. <b>A failed row</b> gives its reason in one line in the “State” column.</p><p>Hidden by default and ready to switch on: <b>HTML format</b> (fixed words + HTML + description + bullets) and <b>Bullet 1, 2, 3…</b> (the feature bullets as separate columns you can edit one by one). Editors and admins can also switch on the <b>prompt</b> columns to see what was sent to the AI and what it answered.</p>',
      },
    },
    {
      section: SEC.act, target: '#fab', enter: pick,
      title: { zh: '选中格子，旁边出现 4 个按钮', en: 'Select a cell: four buttons appear' },
      body: {
        zh: '<p>从左到右：<b>批准</b>、<b>退回</b>、<b>重新生成</b>、<b>备注</b>。它们作用于选中格子所在的行或格子；拖选多个格子，就一起处理。</p><p>被选中格子所在行的型号会高亮，列标题也会。</p>',
        en: '<p>Left to right: <b>approve</b>, <b>return</b>, <b>regenerate</b>, <b>note</b>. They act on the row or the cell you selected; drag over several cells to handle them together.</p><p>The model of the selected row is highlighted, and so is the column header.</p>',
      },
    },
    {
      section: SEC.act, target: '#panel', enter: panel,
      title: { zh: '右边的详情面板', en: 'The detail panel' },
      body: {
        zh: '<p>点 ✎ 备注就会打开它。能做的事：改文字并保存、<b>放回 AI 原文</b>、写备注或打标记（待确认、事实不对、太长……）、重新生成、看这个格子的历史版本。</p><p>双击表格里的格子也能直接改字，改过的每个版本都留着。</p>',
        en: '<p>The note button opens it. You can edit and save the text, <b>put back the AI original</b>, add a note or a flag (needs checking, wrong facts, too long ...), regenerate, and see the cell’s history.</p><p>Double-clicking a cell edits it in place too; every version is kept.</p>',
      },
    },
    {
      section: SEC.act, target: '#rnote', enter: panel,
      title: { zh: '带要求重新生成', en: 'Regenerate with a request' },
      body: {
        zh: '<p>在这里写这一次的额外要求，比如「更短一点」。这个格子上所有<b>未解决的备注</b>会一起交给 AI，成功后自动标成已解决。</p><p>生成中的格子会有转圈和光带，完成时闪一下绿色。重新生成只有 editor 和 admin 能用。</p>',
        en: '<p>Write an extra request for this run, such as “shorter”. All <b>open notes</b> on the cell go to the AI too and are marked resolved when it succeeds.</p><p>A cell being generated shows a spinner and a sweeping light, and flashes green when done. Only editors and admins can regenerate.</p>',
      },
    },
    {
      section: SEC.done, target: '.bar.actions', enter: reset,
      title: { zh: '批量处理', en: 'Handle many at once' },
      body: {
        zh: '<p>按钮上的数字是选中的数量：<b>重新生成</b>（格子，一次最多 12 个）、<b>退回</b>、<b>批准</b>（行）。<b>批准全部待审</b>批准当前显示的所有待审行，会先让你确认。</p><p>已批准的行如果又被改了，会自动退回待审，要重新批准。</p>',
        en: '<p>The number on a button is how many are selected: <b>Regenerate</b> (cells, up to 12 at a time), <b>Return</b> and <b>Approve</b> (rows). <b>Approve all pending</b> approves every pending row shown, after you confirm.</p><p>An approved row that is changed goes back to pending and needs approving again.</p>',
      },
    },
    {
      section: SEC.done, target: '#expBtn',
      title: { zh: '导出 CSV', en: 'Export CSV' },
      body: {
        zh: '<p>左边的下拉决定导出什么：<b>只导出已批准</b>（默认）或<b>导出全部</b>。文件里是修改后的文案，并带一列「Review Status」。</p>',
        en: '<p>The list next to it decides what goes in: <b>Approved only</b> (the default) or <b>Export all</b>. The file holds the copy as edited, with a “Review Status” column.</p>',
      },
    },
  ]
}
