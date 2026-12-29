'use strict';

/* ============================================================================
 * Tabbed Blocks — Morz Native (v0.1.0, ctx.markdown.codeBlock + 宿主渲染接口 + 标签栏管理)
 * ----------------------------------------------------------------------------
 * v0.1.0：首次公开发布；对应本地迭代版本 5.4.1。
 * v5.4.1：精简命令集，移除面向开发者的「诊断标签块」与一次性的「插入示例」，
 *   改为「插入标签组」（空白骨架）与「修复被截断的标签组围栏」（按需出现），
 *   并在截断警告横幅里提供一键修复按钮。
 * v5.4.0：交互分层，消除「切换 / 拖拽 / 实时写回源码」手势杂揉：
 *   单击标签只做纯 UI 切换；写回类操作需显式开启「✎ 编辑」模式，
 *   或用可配置的修饰键快捷触发（默认 Ctrl+点击改名、Shift+点击拖拽）。
 *   取消 75ms 长按定时器；编辑态按文档路径记忆，写回重绘后不丢失。
 * v5.3.0：补齐 workspace 权限（ctx.active 所需）、诊断命令改用 CommonMark
 *   围栏切分（与宿主及 findTabBlocks 一致）、回退渲染器先转义 HTML 防注入。
 * v5.2：标签栏管理（新增 / 双击改名 / 双击删除 / 长按拖动排序）。所有操作
 *   回写源 Markdown：重新序列化 @tab 块并通过 ctx.active.replaceRange 单次替换，
 *   Ctrl+Z 一步撤销；导出模式与只读文档下自动禁用。
 * v5.0：Morz 0.3.20+（SDK v1.29）提供 ctx.markdown.render()，本插件改为
 *   优先把每个 tab 的内容交给宿主完整 Markdown 管线渲染 —— 代码块自动换成
 *   宿主 .md-code-embed 组件（语法高亮/行号/语言徽标/复制按钮/主题全部与正文
 *   一致），标题/列表/表格/引用也一并由宿主渲染。旧宿主无 render() 时回退到
 *   v4.5 自造渲染器（highlightCode + CSS counter 行号），保证平滑迁移。
 * ----------------------------------------------------------------------------
 * 语法（整个标签组包在 4 反引号围栏里 —— CommonMark 规定：外层围栏的反引号
 * 数量必须大于内层围栏，否则块内第一个 ``` 会直接闭合外层围栏，标签组被
 * 截断。所以外层必须写 ````tab，内层才允许出现普通 ```js 围栏）：
 *   ````tab
 *   @tab JavaScript
 *   ```js
 *   console.log("hello");
 *   ```
 *   @tab Python
 *   ```python
 *   print("hello")
 *   ```
 *   @/tabs
 *   ````
 *
 * 设计：
 *   v3 曾用 MutationObserver 监听 document.body 并替换宿主渲染出的
 *   @tabs DOM —— 违反 Morz 硬约束（禁止 .view-content / .cm-* 全局 DOM
 *   补丁），且与宿主渲染管线打架。v4 改为注册 tab 代码块：宿主把
 *   ````tab ```` 围栏交给本 handler，handler 解析 @tab 声明并渲染标签组件。
 *   v4.1 修复：外层围栏升级为 4 反引号（v4 用 3 反引号时，宿主按 CommonMark
 *   切围栏会把块内第一个 ```js 当作外层围栏的结束符，标签组被截断、
 *   代码块渲染不出来）；并对被截断的残留 source 渲染防御提示。
 * ========================================================================== */

/* ==========================================================================
 * Markdown 渲染（覆盖围栏代码块 + 常见 inline / 块级语法）
 * ======================================================================== */

function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// 仅用于 HTML 属性值（链接 href / img src）：调用前文本已由 escapeHtml 转义过 & < >，
// 这里补转义双引号，防止 Markdown 链接地址提前闭合属性。
function escapeAttr(s) {
  return String(s).replace(/"/g, '&quot;');
}

/* ==========================================================================
 * 轻量语法高亮（无外部依赖，单遍正则覆盖常见语言）
 * 输入为已 HTML 转义的代码文本，输出带 <span class="mz-hl-*"> 的高亮 HTML。
 * 匹配顺序：注释 → 字符串 → 关键字 → 常量 → 数字 → 类型名 → 函数名
 * ======================================================================== */

function highlightCode(escapedCode, lang) {
  // 语言无关的通用模式（覆盖 JS/TS/Python/Java/Go/Rust/C/C++/SQL/Bash 等）
  const kw = [
    // JS/TS
    'const','let','var','function','return','if','else','for','while','do',
    'switch','case','break','continue','new','this','class','extends','super',
    'import','export','from','default','async','await','try','catch','finally',
    'throw','typeof','instanceof','in','of','void','delete','yield','static',
    'get','set','interface','type','enum','namespace','declare','abstract',
    'readonly','public','private','protected','implements','as','satisfies',
    // Python
    'def','elif','lambda','None','True','False','and','or','not','pass',
    'raise','with','as','global','nonlocal','assert','del','is','match',
    // Go
    'go','defer','chan','select','map','range','struct','package',
    // Rust
    'fn','mut','struct','impl','trait','use','mod','crate','self','Self',
    'where','ref','move','box','dyn','unsafe','extern','loop',
    // Java
    'synchronized','native','strictfp','transient','volatile','instanceof',
    // C/C++
    'sizeof','typedef','union','register','goto','auto','inline','restrict',
    // SQL
    'SELECT','FROM','WHERE','INSERT','UPDATE','DELETE','CREATE','TABLE',
    'INDEX','VIEW','JOIN','LEFT','RIGHT','INNER','OUTER','ON','GROUP','BY',
    'ORDER','HAVING','LIMIT','OFFSET','UNION','ALL','DISTINCT','AS','AND',
    'OR','NOT','NULL','IS','IN','EXISTS','BETWEEN','LIKE','CASE','WHEN',
    'THEN','ELSE','END','ASC','DESC','NULLS','FIRST','LAST','WITH','RECURSIVE',
    // Bash
    'fi','then','esac','done','exit','echo','cd','ls','cp','mv','rm','cat',
    'grep','sed','awk','find','xargs','sudo','apt','npm','pip','git',
  ];
  const kwRe = new RegExp('\\b(' + kw.join('|') + ')\\b', 'g');

  // 合并正则：注释 | 字符串 | 关键字 | 常量 | 数字 | 类型名 | 函数调用
  // 注意：输入已 HTML 转义，所以 & < > 已变成 &amp; &lt; &gt;
  const re = new RegExp(
    [
      // 注释：JS/C/Java 行注释、块注释、Python/Shell # 注释、HTML <!-- -->
      '(\\/\\/[^\\n]*|\\/\\*[\\s\\S]*?\\*\\/|\\/\\*[^]*?[^/]\\*\\/|#[^\\n]*|<!--[\\s\\S]*?-->)',
      // 字符串：双引号、单引号、模板字符串（含转义）
      '("(?:[^"\\\\]|\\\\.)*"|\'(?:[^\'\\\\]|\\\\.)*\'|`(?:[^`\\\\]|\\\\.)*`)',
      // 关键字
      kwRe.source,
      // 常量
      '\\b(true|false|null|undefined|None|True|False|nil|NaN|Infinity|NULL)\\b',
      // 数字（含十六进制/浮点）
      '\\b(0[xX][0-9a-fA-F]+|\\d+\\.?\\d*(?:[eE][+-]?\\d+)?)\\b',
      // 类型名：大写开头（Java/TS class、C struct 等）
      '\\b([A-Z][a-zA-Z0-9_]*)\\b',
      // 函数调用：小写标识符后跟 (
      '\\b([a-z_][a-zA-Z0-9_]*)\\s*(?=\\()',
    ].join('|'),
    'g'
  );

  return escapedCode.replace(re, (match, comment, string, keyword, constant, number, type, func) => {
    if (comment) return `<span class="mz-hl-comment">${comment}</span>`;
    if (string) return `<span class="mz-hl-string">${string}</span>`;
    if (keyword) return `<span class="mz-hl-keyword">${keyword}</span>`;
    if (constant) return `<span class="mz-hl-constant">${constant}</span>`;
    if (number) return `<span class="mz-hl-number">${number}</span>`;
    if (type) return `<span class="mz-hl-type">${type}</span>`;
    if (func) return `<span class="mz-hl-func">${func}</span>`;
    return match;
  });
}

function extractFences(text) {
  const placeholders = [];
  // 容忍缩进围栏（标签内容嵌在列表/引用里时常被缩进）；
  // 闭栏允许与开栏不同的缩进。
  const re = /^([ \t]*)(`{3,}|~{3,})[ \t]*([^\n`]*)\n([\s\S]*?)\n[ \t]*\2[ \t]*$/gm;
  let html = text.replace(re, (_, indent, fence, info, body) => {
    const lang = (info || '').trim().split(/\s+/)[0] || '';
    const cls = lang ? ` class="language-${escapeHtml(lang)}"` : '';
    const tok = `\u0000${placeholders.length}\u0000`;
    // 语言做成可见徽标（class 本身不可见，用户看不到写的是什么语言）
    const badge = lang
      ? `<span class="mz-code-lang">${escapeHtml(lang)}</span>`
      : '';
    // 每行包 span + CSS counter 行号（仿宿主正常代码块的行号列）
    // 先对整段代码做语法高亮，再按行拆分包 mz-code-line
    const highlighted = highlightCode(escapeHtml(body), lang);
    const codeLines = highlighted.split('\n')
      .map((l) => `<span class="mz-code-line">${l || ' '}</span>`)
      .join('');
    placeholders.push(
      `<div class="mz-code">${badge}<pre><code${cls}>${codeLines}</code></pre></div>`
    );
    return tok;
  });
  return { placeholders, html };
}

function renderInline(text) {
  const codes = [];
  // 先转义原始文本再套 inline 规则：标签里的 HTML 不会被当作真实 DOM 注入，
  // 下面生成的 <del>/<strong>/<em>/<img>/<a> 是唯一白名单标签。
  // 行内代码用 \u0001 占位符隔离，避免其中的 * / _ / [ ] 被后续规则误匹配。
  let s = escapeHtml(text).replace(/`([^`]+)`/g, (_, c) => {
    const tok = `\u0001${codes.length}\u0001`;
    codes.push(`<code>${c}</code>`);
    return tok;
  });
  s = s.replace(/~~([^~]+)~~/g, '<del>$1</del>');
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/__([^_]+)__/g, '<strong>$1</strong>');
  s = s.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>');
  s = s.replace(/(^|[^_])_([^_\n]+)_(?!_)/g, '$1<em>$2</em>');
  s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_, alt, url) => `<img src="${escapeAttr(url)}" alt="${escapeAttr(alt)}">`);
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, url) => `<a href="${escapeAttr(url)}">${label}</a>`);
  s = s.replace(/&lt;(https?:\/\/[^&>\s]+)&gt;/g, (_, url) => `<a href="${escapeAttr(url)}">${escapeAttr(url)}</a>`);
  s = s.replace(/\u0001(\d+)\u0001/g, (_, i) => codes[+i]);
  return s;
}

function renderBlockquote(lines) {
  const innerLines = lines.map((l) => l.replace(/^>\s?/, ''));
  return `<blockquote>${renderMarkdown(innerLines.join('\n'))}</blockquote>`;
}

function renderList(items, ordered) {
  const tag = ordered ? 'ol' : 'ul';
  const lis = items.map((it) =>
    `<li>${renderInline(it.replace(/^\s{2,}/gm, ' '))}</li>`);
  return `<${tag}>${lis.join('')}</${tag}>`;
}

function renderTable(lines) {
  const rows = lines.map((l) =>
    l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|'));
  const head = rows[0];
  const body = rows.slice(2);
  const align = rows[1].map((c) => {
    const s = c.trim();
    const L = s.startsWith(':');
    const R = s.endsWith(':') && s.length > 1;
    if (L && R) return 'center';
    if (R) return 'right';
    if (L) return 'left';
    return '';
  });
  const th = head.map((h, i) => {
    const a = align[i] ? ` style="text-align:${align[i]}"` : '';
    return `<th${a}>${renderInline(h.trim())}</th>`;
  }).join('');
  const trs = body.map((row) => {
    const td = row.map((c, i) => {
      const a = align[i] ? ` style="text-align:${align[i]}"` : '';
      return `<td${a}>${renderInline(c.trim())}</td>`;
    }).join('');
    return `<tr>${td}</tr>`;
  }).join('');
  return `<table><thead><tr>${th}</tr></thead><tbody>${trs}</tbody></table>`;
}

function renderMarkdown(text) {
  const { placeholders, html: fencedReplaced } = extractFences(String(text || ''));
  const lines = fencedReplaced.replace(/\r\n?/g, '\n').split('\n');
  const blocks = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();
    if (trimmed === '') { i++; continue; }
    if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(trimmed)) { blocks.push('<hr>'); i++; continue; }
    if (/^\u0000\d+\u0000$/.test(trimmed)) {
      blocks.push(placeholders[+trimmed.replace(/\u0000/g, '')]); i++; continue;
    }
    const h = trimmed.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (h) {
      blocks.push(`<h${h[1].length}>${renderInline(h[2])}</h${h[1].length}>`); i++; continue;
    }
    if (/^>\s?/.test(line)) {
      const buf = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) { buf.push(lines[i]); i++; }
      blocks.push(renderBlockquote(buf)); continue;
    }
    if (trimmed.startsWith('|') && i + 1 < lines.length && /^\s*\|?\s*:?-+/.test(lines[i + 1])) {
      const buf = [];
      while (i < lines.length && lines[i].trim().startsWith('|')) { buf.push(lines[i]); i++; }
      blocks.push(renderTable(buf)); continue;
    }
    if (/^\s*[-*+]\s+/.test(line)) {
      const items = []; let cur = null;
      while (i < lines.length) {
        const m = lines[i].match(/^(\s*)[-*+]\s+(.+)$/);
        if (m) { if (cur) items.push(cur); cur = m[2]; i++; }
        else if (cur && /^\s{2,}\S/.test(lines[i])) { cur += '\n' + lines[i].trimStart(); i++; }
        else break;
      }
      if (cur) items.push(cur);
      blocks.push(renderList(items, false)); continue;
    }
    if (/^\s*\d+\.\s+/.test(line)) {
      const items = []; let cur = null;
      while (i < lines.length) {
        const m = lines[i].match(/^\s*\d+\.\s+(.+)$/);
        if (m) { if (cur) items.push(cur); cur = m[1]; i++; }
        else if (cur && /^\s{2,}\S/.test(lines[i])) { cur += '\n' + lines[i].trimStart(); i++; }
        else break;
      }
      if (cur) items.push(cur);
      blocks.push(renderList(items, true)); continue;
    }
    // 缩进代码块（CommonMark：行首 4 空格缩进）—— 标签内容里写代码时
    // 用缩进而不是围栏：块内没有反引号行，宿主无论按 CommonMark 还是
    // 简单解析器切外层围栏都切不断，3 反引号外层也完整传给 handler。
    if (/^(    |\t)\S/.test(line)) {
      const buf = [];
      while (i < lines.length && /^(    |\t)/.test(lines[i])) { buf.push(lines[i]); i++; }
      const code = buf.map((l) => l.replace(/^(    |\t)/, '')).join('\n');
      blocks.push(`<pre><code>${escapeHtml(code)}</code></pre>`);
      continue;
    }
    const buf = [];
    // 段落收集到缩进行即停（CommonMark：缩进代码块中断段落），
    // 把缩进行留给下面的缩进代码块分支处理。
    while (i < lines.length && lines[i].trim() !== '' && !/^(    |\t)/.test(lines[i])) { buf.push(lines[i]); i++; }
    const hasFence = buf.some((l) => /\u0000/.test(l));
    if (hasFence) {
      blocks.push(buf.join('\n').split(/\n+/).map((p) => {
        if (/^\u0000\d+\u0000$/.test(p.trim())) return placeholders[+p.trim().replace(/\u0000/g, '')];
        return `<p>${renderInline(p)}</p>`;
      }).join(''));
    } else {
      blocks.push(`<p>${renderInline(buf.join(' '))}</p>`);
    }
  }
  return blocks.join('\n');
}

/* ==========================================================================
 * 面板内容渲染：宿主优先（SDK v1.29）+ 旧宿主回退
 * ======================================================================== */

// 从 meta 推导宿主渲染需要的 mode（editor / export）
function renderMode(meta) {
  return meta && meta.mode === 'export' ? 'export' : 'editor';
}

/**
 * 把一个 tab 的内容渲染进 panel 容器。
 * - Morz 0.3.20+（SDK v1.29）：ctx.markdown.render(markdown, { mode }) 存在时，
 *   整段交给宿主完整 Markdown 管线渲染：围栏代码块自动换成宿主 .md-code-embed
 *   组件（高亮/行号/语言徽标/复制按钮/主题与正文完全一致），标题/列表/表格/
 *   引用也一并由宿主渲染。该方法可能返回 Promise，必须 await。
 * - 旧宿主：回退到 v4.5 自造渲染器（renderMarkdown + highlightCode + CSS 行号）。
 * 注：宿主 render 不递归执行插件代码块（如嵌套 ```tab），tab 内容里本就不会嵌套 tab。
 */
async function renderPanelContent(panel, content, ctx, meta) {
  const mode = renderMode(meta);
  const md = ctx && ctx.markdown;
  if (md && typeof md.render === 'function') {
    try {
      const node = await md.render(content, { mode });
      if (node && typeof node === 'object') {
        panel.appendChild(node);
      } else {
        // 极端情况：宿主返回字符串/空，退化成 innerHTML
        panel.innerHTML = node == null ? '' : String(node);
      }
      return 'host';
    } catch (_) {
      // 宿主渲染异常（如语言包加载失败）：不让整个块崩掉，回退自造渲染器
      panel.innerHTML = renderMarkdown(content);
      return 'host-fallback';
    }
  }
  // 旧宿主回退：剥首尾空行但不 trim()（trim 会剥掉代码缩进）
  panel.innerHTML = renderMarkdown(content.replace(/^\n+/, '').replace(/\n+$/, '\n'));
  return 'legacy';
}

/* ==========================================================================
 * 设置项：标签外观（宿主自动生成表单，值映射为 CSS 变量）
 * ======================================================================== */

// 设置键 → CSS 自定义属性名。颜色字段是 text 类型（SDK 无 color 类型），
// 用户填 CSS 颜色值（如 #e6edf3 / var(--text-primary) / rgba(...)）。
const STYLE_SETTINGS = [
  { key: 'labelIdleColor',   label: '标签文字（未选中）', en: 'Label text (idle)',        type: 'text',    cssVar: '--mz-label-idle',     ph: '留空用主题默认' },
  { key: 'labelIdleBg',      label: '标签底色（未选中）', en: 'Label background (idle)',  type: 'text',    cssVar: '--mz-label-idle-bg',  ph: '留空用主题默认' },
  { key: 'labelActiveColor', label: '标签文字（选中）',   en: 'Label text (active)',      type: 'text',    cssVar: '--mz-label-active',   ph: '留空用主题默认' },
  { key: 'labelActiveBg',    label: '标签底色（选中）',   en: 'Label background (active)',type: 'text',    cssVar: '--mz-label-active-bg',ph: '留空用主题默认' },
  { key: 'accentColor',      label: '强调色（选中下划线）', en: 'Accent (active underline)',type: 'text',   cssVar: '--mz-accent',         ph: '如 #0969da' },
  { key: 'barBg',            label: '标签栏背景',        en: 'Tab bar background',       type: 'text',    cssVar: '--mz-bar-bg',         ph: '留空用主题默认' },
  { key: 'labelRadius',      label: '标签圆角（px）',     en: 'Label radius (px)',        type: 'number',  cssVar: '--mz-label-radius',   min: 0, max: 24 },
  { key: 'labelFontSize',    label: '标签字号（px）',     en: 'Label font size (px)',     type: 'number',  cssVar: '--mz-label-font',     min: 10, max: 24 },
  { key: 'panelPadding',     label: '面板内边距（px）',   en: 'Panel padding (px)',       type: 'number',  cssVar: '--mz-panel-pad',      min: 0, max: 40 },
  { key: 'showUnderline',    label: '选中标签显示下划线', en: 'Show active underline',    type: 'boolean', bool: true, attr: 'data-mz-underline' },
  { key: 'boldActive',       label: '选中标签加粗',       en: 'Bold active label',        type: 'boolean', cssVar: '--mz-bold-active',    bool: true },
  { key: 'showTabControls',  label: '显示标签编辑控件',   en: 'Show tab editing controls', type: 'boolean', bool: true, attr: 'data-mz-controls' },
  { key: 'controlSize',      label: '增删按钮尺寸（px）', en: 'Add/delete button size (px)', type: 'number', cssVar: '--mz-control-size', min: 12, max: 32 },
  { key: 'deleteColor',      label: '删除按钮悬停色',     en: 'Delete button hover color', type: 'text', cssVar: '--mz-del-color', ph: '如 #cf222e' },
  { key: 'addColor',         label: '新增按钮强调色',     en: 'Add button accent',        type: 'text',    cssVar: '--mz-add-color', ph: '留空用强调色' },
];

// v5.4 交互设置：修饰键下拉（不参与 CSS 变量，只由事件分发读取）
const MODIFIER_OPTIONS = [
  ['ctrl',  'Ctrl'],
  ['alt',   'Alt'],
  ['meta',  'Meta / ⌘'],
  ['shift', 'Shift'],
  ['none',  'Off'],
];
const BEHAVIOR_SETTINGS = [
  { key: 'editModifier', label: '实时编辑修饰键（点击改名）', en: 'Edit modifier (click to rename)',
    type: 'select', options: MODIFIER_OPTIONS, advanced: true,
    help: 'Hold this key and click a tab to rename it without entering edit mode. "Off" disables the shortcut.',
    helpZh: '按住此键并点击标签即可原地改名，无需开启编辑模式；选「不启用」关闭快捷键。' },
  { key: 'dragModifier', label: '拖拽排序修饰键（点击拖动）', en: 'Drag modifier (click to drag)',
    type: 'select', options: MODIFIER_OPTIONS, advanced: true,
    help: 'Hold this key and press a tab to drag-reorder without entering edit mode. "Off" disables the shortcut.',
    helpZh: '按住此键并按住标签即可拖动排序，无需开启编辑模式；选「不启用」关闭快捷键。' },
];

// 处于显式编辑模式的文档路径集合：按文档隔离，写回源码触发宿主重绘后仍保持编辑态
const editingDocs = new Set();
function docEditKey(ctx) {
  try {
    if (ctx && typeof ctx.active === 'object' && typeof ctx.active.path === 'function') {
      const p = ctx.active.path();
      if (p) return String(p);
    }
  } catch (_) { /* 忽略 */ }
  return '__default__';
}

// 精确匹配修饰键：要求目标键按下、其余修饰键未按下，避免 Ctrl+Shift 同时触发两个动作
function matchModifier(ev, wanted) {
  if (!wanted || wanted === 'none') return false;
  const on = { ctrl: !!ev.ctrlKey, alt: !!ev.altKey, meta: !!ev.metaKey, shift: !!ev.shiftKey };
  return on[wanted] === true && Object.keys(on).every((k) => k === wanted || !on[k]);
}

// 标签悬停提示：随编辑模式与修饰键设置动态生成，设置改键时即时同步
function tabHintText(t, editing, s, controlsOn) {
  if (!controlsOn) return '';
  if (editing) {
    return t('tab.labelHint.edit', 'Edit mode: double-click to rename · drag to reorder · click ✎ to exit',
      '编辑模式：双击改名 · 拖动排序 · 点 ✎ 退出');
  }
  const modLabel = (k) => ({ ctrl: 'Ctrl', alt: 'Alt', meta: 'Meta', shift: 'Shift' }[k] || '');
  const em = modLabel(s.editModifier || 'ctrl');
  const dm = modLabel(s.dragModifier || 'shift');
  const parts = ['Click to switch'];
  if (em) parts.push(em + '+click to rename');
  if (dm) parts.push(dm + '+press to drag');
  parts.push('click ✎ to edit');
  return t('tab.labelHint.view', parts.join(' · '),
    '单击切换' + (em ? ' · ' + em + '+点击改名' : '') + (dm ? ' · ' + dm + '+按住拖动' : '') + ' · 点 ✎ 编辑标签');
}

// 生成宿主设置表单 schema（i18n 走 ctx.i18n.t，en+zh 成对）
function settingsSchema(t) {
  return STYLE_SETTINGS.map((s) => {
    const field = {
      key: s.key,
      label: t('tab.setting.' + s.key, s.en, s.label),
      type: s.type,
    };
    if (s.type === 'text') {
      field.placeholder = s.ph || '';
      field.help = t('tab.setting.' + s.key + '.help',
        'CSS color value (e.g. #0969da, var(--text-primary)). Leave empty to use the theme default.',
        '填 CSS 颜色值（如 #0969da、var(--text-primary)），留空则用主题默认。');
      field.advanced = s.key === 'barBg' || s.key === 'labelIdleBg';
    } else if (s.type === 'number') {
      field.min = s.min; field.max = s.max;
    } else if (s.type === 'boolean') {
      field.help = s.key === 'showTabControls'
        ? t('tab.setting.showTabControls.help',
            'Turn off to hide the add/delete editing controls and disable rename and drag-reorder (view-only mode).',
            '关闭后隐藏标签栏的新增/删除编辑控件，并禁用改名与拖动排序（纯查看）。')
        : t('tab.setting.' + s.key + '.help',
            'Enable this style option.', '开启后应用这个样式选项。');
    }
    return field;
  }).concat(BEHAVIOR_SETTINGS.map((s) => ({
    key: s.key,
    label: t('tab.setting.' + s.key, s.en, s.label),
    type: s.type,
    options: s.options,
    advanced: s.advanced,
    help: t('tab.setting.' + s.key + '.help', s.help, s.helpZh),
  })));
}

// 把当前设置值应用到某个 wrap 容器的 CSS 变量上（不重绘 DOM，不碰宿主节点）
function applyStyleSettings(wrap, settings) {
  if (!wrap || !wrap.style) return;
  const s = settings || {};
  STYLE_SETTINGS.forEach((item) => {
    let v = s[item.key];
    if (item.attr) {
      // 非 CSS 变量的开关：直接写到容器的 data 属性上，由 CSS 与事件处理读取
      wrap.setAttribute(item.attr, v === false ? 'off' : 'on');
      return;
    }
    if (item.bool) {
      // boolean → 显示/隐藏 或 字重
      if (item.key === 'boldActive') v = v === false ? '500' : '600';
      else v = v === false ? 'none' : '';
    } else if (item.type === 'number') {
      v = (v == null || v === '') ? '' : (String(v) + 'px');
    } else {
      v = v == null ? '' : String(v).trim();
    }
    // 空值 → 移除变量，让 CSS 回退到主题默认
    if (v === '') {
      if (typeof wrap.style.removeProperty === 'function') wrap.style.removeProperty(item.cssVar);
      else delete wrap.style[item.cssVar];
    } else {
      if (typeof wrap.style.setProperty === 'function') wrap.style.setProperty(item.cssVar, v);
      else wrap.style[item.cssVar] = v;
    }
  });
  // 布尔显示类：下划线隐藏时给容器打标记，CSS 用 ::after content: none
  wrap.setAttribute('data-mz-underline', s.showUnderline === false ? 'off' : 'on');
  // 编辑控件开关变化时，同步标签的悬停提示（关闭时不提示不可用的改名/拖动）
  const hint = typeof wrap.getAttribute === 'function' ? wrap.getAttribute('data-mz-hint') : null;
  if (hint && typeof wrap.querySelectorAll === 'function') {
    const on = s.showTabControls !== false;
    wrap.querySelectorAll('.mz-tabs-label').forEach((el) => {
      if (on) {
        el.title = hint;
        if (typeof el.setAttribute === 'function') el.setAttribute('title', hint);
      } else {
        el.title = '';
        if (typeof el.removeAttribute === 'function') el.removeAttribute('title');
      }
    });
  }
}

// 已渲染的 wrap 容器集合：设置变更时遍历更新 CSS 变量（不重绘 DOM，不碰宿主节点）
const renderedWraps = new Set();

/* ==========================================================================
 * 解析 @tab 声明（围栏内原文）
 * ======================================================================== */

// 结构化解析：保留每个标签的原始行（lines），以及 @tab 之前的前缀、@/tabs 行与
// 其后的尾行。渲染用 parseTabs()，回写源码用这里的原始行，保证未改动的标签
// 一个字符都不变（缩进、空行、围栏原样保留）。
function parseTabsDoc(source) {
  const lines = String(source || '').replace(/\r\n?/g, '\n').split('\n');
  const tabs = [];
  const prefixLines = [];
  const tailLines = [];
  let cur = null;
  let endLine = null;
  let state = 'prefix'; // prefix → tabs → tail
  for (const line of lines) {
    if (state === 'tail') { tailLines.push(line); continue; }
    const trimmed = line.trim();
    const mTab = trimmed.match(/^@tab\s+(.+)$/i);
    if (mTab) {
      if (cur) tabs.push(cur);
      cur = { title: mTab[1].trim(), lines: [] };
      state = 'tabs';
      continue;
    }
    if (/^@\/tabs\s*$/i.test(trimmed)) {
      if (cur) { tabs.push(cur); cur = null; }
      endLine = line;
      state = 'tail';
      continue;
    }
    if (cur) cur.lines.push(line);
    else if (state === 'prefix') prefixLines.push(line);
  }
  if (cur) tabs.push(cur);
  return { tabs, prefixLines, endLine, tailLines };
}

// 把结构化标签重新序列化为 @tab 块文本（换行统一为 \n）
function serializeTabsDoc(doc, tabs) {
  const prefix = (doc && doc.prefixLines) || [];
  const tail = (doc && doc.tailLines) || [];
  const tabStrs = (tabs || []).map((tb) => '@tab ' + tb.title + '\n' + ((tb.lines || []).join('\n')));
  let out = '';
  if (prefix.length) out += prefix.join('\n') + '\n';
  out += tabStrs.join('\n');
  if (doc && doc.endLine != null) out += (tabStrs.length ? '\n' : '') + doc.endLine;
  if (tail.length) out += '\n' + tail.join('\n');
  return out;
}

function parseTabs(source) {
  return parseTabsDoc(source).tabs.map((tb) => ({ title: tb.title, content: tb.lines.join('\n') }));
}

/* ==========================================================================
 * 在文档中定位当前渲染的 tab 代码块（标签管理回写源码用）
 * ========================================================================== */

function normalizeBody(s) {
  return String(s == null ? '' : s).replace(/\r\n?/g, '\n').replace(/\n+$/, '');
}

// 扫描文档里所有 ```tab / ~~~tab 围栏块，记录内容区间与原文。
// 围栏闭合规则按 CommonMark：同字符、长度不短于开栏。
function findTabBlocks(doc) {
  const text = String(doc || '');
  const len = text.length;
  const lines = [];
  let i = 0;
  while (i <= len) {
    const nl = text.indexOf('\n', i);
    if (nl === -1) { lines.push({ start: i, end: len, text: text.slice(i) }); break; }
    lines.push({ start: i, end: nl, text: text.slice(i, nl) });
    i = nl + 1;
  }
  const blocks = [];
  for (let li = 0; li < lines.length; li++) {
    const lineText = lines[li].text.replace(/\r$/, '');
    const m = /^[ \t]*(`{3,}|~{3,})[ \t]*tab[ \t]*$/i.exec(lineText);
    if (!m) continue;
    const ch = m[1][0];
    const fenceLen = m[1].length;
    const closeRe = new RegExp('^[ \\t]*' + (ch === '`' ? '`' : '~') + '{' + fenceLen + ',}[ \\t]*\\r?$');
    let lj = li + 1;
    while (lj < lines.length && !closeRe.test(lines[lj].text)) lj++;
    const contentStart = li + 1 < lines.length ? lines[li + 1].start : len;
    const contentEnd = lj < lines.length ? lines[lj].start : len;
    const raw = text.slice(contentStart, contentEnd);
    let body = raw;
    if (body.endsWith('\r\n')) body = body.slice(0, -2);
    else if (body.endsWith('\n')) body = body.slice(0, -1);
    blocks.push({
      start: lines[li].start,
      end: lj < lines.length ? lines[lj].end : len,
      contentStart,
      contentEnd,
      body,
      rawEndsWithNewline: /\r?\n$/.test(raw),
      crlf: raw.endsWith('\r\n'),
    });
    li = lj; // for 循环再 +1，跳过闭合围栏行
  }
  return blocks;
}

// 找到与 handler 收到的 source 对应的文档块：优先光标所在的块，其次按内容匹配；
// 多个内容相同的块时取离光标最近的一个。
function findTargetBlock(doc, source, cursorPos) {
  const blocks = findTabBlocks(doc);
  if (!blocks.length) return null;
  const target = normalizeBody(source);
  const hasPos = typeof cursorPos === 'number' && !Number.isNaN(cursorPos);
  const inCursor = hasPos ? blocks.find((b) => cursorPos >= b.start && cursorPos <= b.end) : null;
  if (inCursor && normalizeBody(inCursor.body) === target) return inCursor;
  const same = blocks.filter((b) => normalizeBody(b.body) === target);
  if (same.length === 1) return same[0];
  if (same.length > 1) {
    if (inCursor) return inCursor;
    if (hasPos) {
      return same.reduce((a, b) => Math.abs(b.start - cursorPos) < Math.abs(a.start - cursorPos) ? b : a);
    }
    return same[0];
  }
  if (inCursor) return inCursor;
  return null;
}

/* ==========================================================================
 * 围栏配平检测
 * ======================================================================== */

// 统计 source 里的围栏行数（开栏 + 闭栏都算），配平 = 偶数。
// 外层 3 反引号被内层围栏提前闭合时，闭栏被宿主当作外层围栏吃掉 →
// 只剩奇数个围栏行 → 判定截断。
function countFenceLines(source) {
  return String(source || '')
    .split('\n')
    .filter((l) => /^[ \t]*(`{3,}|~{3,})/.test(l)).length;
}

// 扫描文档里被内层围栏提前截断的 tab 块，生成「升级外层围栏」的修复方案。
// 返回 [{ from, to, insert }]，坐标均基于修复前的文档，可直接交给 applyChanges。
// 典型故障：外层写 ```tab（3 反引号），内层写 ```js —— 内层第一个 ``` 会闭合外层，
// 使后续标签泄漏成正文。修复：把外层开栏与真正闭栏升级到 max(内层围栏)+1（至少 4）。
function planFenceFixes(doc) {
  const text = String(doc || '');
  const lines = [];
  let i = 0;
  while (i <= text.length) {
    const nl = text.indexOf('\n', i);
    if (nl === -1) { lines.push({ start: i, end: text.length, text: text.slice(i) }); break; }
    lines.push({ start: i, end: nl, text: text.slice(i, nl) });
    i = nl + 1;
  }
  const changes = [];
  const openRe = /^([ \t]*)(`{3,}|~{3,})[ \t]*tab[ \t]*$/i;
  const fenceRe = /^([ \t]*)(`{3,}|~{3,})[ \t]*$/;
  for (let li = 0; li < lines.length; li++) {
    const m = openRe.exec(lines[li].text.replace(/\r$/, ''));
    if (!m) continue;
    const indent = m[1];
    const ch = m[2][0];
    const openLen = m[2].length;
    const closeRe = new RegExp('^[ \\t]*' + (ch === '`' ? '`' : '~') + '{' + openLen + ',}[ \\t]*\\r?$');
    // 宿主按 CommonMark 切出的块：到第一个同字符、长度 ≥ openLen 的围栏行
    let cutLi = li + 1;
    while (cutLi < lines.length && !closeRe.test(lines[cutLi].text.replace(/\r$/, ''))) cutLi++;
    if (cutLi >= lines.length) continue; // 找不到闭栏，不猜测
    const cutBody = text.slice(lines[li + 1] ? lines[li + 1].start : lines[li].end, lines[cutLi].start);
    // 围栏配平且能解析出标签 → 这是正常块，不需要修复
    if (countFenceLines(cutBody) % 2 === 0 && parseTabsDoc(cutBody).tabs.length > 0) continue;

    // 被提前截断：向后找真正的结束围栏（@/tabs 之后、同字符且长度 ≥ openLen 的围栏行）
    let endLi = -1;
    let seenEndTag = /\s*@\/tabs\s*/i.test(cutBody);
    for (let k = cutLi + 1; k < lines.length; k++) {
      const lt = lines[k].text.replace(/\r$/, '');
      if (openRe.test(lt)) break; // 遇到下一个标签组，停止
      if (/^[ \t]*@\/tabs[ \t]*$/i.test(lt)) { seenEndTag = true; continue; }
      const fm = fenceRe.exec(lt);
      if (fm && fm[2][0] === ch && seenEndTag && fm[2].length >= openLen) { endLi = k; break; }
    }
    if (endLi < 0) continue; // 结构不完整，交给用户手动处理

    // 新外层围栏必须长于整个意图区间内的所有内层围栏
    let maxInner = 0;
    for (let k = li + 1; k < endLi; k++) {
      const fm = fenceRe.exec(lines[k].text.replace(/\r$/, ''));
      if (fm && fm[2][0] === ch) maxInner = Math.max(maxInner, fm[2].length);
    }
    const needLen = Math.max(openLen + 1, maxInner + 1);
    const newFence = ch.repeat(needLen);
    changes.push({ from: lines[li].start + indent.length, to: lines[li].start + indent.length + openLen, insert: newFence });
    const endM = fenceRe.exec(lines[endLi].text.replace(/\r$/, ''));
    changes.push({
      from: lines[endLi].start + endM[1].length,
      to: lines[endLi].start + endM[1].length + endM[2].length,
      insert: newFence,
    });
    li = endLi; // 跳过整个已修复的标签组
  }
  return changes;
}

/* ==========================================================================
 * 构建 Tab 组件 DOM
 * ======================================================================== */

async function buildTabsDom(tabs, meta, ctx, settings, actions) {
  const t = (actions && actions.t) || ((key, en) => en);
  const exportMode = meta && meta.mode === 'export';
  const canEdit = !exportMode && !!(actions && actions.canEdit);
  const s = settings || {};
  const editKey = docEditKey(ctx);
  // 「显示标签编辑控件」是总开关；编辑模式按文档路径记忆，写回源码触发重绘后仍保持
  const controlsEnabled = () => canEdit && s.showTabControls !== false &&
    (!actions || typeof actions.isEditEnabled !== 'function' || actions.isEditEnabled());
  const isEditMode = () => editingDocs.has(editKey);
  // 写回类操作（改名 / 删除 / 新增 / 排序）：仅在显式编辑态或对应修饰键快捷方式下启用
  const editOn = () => controlsEnabled() && isEditMode();
  const editMod = () => s.editModifier || 'ctrl';
  const dragMod = () => s.dragModifier || 'shift';

  const wrap = document.createElement('div');
  wrap.className = 'mz-tabs';
  wrap.contentEditable = 'false';
  wrap.setAttribute('data-mz-tabs', '');
  wrap.style.userSelect = 'text';
  // 应用用户样式设置（CSS 变量），并注册容器供设置变更时实时更新
  applyStyleSettings(wrap, s);
  renderedWraps.add(wrap);
  const hintText = () => tabHintText(t, isEditMode(), s, controlsEnabled());
  wrap.setAttribute('data-mz-hint', hintText());
  wrap.setAttribute('data-mz-editing', isEditMode() ? 'on' : 'off');

  const bar = document.createElement('div');
  bar.className = 'mz-tabs-bar';
  if (exportMode) bar.style.display = 'none';
  wrap.appendChild(bar);

  const panels = document.createElement('div');
  panels.className = 'mz-tabs-panels';
  wrap.appendChild(panels);

  // 构建时直接持有元素引用（比每次 querySelectorAll 快，harness 也可测）
  const labelEls = [];
  const panelEls = [];
  let addBtnEl = null;
  let editToggleEl = null;
  let suppressClick = false;

  const setEditMode = (on) => {
    if (!controlsEnabled()) return;
    if (on) editingDocs.add(editKey);
    else editingDocs.delete(editKey);
    wrap.setAttribute('data-mz-editing', on ? 'on' : 'off');
    const hint = hintText();
    wrap.setAttribute('data-mz-hint', hint);
    labelEls.forEach((el) => {
      el.title = hint;
      if (typeof el.setAttribute === 'function') el.setAttribute('title', hint);
    });
    if (editToggleEl) {
      editToggleEl.setAttribute('aria-pressed', on ? 'true' : 'false');
      editToggleEl.title = on
        ? t('tab.exitEdit', 'Exit edit mode', '退出编辑模式')
        : t('tab.enterEdit', 'Edit tabs', '编辑标签');
    }
  };

  const activateTab = (idx) => {
    labelEls.forEach((b, j) => {
      b.setAttribute('aria-selected', j === idx ? 'true' : 'false');
      b.setAttribute('tabindex', j === idx ? '0' : '-1');
    });
    panelEls.forEach((p, j) => {
      if (j === idx) p.classList.add('mz-tabs-active');
      else p.classList.remove('mz-tabs-active');
    });
  };

  for (let i = 0; i < tabs.length; i++) {
    const tab = tabs[i];
    const label = document.createElement('div');
    label.className = 'mz-tabs-label';
    label.setAttribute('role', 'tab');
    label.setAttribute('tabindex', i === 0 ? '0' : '-1');
    label.setAttribute('aria-selected', i === 0 ? 'true' : 'false');
    label.setAttribute('data-index', String(i));
    if (controlsEnabled()) {
      const hint = hintText();
      label.title = hint;
      label.setAttribute('title', hint);
    }

    const text = document.createElement('span');
    text.className = 'mz-tabs-label-text';
    text.textContent = tab.title;
    label.appendChild(text);

    if (canEdit) {
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'mz-tabs-del';
      del.textContent = '×';
      const delHint = () => t('tab.deleteHint', 'Click twice to delete', '单击两次删除标签');
      del.title = delHint();
      del.setAttribute('aria-label', t('tab.deleteAria', 'Delete tab (click twice)', '删除标签（单击两次）'));
      let disarmTimer = 0;
      const disarm = () => {
        if (disarmTimer) { clearTimeout(disarmTimer); disarmTimer = 0; }
        del.classList.remove('mz-tabs-del-armed');
        del.title = delHint();
      };
      // 单击第一次进入待删除状态（× 高亮，2.5 秒内有效），再点一次才删除；
      // 双击天然触发两次 click，同样可用；触屏没有可靠 dblclick 也能操作。
      del.addEventListener('click', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        if (!editOn()) return;
        if (del.classList.contains('mz-tabs-del-armed')) {
          disarm();
          if (actions.onDelete) actions.onDelete(i);
          return;
        }
        del.classList.add('mz-tabs-del-armed');
        del.title = t('tab.deleteArmed', 'Click again to delete', '再点一次删除');
        disarmTimer = setTimeout(disarm, 2500);
      });
      del.addEventListener('dblclick', (ev) => { ev.preventDefault(); ev.stopPropagation(); });
      label.appendChild(del);
    }

    bar.appendChild(label);
    labelEls.push(label);

    const panel = document.createElement('div');
    panel.className = 'mz-tabs-panel' + (i === 0 || exportMode ? ' mz-tabs-active' : '');
    panel.setAttribute('role', 'tabpanel');
    const rawContent = String(tab.content == null ? '' : tab.content);
    if (!rawContent.trim()) {
      const emptyHint = document.createElement('div');
      emptyHint.className = 'mz-tabs-panel-empty';
      emptyHint.textContent = canEdit
        ? t('tab.emptyPanel', 'Empty tab — add content in the source', '空标签：可在源码中填写内容')
        : t('tab.emptyPanelReadonly', 'Empty tab', '空标签');
      panel.appendChild(emptyHint);
    } else {
      // 渲染单个 tab 内容：宿主优先，旧宿主回退自造渲染器。
      // 剥首尾空行但不 trim()（trim 会剥掉代码缩进，导致缩进代码块不触发）。
      await renderPanelContent(panel, rawContent.replace(/^\n+/, '').replace(/\n+$/, '\n'), ctx, meta);
    }
    panels.appendChild(panel);
    panelEls.push(panel);

    if (!exportMode) {
      // 原地改名：编辑态双击 / 修饰键+点击 / F2 → 输入框；Enter/失焦保存，Esc 取消
      // allowShortcut=true 表示由修饰键快捷方式触发（无需进入编辑模式）
      const startRename = (allowShortcut) => {
        if (!(allowShortcut ? controlsEnabled() : editOn()) || !text.isConnected) return;
        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'mz-tabs-rename';
        input.value = tab.title;
        input.setAttribute('aria-label', t('tab.renameAria', 'Tab name', '标签名称'));
        const autoWidth = () => {
          input.style.width = Math.max(56, input.value.length * 14 + 24) + 'px';
        };
        autoWidth();
        input.addEventListener('input', autoWidth);
        let finished = false;
        const finish = (save, refocus) => {
          if (finished) return;
          finished = true;
          const val = input.value.replace(/\s+/g, ' ').trim();
          if (input.parentNode === label) label.replaceChild(text, input);
          if (save && val && val !== tab.title && actions.onRename) actions.onRename(i, val, !!refocus);
        };
        input.addEventListener('click', (ev) => ev.stopPropagation());
        input.addEventListener('dblclick', (ev) => ev.stopPropagation());
        input.addEventListener('keydown', (ev) => {
          ev.stopPropagation();
          if (ev.key === 'Enter') { ev.preventDefault(); finish(true, true); }
          else if (ev.key === 'Escape') { ev.preventDefault(); finish(false, false); }
        });
        input.addEventListener('blur', () => finish(true, false));
        label.replaceChild(input, text);
        try { input.focus(); input.select(); } catch (_) { /* 忽略 */ }
      };

      label.addEventListener('click', (ev) => {
        if (suppressClick) return;
        // 修饰键 + 点击 = 原地改名（不切换标签，不进入拖拽）
        if (controlsEnabled() && matchModifier(ev, editMod())) {
          ev.preventDefault();
          ev.stopPropagation();
          startRename(true);
          return;
        }
        // 拖拽修饰键按下但未移动：吞掉这次 click，避免误切换
        if (controlsEnabled() && matchModifier(ev, dragMod())) {
          ev.preventDefault();
          return;
        }
        // 普通单击：只做纯 UI 切换，绝不写回源码
        activateTab(i);
      });
      label.addEventListener('keydown', (ev) => {
        // Alt+←/→ 键盘重排当前标签（与拖动排序等价）
        if (ev.altKey && (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight')) {
          if (!editOn()) return;
          const to = ev.key === 'ArrowLeft' ? i - 1 : i + 1;
          if (to >= 0 && to < labelEls.length) {
            ev.preventDefault();
            if (actions.onReorder) actions.onReorder(i, to, true);
          }
          return;
        }
        let target = -1;
        if (ev.key === 'ArrowRight') target = (i + 1) % labelEls.length;
        else if (ev.key === 'ArrowLeft') target = (i - 1 + labelEls.length) % labelEls.length;
        else if (ev.key === 'Home') target = 0;
        else if (ev.key === 'End') target = labelEls.length - 1;
        if (target >= 0) { ev.preventDefault(); activateTab(target); try { labelEls[target].focus(); } catch (_) {} }
        else if (ev.key === 'F2') { if (editOn()) { ev.preventDefault(); startRename(); } }
        else if (ev.key === 'Delete') {
          if (editOn()) { ev.preventDefault(); if (actions.onDelete) actions.onDelete(i, true); }
        }
      });

      if (canEdit) {
        text.addEventListener('dblclick', (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          startRename();
        });

        // 拖动排序：编辑态内直接按住拖动，非编辑态需按住拖拽修饰键；
        // 移动超过 5px 才进入拖动，不再使用 75ms 长按定时器（避免与普通点击抢手势）。
        let press = null;
        const cleanupPress = () => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          window.removeEventListener('pointercancel', onUp);
          if (press) {
            label.classList.remove('mz-tabs-dragging');
            wrap.classList.remove('mz-tabs-reordering');
            if (press.ghost && press.ghost.parentNode) press.ghost.parentNode.removeChild(press.ghost);
            if (press.dropMark && press.dropMark.parentNode) press.dropMark.parentNode.removeChild(press.dropMark);
          }
          press = null;
        };
        const beginDrag = () => {
          if (!press || press.active) return;
          press.active = true;
          const rect = label.getBoundingClientRect();
          press.offsetX = press.startX - rect.left;
          press.offsetY = press.startY - rect.top;
          const ghost = label.cloneNode(true);
          ghost.classList.add('mz-tabs-ghost');
          ghost.style.left = rect.left + 'px';
          ghost.style.top = rect.top + 'px';
          ghost.style.width = rect.width + 'px';
          ghost.style.height = rect.height + 'px';
          document.body.appendChild(ghost);
          press.ghost = ghost;
          label.classList.add('mz-tabs-dragging');
          wrap.classList.add('mz-tabs-reordering');
          const mark = document.createElement('div');
          mark.className = 'mz-tabs-drop-mark';
          bar.insertBefore(mark, label);
          press.dropMark = mark;
          press.dropIndex = i;
        };
        const onMove = (ev) => {
          if (!press || ev.pointerId !== press.pointerId) return;
          if (!press.active) {
            if (Math.hypot(ev.clientX - press.startX, ev.clientY - press.startY) > 5) beginDrag();
            // 首次移动即进入拖动时，继续往下计算 dropIndex，避免快速拖动松手后排序失效
            if (!press.active) return;
          }
          if (ev.cancelable) ev.preventDefault();
          if (press.ghost) {
            press.ghost.style.left = (ev.clientX - press.offsetX) + 'px';
            press.ghost.style.top = (ev.clientY - press.offsetY) + 'px';
          }
          // 标签栏横向溢出时，拖到左右边缘自动滚动
          if (bar.scrollWidth && bar.clientWidth && bar.scrollWidth > bar.clientWidth && typeof bar.getBoundingClientRect === 'function') {
            const br = bar.getBoundingClientRect();
            if (ev.clientX < br.left + 24) bar.scrollLeft = Math.max(0, (bar.scrollLeft || 0) - 14);
            else if (ev.clientX > br.right - 24) bar.scrollLeft = (bar.scrollLeft || 0) + 14;
          }
          let insertAt = labelEls.length;
          for (let k = 0; k < labelEls.length; k++) {
            const r = labelEls[k].getBoundingClientRect();
            if (ev.clientX < r.left + r.width / 2) { insertAt = k; break; }
          }
          press.dropIndex = insertAt;
          if (press.dropMark) {
            const ref = insertAt < labelEls.length ? labelEls[insertAt] : (addBtnEl || editToggleEl || null);
            if (ref && ref !== press.dropMark) bar.insertBefore(press.dropMark, ref);
            else if (!ref) bar.appendChild(press.dropMark);
          }
        };
        const onUp = (ev) => {
          if (!press || ev.pointerId !== press.pointerId) return;
          const p = press;
          if (p.active) {
            suppressClick = true;
            setTimeout(() => { suppressClick = false; }, 60);
            let to = p.dropIndex == null ? p.index : p.dropIndex;
            if (to > p.index) to -= 1;
            cleanupPress();
            if (to !== p.index && actions.onReorder) actions.onReorder(p.index, to, false);
            return;
          }
          // 按住拖拽修饰键却未拖动：吞掉随后的 click，避免误切换
          suppressClick = true;
          setTimeout(() => { suppressClick = false; }, 60);
          cleanupPress();
        };
        label.addEventListener('pointerdown', (ev) => {
          if (!controlsEnabled() || ev.button !== 0) return;
          if (ev.target && ev.target.closest && ev.target.closest('.mz-tabs-del')) return;
          if (label.querySelector('.mz-tabs-rename')) return;
          const byShortcut = matchModifier(ev, dragMod());
          if (!isEditMode() && !byShortcut) return;
          // 同时按着编辑修饰键时交给 click 处理（原地改名），不进入拖动；
          // 若两个设置选了同一个键，则改名优先、拖动快捷键自动让位
          if (editMod() !== dragMod() && matchModifier(ev, editMod())) return;
          press = {
            pointerId: ev.pointerId,
            startX: ev.clientX,
            startY: ev.clientY,
            index: i,
            active: false,
            ghost: null,
            dropMark: null,
            dropIndex: null,
          };
          window.addEventListener('pointermove', onMove);
          window.addEventListener('pointerup', onUp);
          window.addEventListener('pointercancel', onUp);
        });
      }
    }
  }

  if (controlsEnabled()) {
    // 显式编辑模式开关：单击只切换标签，点 ✎ 才进入可写回源码的编辑态
    editToggleEl = document.createElement('button');
    editToggleEl.type = 'button';
    editToggleEl.className = 'mz-tabs-edit-toggle';
    editToggleEl.textContent = '✎';
    editToggleEl.setAttribute('aria-pressed', isEditMode() ? 'true' : 'false');
    editToggleEl.setAttribute('aria-label', t('tab.editToggleAria', 'Toggle tab edit mode', '切换标签编辑模式'));
    editToggleEl.title = isEditMode()
      ? t('tab.exitEdit', 'Exit edit mode', '退出编辑模式')
      : t('tab.enterEdit', 'Edit tabs', '编辑标签');
    editToggleEl.addEventListener('click', (ev) => {
      ev.stopPropagation();
      setEditMode(!isEditMode());
    });
    bar.appendChild(editToggleEl);

    addBtnEl = document.createElement('button');
    addBtnEl.type = 'button';
    addBtnEl.className = 'mz-tabs-add';
    addBtnEl.textContent = '+';
    addBtnEl.title = t('tab.addHint', 'Add tab', '新增标签');
    addBtnEl.setAttribute('aria-label', t('tab.addAria', 'Add tab', '新增标签'));
    addBtnEl.addEventListener('click', (ev) => {
      ev.stopPropagation();
      if (!editOn()) return;
      if (actions.onAdd) actions.onAdd();
    });
    bar.appendChild(addBtnEl);
  }

  const initActive = Math.max(0, Math.min(tabs.length - 1, (actions && typeof actions.initialActive === 'number') ? actions.initialActive : 0));
  activateTab(initActive);
  if (actions && actions.autoFocus) {
    try { labelEls[initActive].focus(); } catch (_) { /* 忽略 */ }
  }

  return wrap;
}

/* ==========================================================================
 * Morz Native 插件入口
 * ========================================================================== */

module.exports = {
  async activate(ctx) {
    // 所有用户可见文案走 ctx.i18n，en + zh 成对提供
    const t = (key, en, zh) => ctx.i18n.t(key, { en, zh });

    // ---- 样式设置：声明表单 + 读取当前值 + 变更时实时更新已渲染容器 ----
    let currentSettings = {};
    if (ctx.settings && typeof ctx.settings.defineSchema === 'function') {
      try { ctx.settings.defineSchema(settingsSchema(t)); } catch (_) { /* 旧宿主忽略 */ }
      try { currentSettings = (await ctx.settings.get()) || {}; } catch (_) { /* 忽略 */ }
      if (typeof ctx.settings.onChange === 'function') {
        ctx.lifecycle.add(ctx.settings.onChange(async () => {
          try { currentSettings = (await ctx.settings.get()) || {}; } catch (_) { return; }
          // 只更新 CSS 变量，不重绘 DOM（宿主代码块节点保持不动）
          renderedWraps.forEach((wrap) => {
            if (!wrap || wrap.isConnected === false) { renderedWraps.delete(wrap); return; }
            // 改键后同步悬停提示（applyStyleSettings 会把提示写到标签 title）
            if (typeof wrap.setAttribute === 'function') {
              wrap.setAttribute('data-mz-hint', tabHintText(t, wrap.getAttribute('data-mz-editing') === 'on', currentSettings, true));
            }
            applyStyleSettings(wrap, currentSettings);
          });
        }) || (() => {}));
      }
    }

    // 一键修复被截断的标签组围栏：命令与警告横幅共用入口
    const applyFenceFix = async () => {
      if (!ctx.active || typeof ctx.active.text !== 'function') return;
      if (ctx.active.isReadOnly && ctx.active.isReadOnly()) {
        try {
          ctx.ui.notice(t('tab.readonly', 'This document is read-only; the tab block cannot be edited.', '当前文档只读，无法修改标签块。'), { kind: 'warning' });
        } catch (_) { /* 忽略 */ }
        return;
      }
      const doc = ctx.active.text() || '';
      const changes = planFenceFixes(doc);
      if (!changes.length) {
        try {
          ctx.ui.notice(t('tab.fix.none', 'No truncated tab blocks to fix.', '没有需要修复的标签组围栏。'), { kind: 'info' });
        } catch (_) { /* 忽略 */ }
        return;
      }
      try {
        if (typeof ctx.active.applyChanges === 'function') {
          // 单事务应用全部修复，Ctrl+Z 一步回退；坐标基于修复前的文档
          await ctx.active.applyChanges(changes, { source: 'api' });
        } else {
          // 旧宿主兜底：从后往前替换，前面的偏移保持有效
          for (let k = changes.length - 1; k >= 0; k--) {
            const c = changes[k];
            await ctx.active.replaceRange(c.from, c.to, c.insert);
          }
        }
        try {
          ctx.ui.notice(
            t('tab.fix.done', 'Fixed {n} tab block(s): outer fence upgraded to match inner code fences.', '已修复 {n} 个标签组：外层围栏已升级，内层代码块不会被提前截断。')
              .replace('{n}', changes.length / 2),
            { kind: 'info' }
          );
        } catch (_) { /* 忽略 */ }
      } catch (err) {
        try {
          ctx.ui.notice(t('tab.fix.failed', 'Failed to fix tab fences: {msg}', '修复标签组围栏失败：{msg}')
            .replace('{msg}', (err && err.message) ? err.message : String(err)), { kind: 'error' });
        } catch (_) { /* 忽略 */ }
      }
    };

    // 警告横幅里的「一键修复」按钮（只放在自己的渲染节点内，不碰宿主 DOM）
    const makeFixButton = () => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'mz-tabs-fix-btn';
      btn.textContent = t('tab.fixBtn', 'Fix fences', '一键修复围栏');
      btn.addEventListener('click', (ev) => {
        if (ev && ev.stopPropagation) ev.stopPropagation();
        void applyFenceFix();
      });
      return btn;
    };

    ctx.lifecycle.add(ctx.markdown.codeBlock('tab', async function (source, root, meta) {
      const exportMode = meta && meta.mode === 'export';
      let currentSource = String(source || '');
      // 当前是否允许标签栏编辑：导出模式 / 设置关闭 / 宿主无编辑接口时自动禁用
      const controlsOn = () => !exportMode && currentSettings.showTabControls !== false &&
        !!(ctx && ctx.active && typeof ctx.active.replaceRange === 'function');

      const renderBlock = async (src, activeIdx, focus) => {
        // 渲染序号：宿主重绘与本地重绘可能交错，旧渲染完成后发现序号已变就丢弃，
        // 避免同一个 root 里出现两份标签组。
        const seq = (root.__mzRenderSeq || 0) + 1;
        root.__mzRenderSeq = seq;
        root.innerHTML = '';
        root.className = 'mz-tabhost';

        const tabs = parseTabs(src || '');
        if (!tabs.length) {
          // 防御：宿主按 CommonMark 切围栏时，3 反引号的外层围栏会被块内
          // 围栏行截断 —— source 里只剩围栏前的残行。给出针对性提示，
          // 告诉用户外层围栏要写 4 个反引号。
          const looksTruncated = /^\s*(`{3,}|~{3,})/.test(src || '');
          const empty = document.createElement('div');
          empty.className = 'mz-tabs-empty';
          if (looksTruncated) {
            empty.appendChild(document.createTextNode(t('tab.truncated',
              'Tab block cut short by an inner code fence. Wrap the block with 4 backticks (````tab) so inner ``` fences stay inside.',
              '标签组被内层代码围栏截断了：请用 4 个反引号（````tab）包裹标签组，内层 ``` 围栏才不会提前闭合它。')));
            empty.appendChild(makeFixButton());
            root.appendChild(empty);
            return;
          }
          empty.textContent = t('tab.empty', 'No tabs: declare with @tab Title', '暂无标签：用 @tab 标题 声明');
          root.appendChild(empty);
          return;
        }

        const canEdit = !exportMode && !!(ctx && ctx.active && typeof ctx.active.replaceRange === 'function');
        const actions = {
          t,
          canEdit,
          isEditEnabled: controlsOn,
          autoFocus: !!focus,
          initialActive: typeof activeIdx === 'number' ? activeIdx : 0,
          onAdd() {
            if (!controlsOn()) return;
            const cur = parseTabsDoc(currentSource);
            const used = new Set(cur.tabs.map((x) => x.title));
            let n = cur.tabs.length + 1;
            let title = t('tab.newTitle', 'Tab {n}', '标签{n}').replace('{n}', n);
            while (used.has(title)) { n++; title = t('tab.newTitle', 'Tab {n}', '标签{n}').replace('{n}', n); }
            const nextTabs = cur.tabs.concat([{ title, lines: [''] }]);
            void writeBack(serializeTabsDoc(cur, nextTabs), nextTabs.length - 1, true);
          },
          onRename(i, title, wantFocus) {
            if (!controlsOn()) return;
            const cur = parseTabsDoc(currentSource);
            if (!cur.tabs[i]) return;
            const clean = String(title || '').replace(/\s+/g, ' ').trim();
            if (!clean || clean === cur.tabs[i].title) return;
            cur.tabs[i].title = clean;
            void writeBack(serializeTabsDoc(cur, cur.tabs), i, !!wantFocus);
          },
          onDelete(i, wantFocus) {
            if (!controlsOn()) return;
            const cur = parseTabsDoc(currentSource);
            if (!cur.tabs[i]) return;
            if (cur.tabs.length <= 1) {
              try { ctx.ui.notice(t('tab.deleteLast', 'Keep at least one tab', '至少保留一个标签'), { kind: 'info' }); } catch (_) { /* 忽略 */ }
              return;
            }
            const nextTabs = cur.tabs.filter((_, j) => j !== i);
            const nextActive = Math.min(i, nextTabs.length - 1);
            void writeBack(serializeTabsDoc(cur, nextTabs), nextActive, !!wantFocus);
          },
          onReorder(from, to, wantFocus) {
            if (!controlsOn()) return;
            const cur = parseTabsDoc(currentSource);
            if (!cur.tabs[from] || !cur.tabs[to]) return;
            const nextTabs = cur.tabs.slice();
            const moved = nextTabs.splice(from, 1)[0];
            nextTabs.splice(to, 0, moved);
            void writeBack(serializeTabsDoc(cur, nextTabs), to, !!wantFocus);
          },
        };

        const dom = await buildTabsDom(tabs, meta, ctx, currentSettings, actions);
        if (root.__mzRenderSeq !== seq) return;
        root.appendChild(dom);

        // 围栏不配平 → 外层围栏被内层围栏提前闭合（用户仍用 3 反引号写外层）。
        // 尽力渲染现有标签，并给出带「一键修复」按钮的横幅。
        if (countFenceLines(src || '') % 2 === 1) {
          const warn = document.createElement('div');
          warn.className = 'mz-tabs-warning';
          warn.appendChild(document.createTextNode(t('tab.unbalanced',
            'This tab block looks cut short (unbalanced code fences). If an inner fence closes the block early, wrap the block with 4 backticks: ````tab',
            '这个标签组看起来被截断了（代码围栏不配平）。如果内层围栏提前闭合了外层，请用 4 个反引号包裹：````tab')));
          warn.appendChild(makeFixButton());
          root.appendChild(warn);
        }
      };

      // 标签管理操作统一走这里：定位当前块 → 单次 replaceRange 回写源码 → 本地重绘。
      // 单一事务、Ctrl+Z 一步撤销；文档变化后宿主也会用新 source 重新调用 handler。
      const writeBack = async (nextSrc, activeIdx, focus) => {
        if (exportMode) return;
        try {
          if (ctx.active && typeof ctx.active.isReadOnly === 'function' && ctx.active.isReadOnly()) {
            ctx.ui.notice(t('tab.readonly', 'This document is read-only; the tab block cannot be edited.', '当前文档只读，无法修改标签块。'), { kind: 'warning' });
            return;
          }
          const doc = (ctx.active && typeof ctx.active.text === 'function' ? ctx.active.text() : '') || '';
          let pos = null;
          try {
            const cur = ctx.active && typeof ctx.active.cursor === 'function' ? ctx.active.cursor() : null;
            if (cur && typeof cur.pos === 'number') pos = cur.pos;
          } catch (_) { /* 忽略 */ }
          const block = findTargetBlock(doc, currentSource, pos);
          if (!block) {
            ctx.ui.notice(t('tab.notFound', 'Could not locate this tab block in the document. Click inside the block and try again.', '无法在文档中定位这个标签块，请点击块内后重试。'), { kind: 'warning' });
            return;
          }
          const nl = block.crlf ? '\r\n' : '\n';
          // CRLF 文档：回写内容也统一成 CRLF，避免块内换行风格混杂
          const outSrc = block.crlf ? nextSrc.replace(/\r?\n/g, '\r\n') : nextSrc;
          const insert = outSrc + (block.rawEndsWithNewline ? nl : '');
          await ctx.active.replaceRange(block.contentStart, block.contentEnd, insert);
          currentSource = nextSrc;
          await renderBlock(nextSrc, activeIdx, !!focus);
        } catch (err) {
          try {
            ctx.ui.notice(t('tab.editFailed', 'Failed to update the tab block: {msg}', '修改标签块失败：{msg}')
              .replace('{msg}', (err && err.message) ? err.message : String(err)), { kind: 'error' });
          } catch (_) { /* 忽略 */ }
        }
      };

      await renderBlock(currentSource, 0, false);
    }));

    // 命令 1：插入空白标签组骨架（4 反引号 + 两个空标签），取代一次性示例
    ctx.lifecycle.add(ctx.ui.command({
      id: 'tab-insert',
      name: t('tab.cmd.insert', 'Tabbed Blocks: Insert tab group', '标签代码块：插入标签组'),
      enabled: () => !!(ctx.active && typeof ctx.active.insert === 'function' &&
        (!ctx.active.isReadOnly || !ctx.active.isReadOnly())),
      run: () => {
        const a = t('tab.newTitle', 'Tab {n}', '标签{n}').replace('{n}', 1);
        const b = t('tab.newTitle', 'Tab {n}', '标签{n}').replace('{n}', 2);
        const head = '````tab\n@tab ' + a + '\n';
        const body = '\n@tab ' + b + '\n\n@/tabs\n````\n';
        let sel = null;
        let cur = null;
        try { sel = ctx.active.selection ? ctx.active.selection() : null; } catch (_) { /* 忽略 */ }
        try { cur = ctx.active.cursor ? ctx.active.cursor() : null; } catch (_) { /* 忽略 */ }
        const base = (sel && typeof sel.from === 'number') ? sel.from
          : (cur && typeof cur.pos === 'number' ? cur.pos : 0);
        let doc = '';
        try { doc = ctx.active.text ? (ctx.active.text() || '') : ''; } catch (_) { /* 忽略 */ }
        const before = base > 0 ? doc.slice(0, base) : '';
        const prefix = before && !before.endsWith('\n') ? '\n' : '';
        ctx.active.insert(prefix + head + body);
        // 无 setCursor API，尽量用 jumpTo 把光标落到第一个标签的内容行
        try {
          if (typeof ctx.active.jumpTo === 'function') {
            ctx.active.jumpTo(base + prefix.length + head.length);
          }
        } catch (_) { /* 忽略 */ }
      },
    }));

    // 命令 2：修复被内层围栏提前截断的标签组（仅在检测到故障时出现在命令面板）
    ctx.lifecycle.add(ctx.ui.command({
      id: 'tab-fix-fences',
      name: t('tab.cmd.fixFences', 'Tabbed Blocks: Fix truncated tab fences', '标签代码块：修复被截断的标签组围栏'),
      enabled: () => !!(ctx.active && typeof ctx.active.text === 'function' &&
        (!ctx.active.isReadOnly || !ctx.active.isReadOnly()) &&
        planFenceFixes(ctx.active.text() || '').length > 0),
      run: () => applyFenceFix(),
    }));
  },
  deactivate() { renderedWraps.clear(); /* 其余由 lifecycle 接管清理 */ },
};
