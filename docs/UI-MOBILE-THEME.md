# 移动端适配与主题（白天/黑夜）

## 目标
让棱镜酒馆在手机/平板上可用、可读，并支持深色（默认）与浅色两套主题，记忆用户选择、默认跟随系统。

## 一、移动端适配

布局为「顶栏 + 三栏（在场角色/地图 · 公共叙事 · 私密频道）+ 底部行动条」，桌面为三列网格。移动端的处理全部限定在媒体查询内，不改变桌面表现。

### 视口与安全区
- `index.html` `<head>` 已有 `viewport`（`width=device-width, initial-scale=1`）。
- `.game` 高度用 `100vh` 后接 `100dvh`（动态视口，规避移动端浏览器地址栏导致的溢出/裁剪）。
- 行动条与底部抽屉式模态用 `env(safe-area-inset-bottom)` 避开 iPhone 底部安全区。

### 响应式断点
- `@media (max-width: 1080px)`：右栏（私密频道）下移跨列。
- `@media (max-width: 760px)`：三栏转单列；playing 阶段进一步转底部 Tab；其余：
  - **playing 三栏转底部 Tab 主导航**（`#layout[data-mtab]` 仅显示当前面板：叙事 / 角色·地图 / 私密），桌面三栏不变；Tab 随 layout 显隐只在 playing 出现，选择记忆于 `localStorage['prism.mtab']`。
  - 顶栏 `flex-wrap` 收紧，`.brand span`（副标题）隐藏，`.badges` 按钮区占满整行并换行。
  - 表单控件 `font-size: 16px`，避免 iOS 聚焦自动放大页面。
  - 按钮/控件 `min-height: 38px`，保证触摸目标。
  - 行动条：两个下拉并排（`flex:1 1 0`），输入框整行（`order:3`），提交按钮随内容。
  - 模态转贴底抽屉：`align-items:flex-end`、满宽、`max-height:88dvh`、顶部圆角、`-webkit-overflow-scrolling:touch`。
  - 单列三行时给私密频道留出 `minmax(150px, auto)` 可读高度。
- `@media (max-width: 430px)`：基础字号 13px、品牌字号缩小、行动条间距收紧。

### 模态可滚动
`.modal-card` 设 `max-height: calc(100dvh - 32px)` + `display:flex/column`，`.modal-head` 固定、`.modal-body` `overflow-y:auto`。内容长的面板（叙事预设、世界书编辑）在小屏也能滚动。

## 二、主题（白天/黑夜）

### 机制
- 全部配色走 CSS 变量，定义在 `:root`（深色，默认）与 `[data-theme="light"]`（浅色）两处。
- 原生控件/滚动条随 `color-scheme`（`dark` / `light`）适配。

### 主题变量
在原 `--bg/--bg-soft/--panel/--line/--text/--muted/--accent/--private/--danger/--ok` 基础上，把原先硬编码的深色补成语义变量：

| 变量 | 用途 | 深色 | 浅色 |
|---|---|---|---|
| `--canvas` | 地图画布底色 | #0b0f14 | #eaeef3 |
| `--thumb` | 滚动条滑块 | #232c37 | #c3ccd7 |
| `--faint` | 弱化文字（备注/元信息） | #5f6b7a | #8893a2 |
| `--faint2` | 更弱分隔/描边 | #4a5666 | #b3bcc8 |
| `--empty` | 空状态文字 | #4c5666 | #9aa5b3 |
| `--topbar` | 顶栏背景（含模糊） | rgba(21,26,34,.85) | rgba(255,255,255,.85) |
| `--on-accent` | 强调按钮上的文字 | #1a1408 | #ffffff |

状态高亮（危险/警告 pill、`.btn.danger`）的文字色也改用 `var(--danger)` / `var(--accent)`，避免浅色主题下亮字淡底不可读。

### 切换与持久化
- 入口：顶栏 `#theme-toggle`（文字「白天/黑夜」）与入场页 `#theme-toggle-join`。
- `index.html <head>` 内联脚本在首屏前设置 `documentElement[data-theme]`，避免主题闪烁；无记录时跟随 `prefers-color-scheme`。
- `public/app.js` 的 `toggleTheme()` 切换并写 `localStorage['prism.theme']`，同步两个按钮文案。

## 验收
- 手机访问：顶栏/行动条不溢出、模态可滚、输入不触发自动放大、按钮可点。
- 主题：默认深色，可切浅色，刷新/重进保持，首次跟随系统；两种主题下文字/控件/地图/滚动条/状态标签对比正常。
- 后端无改动，全量测试通过，边界检查通过。

## 影响面
- `public/index.html`：head 内联主题脚本、顶栏与入场页切换按钮。
- `public/style.css`：主题变量补全 + `[data-theme=light]`、硬编码深色变量化、移动端媒体查询块、`.game` dvh、模态限高滚动。
- `public/app.js`：主题读取/切换/持久化与按钮文案同步。
