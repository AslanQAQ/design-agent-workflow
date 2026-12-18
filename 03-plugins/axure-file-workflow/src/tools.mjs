import { Workbench } from './core.mjs';
import {NATIVE_LIMITS} from './native/limits.mjs';

const text = (maxLength = 65536, minLength = 0) => ({ type: 'string', minLength, maxLength });
const object = (properties, required = Object.keys(properties)) => ({ type: 'object', properties, required, additionalProperties: false });
const array = (items, maxItems = 100, minItems = 0) => ({ type: 'array', items, minItems, maxItems });
const integer = (minimum, maximum) => ({ type: 'integer', minimum, maximum });
const number = (minimum, maximum) => ({ type: 'number', minimum, maximum });
const bool = { type: 'boolean' };
const file = text(2048, 1);
const digest = { type: 'string', pattern: '^[a-fA-F0-9]{64}$', minLength: 64, maxLength: 64 };
const selector = { record: integer(0, 2047), id: integer(1, 1000000) };
const writeArgs = { file, expectedSha256: digest, output: text(120, 4) };
const style = object({ fontFamily: text(120, 1), size: number(1, 300), bold: bool, italic: bool,
  underline: bool, strikethrough: bool, color: { type: 'string', pattern: '^#[a-fA-F0-9]{6}$' } }, []);
const paragraph = object({ runs: array(object({ text: text(), style }, ['text']), 100, 1) });
const choice = values => ({ type: 'string', enum: values });
const color = { type: 'string', pattern: '^#[a-fA-F0-9]{6}$' };
const component = object({ kind: choice(['rectangle', 'text', 'image', 'icon']), name: text(256, 1),
  x: number(-100000, 100000), y: number(-100000, 100000), width: number(0.1, 20000), height: number(0.1, 20000),
  fill: color, radius: number(0, 10000), text: text(), fontFamily: text(120, 1), fontSize: number(1, 300), color,
  bold: bool, align: choice(['left', 'center']), verticalAlign: choice(['top', 'middle']),
  asset: file, assetSha256: digest, icon: choice(['search', 'map_marker', 'chevron_down', 'file_text', 'arrow_left'])
}, ['kind', 'name', 'x', 'y', 'width', 'height']);
const navigation = object({ page: text(256, 1), widget: text(256, 1), destination: text(256, 1) });

export const TOOLS = [
  ['finish_native_validation','只收尾本项目已停止的失败任务：正常关闭自己的测试窗口并独立复核桌面释放。拒绝运行中任务、其他任务锁、未知弹窗与强杀；保留旧失败状态。',object({jobId:{type:'string',pattern:'^[0-9a-fA-F-]{36}$',minLength:36,maxLength:36},allowBackgroundControls:{type:'boolean',enum:[true]}}),'finishNativeValidation',false],
  ['get_native_environment','只读检查后台验收依赖、页面容量与已有任务锁；不启动应用、不修改配置。',object({}),'getNativeEnvironment',true],
  ['start_native_validation', '仅用户明确允许后台控件接口后使用：在独立不可见桌面打开新副本，原生保存重开、逐页导出HTML、官方截图回读、后台运行内部跳转并清理。禁止鼠标键盘和前台控制。返回任务编号，须查询至结束并审阅截图。', object({file,expectedSha256:digest,allowBackgroundControls:{type:'boolean',enum:[true]}}), 'startNativeValidation', false],
  ['get_native_validation', '读取原生验证任务状态和证据路径；queued/running 不表示通过，passed 只表示受支持范围的技术验证，仍须审阅视觉截图。', object({jobId:{type:'string',pattern:'^[0-9a-fA-F-]{36}$',minLength:36,maxLength:36}}), 'getNativeValidation', true],
  ['get_workflow', 'Axure 任务先调用：选择已授权订单，先定视觉方向，再用文件接口制作。无 GUI 模式禁止自动退回鼠标键盘、剪贴板或临时二进制脚本；原生验收单独标注。', object({}), 'getWorkflow', true],
  ['get_component_catalog', '读取带哈希的组件目录：原生空白页、矩形、文字、独立 PNG 图片和五种矢量图标；返回可用范围、字号单位和原生验收边界。', object({}), 'getComponentCatalog', true],
  ['inspect_asset', '只读检查当前订单内 PNG 的尺寸、完整性和哈希，供 build_document / append_components 使用。', object({ file }), 'inspectAsset', true],
  ['build_document', '从受控空白模板批量制作多页原生 RP11 候选：文字、矩形、独立 PNG、目录图标、内部点击跳转；只另存，不控制 Axure。width/height 是设计背景范围，fontSize 是点。',
    object({ catalogSha256: digest, output: text(120, 4), pages: array(object({ name: text(256, 1), width: number(1, 20000), height: number(1, 20000),
      background: color, components: array(component, 249) }, ['name', 'width', 'height', 'components']), NATIVE_LIMITS.pages, 1), navigation: array(navigation, NATIVE_LIMITS.actions) },
    ['catalogSha256', 'output', 'pages']), 'buildDocument', false],
  ['append_components', '向已有页面批量增补目录中的原生元件，已有文字和位置必须保持；带哈希另存新版本。不能用于任意库对象复制。',
    object({ ...writeArgs, catalogSha256: digest, pages: array(object({ page: text(256, 1), components: array(component, 250, 1) }), NATIVE_LIMITS.pages, 1) }), 'appendComponents', false],
  ['add_navigation', '给已有元件添加内部页面 OnClick 跳转；拒绝外部地址、重复元件及覆盖已有点击交互，另存新版本。',
    object({ ...writeArgs, links: array(navigation, NATIVE_LIMITS.actions, 1) }), 'addNavigation', false],
  ['inspect_document', '只读解析允许范围内的 RP 11 工程或元件库，返回源文件哈希、页面和结构健康。', object({ file }), 'inspectDocument', true],
  ['locate_widgets', '按名称或文字查找元件，返回明确的 record/id、文字、坐标尺寸及源文件哈希。分页读取。',
    object({ file, query: text(2000), page: text(256, 1), limit: integer(1, 200), offset: integer(0, 100000) }, ['file']), 'locateWidgets', true],
  ['edit_text', '直接在新的原生 .rp 副本中批量改字。必须提供源哈希、明确元件 ID 和修改前文字；失败批次不产生正式输出。',
    object({ ...writeArgs, edits: array(object({ ...selector, expectedText: text(), text: text() }), 100, 1) }), 'editText', false],
  ['set_rich_text', '在新的原生副本中设置一处文字的段落及字体、字号、颜色、粗体等。样式需在 Axure 内另验。',
    object({ ...writeArgs, target: object(selector), expectedText: text(), paragraphs: array(paragraph, 100, 1) }), 'setRichText', false],
  ['duplicate_page', '把指定页面复制为新名称，并另存整个工程；原稿保持。复杂交互复制需单独原生验收。',
    object({ ...writeArgs, page: text(256, 1), newPage: text(256, 1) }), 'duplicatePage', false],
  ['clone_widget', '从已允许读取的本机元件库页面克隆一个原生控件，设置名称、位置和尺寸，另存工程。库页面必须只有一个非容器元件。',
    object({ ...writeArgs, library: file, librarySha256: digest, libraryPage: text(256, 1), page: text(256, 1), name: text(256, 1),
      x: number(-100000, 100000), y: number(-100000, 100000), width: number(1, 20000), height: number(1, 20000) }), 'cloneWidget', false],
  ['verify_document', '重新读取磁盘中的工程，检查结构及指定元件文字；结果不能代替 Axure 原生打开验收。',
    object({ file, expectTexts: array(object({ ...selector, text: text() }), 200) }, ['file']), 'verifyDocument', true],
  ['compare_documents', '只读比较两份工程的元件名称、文本、类型、位置尺寸；不声称是完整视觉差异。',
    object({ before: file, after: file }), 'compareDocuments', true]
].map(([name, description, inputSchema, method, readOnly]) => ({ name, description,
  inputSchema: { ...inputSchema, properties: { ...inputSchema.properties, project: text(80, 1) } }, method,
  annotations: { readOnlyHint: readOnly, destructiveHint: false, idempotentHint: readOnly, openWorldHint: false } }));

// The low-level MCP SDK does not validate a tool's arguments automatically.
// These schemas intentionally use only the explicitly implemented subset below.
export function validate(schema, value, at = 'arguments') {
  if (schema.enum && !schema.enum.includes(value)) throw new Error(`${at} 不在允许的选项中`);
  if (schema.type === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${at} 必须为对象`);
    for (const name of schema.required ?? []) if (!Object.hasOwn(value, name)) throw new Error(`${at}.${name} 缺失`);
    for (const [name, item] of Object.entries(value)) {
      if (!Object.hasOwn(schema.properties, name)) throw new Error(`${at}.${name} 不在允许的参数中`);
      validate(schema.properties[name], item, `${at}.${name}`);
    }
  } else if (schema.type === 'array') {
    if (!Array.isArray(value) || value.length < (schema.minItems ?? 0) || value.length > (schema.maxItems ?? Infinity)) throw new Error(`${at} 数组长度不符合要求`);
    value.forEach((item, index) => validate(schema.items, item, `${at}[${index}]`));
  } else if (schema.type === 'string') {
    if (typeof value !== 'string' || value.length < (schema.minLength ?? 0) || value.length > (schema.maxLength ?? Infinity)
      || (schema.pattern && !new RegExp(schema.pattern).test(value))) throw new Error(`${at} 文字格式不符合要求`);
  } else if (schema.type === 'boolean') {
    if (typeof value !== 'boolean') throw new Error(`${at} 必须为布尔值`);
  } else if (schema.type === 'number' || schema.type === 'integer') {
    if (!Number.isFinite(value) || (schema.type === 'integer' && !Number.isInteger(value))
      || value < schema.minimum || value > schema.maximum) throw new Error(`${at} 数值不符合要求`);
  } else throw new Error(`未实现的参数类型：${schema.type}`);
}

export function createDispatcher(workbench = new Workbench()) {
  return (name, args = {}) => {
    const tool = TOOLS.find(t => t.name === name);
    if (!tool) throw new Error(`未提供该工具：${name}`);
    validate(tool.inputSchema, args);
    const { project, ...parameters } = args;
    if (!project && !['get_workflow','get_native_environment'].includes(name))
      throw new Error('请先在本地 settings.json 登记独立的项目目录，然后在调用中指定 project');
    return workbench.forProject(project)[tool.method](parameters);
  };
}
