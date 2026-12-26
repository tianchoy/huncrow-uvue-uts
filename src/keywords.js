'use strict';

// UTS built-in types & platform globals (beyond TypeScript keywords).
const UTS_KEYWORDS = [
  { label: 'UTSJSONObject', detail: 'UTS built-in JSON object type', insertText: 'UTSJSONObject' },
  { label: 'Int', detail: 'UTS integer numeric alias', insertText: 'Int' },
  { label: 'Float', detail: 'UTS float numeric alias', insertText: 'Float' },
  { label: 'Double', detail: 'UTS double numeric alias', insertText: 'Double' },
  { label: 'Long', detail: 'UTS long numeric alias', insertText: 'Long' },
  { label: 'Byte', detail: 'UTS byte numeric alias', insertText: 'Byte' },
  { label: 'Char', detail: 'UTS character alias', insertText: 'Char' },
  { label: 'uni', detail: 'uni-app cross-platform API namespace', insertText: 'uni' },
  { label: 'uniCloud', detail: 'uniCloud client API', insertText: 'uniCloud' },
  { label: 'UTSAndroid', detail: 'UTS Android platform helper', insertText: 'UTSAndroid' },
  { label: 'UTSiOS', detail: 'UTS iOS platform helper', insertText: 'UTSiOS' },
  { label: 'UTSHarmony', detail: 'UTS HarmonyOS platform helper', insertText: 'UTSHarmony' },
  { label: 'defineProps', detail: 'Vue script setup props macro', insertText: 'defineProps<$0>' , snippet: true },
  { label: 'defineEmits', detail: 'Vue script setup emits macro', insertText: 'defineEmits<{\n\t$0\n}>()', snippet: true },
  { label: 'defineExpose', detail: 'Vue script setup expose macro', insertText: 'defineExpose({ $0 })', snippet: true },
  { label: 'defineModel', detail: 'Vue script setup model macro', insertText: 'defineModel<$0>()', snippet: true },
  { label: 'withDefaults', detail: 'Vue defineProps defaults helper', insertText: 'withDefaults(defineProps<$1>(), {\n\t$2\n})', snippet: true },
];

// uni-app x built-in components (tags).
const UVUE_TAGS = [
  { name: 'view', desc: '基础视图容器，类似 div', leaf: false },
  { name: 'scroll-view', desc: '可滚动视图区域', leaf: false },
  { name: 'swiper', desc: '滑块视图容器', leaf: false },
  { name: 'swiper-item', desc: '滑块项（仅可放在 swiper 内）', leaf: false },
  { name: 'text', desc: '文本组件', leaf: false },
  { name: 'rich-text', desc: '富文本组件', leaf: true },
  { name: 'icon', desc: '图标组件', leaf: true },
  { name: 'progress', desc: '进度条', leaf: true },
  { name: 'button', desc: '按钮', leaf: false },
  { name: 'checkbox-group', desc: '多选框组', leaf: false },
  { name: 'checkbox', desc: '多选框', leaf: false },
  { name: 'radio-group', desc: '单选框组', leaf: false },
  { name: 'radio', desc: '单选框', leaf: false },
  { name: 'switch', desc: '开关选择器', leaf: true },
  { name: 'slider', desc: '滑动选择器', leaf: true },
  { name: 'input', desc: '单行输入框', leaf: true },
  { name: 'textarea', desc: '多行输入框', leaf: false },
  { name: 'picker', desc: '滚动选择器', leaf: false },
  { name: 'picker-view', desc: '嵌入页面的滚动选择器', leaf: false },
  { name: 'picker-view-column', desc: '可滚动的选择栏', leaf: false },
  { name: 'label', desc: '标签（提升表单组件点击体验）', leaf: false },
  { name: 'form', desc: '表单', leaf: false },
  { name: 'navigator', desc: '页面链接跳转组件', leaf: false },
  { name: 'image', desc: '图片组件', leaf: true },
  { name: 'video', desc: '视频播放器', leaf: true },
  { name: 'audio', desc: '音频组件', leaf: false },
  { name: 'web-view', desc: '承载网页的容器', leaf: true },
  { name: 'map', desc: '地图组件', leaf: true },
  { name: 'canvas', desc: '画布', leaf: false },
  { name: 'cover-view', desc: '覆盖在原生组件上的文本视图', leaf: false },
  { name: 'cover-image', desc: '覆盖在原生组件上的图片视图', leaf: true },
  { name: 'movable-area', desc: '可拖动区域', leaf: false },
  { name: 'movable-view', desc: '可拖动的视图容器', leaf: false },
  { name: 'list-view', desc: '高性能列表视图（uni-app x）', leaf: false },
  { name: 'list-item', desc: '列表项（配合 list-view 使用）', leaf: false },
  { name: 'waterflow', desc: '瀑布流容器（uni-app x）', leaf: false },
  { name: 'waterflow-item', desc: '瀑布流项（uni-app x）', leaf: false },
  { name: 'sticky-header', desc: '吸顶容器（uni-app x）', leaf: false },
  { name: 'template', desc: '逻辑模板容器（配合 v-if / v-for 使用，不渲染节点）', leaf: false },
  { name: 'slot', desc: '组件插槽出口', leaf: false },
];

const UVUE_DIRECTIVES = [
  { name: 'v-if', desc: '条件渲染指令', snippet: 'v-if="$1"' },
  { name: 'v-else-if', desc: '条件分支（紧跟 v-if）', snippet: 'v-else-if="$1"' },
  { name: 'v-else', desc: '条件兜底分支', insertText: 'v-else' },
  { name: 'v-for', desc: '列表循环渲染', snippet: 'v-for="(item, index) in $1"' },
  { name: 'v-show', desc: '显示/隐藏切换（切换 display）', snippet: 'v-show="$1"' },
  { name: 'v-model', desc: '双向数据绑定', snippet: 'v-model="$1"' },
  { name: 'v-bind', desc: '动态绑定属性（缩写 :）', snippet: ':${1:attr}="$2"' },
  { name: 'v-on', desc: '绑定事件监听（缩写 @）', snippet: '@${1:click}="$2"' },
  { name: ':key', desc: 'v-for 列表项唯一 key', snippet: ':key="$1"' },
  { name: ':class', desc: '动态绑定 class', snippet: ':class="$1"' },
  { name: ':style', desc: '动态绑定内联样式', snippet: ':style="$1"' },
  { name: ':src', desc: '动态绑定图片/资源地址', snippet: ':src="$1"' },
  { name: '@click', desc: '点击事件（uni-app x 推荐使用 click）', snippet: '@click="$1"' },
  { name: '@tap', desc: '点击事件（别名）', snippet: '@tap="$1"' },
  { name: '@input', desc: '输入事件', snippet: '@input="$1"' },
  { name: '@change', desc: '值改变事件', snippet: '@change="$1"' },
  { name: '@confirm', desc: '输入框回车确认事件', snippet: '@confirm="$1"' },
  { name: '@scroll', desc: '滚动事件', snippet: '@scroll="$1"' },
  { name: '@scrolltolower', desc: '滚动到底部触发事件', snippet: '@scrolltolower="$1"' },
  { name: '@load', desc: '图片加载完成事件', snippet: '@load="$1"' },
  { name: '@error', desc: '资源加载失败事件', snippet: '@error="$1"' },
  { name: 'class', desc: 'CSS 类名', snippet: 'class="$1"' },
  { name: 'style', desc: '内联样式', snippet: 'style="$1"' },
  { name: 'id', desc: '元素 ID', snippet: 'id="$1"' },
];

const CSS_PROPERTIES = [
  'align-items', 'background', 'background-color', 'border', 'border-color', 'border-radius',
  'border-width', 'bottom', 'box-shadow', 'box-sizing', 'color', 'display', 'flex',
  'flex-direction', 'flex-grow', 'flex-shrink', 'flex-wrap', 'font-family', 'font-size',
  'font-style', 'font-weight', 'gap', 'height', 'justify-content', 'left', 'line-height',
  'margin', 'margin-bottom', 'margin-left', 'margin-right', 'margin-top', 'max-height',
  'max-width', 'min-height', 'min-width', 'opacity', 'overflow', 'overflow-x', 'overflow-y',
  'padding', 'padding-bottom', 'padding-left', 'padding-right', 'padding-top', 'position',
  'right', 'text-align', 'text-decoration', 'text-overflow', 'top', 'transform', 'transition',
  'white-space', 'width', 'z-index',
];

// Native platform module prefixes that should never produce TS2307.
const NATIVE_MODULE_RE = /^(android|androidx|java|javax|kotlin|kotlinx|dalvik|ohos|@ohos|arkts|@arkts|@kit)(\.|$)/;

const DEFAULT_PLATFORM_GLOBALS = [
  'UTSAndroid', 'UTSiOS', 'UTSHarmony', 'UTS', 'uniCloud', 'plus', 'wx', 'my', 'tt', 'swan', 'qq', 'ks',
];

module.exports = {
  UTS_KEYWORDS,
  UVUE_TAGS,
  UVUE_DIRECTIVES,
  CSS_PROPERTIES,
  NATIVE_MODULE_RE,
  DEFAULT_PLATFORM_GLOBALS,
};
